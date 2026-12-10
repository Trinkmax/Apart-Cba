import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { absoluteUrl } from "@/lib/app-url";
import type { CashAccount } from "@/lib/types/database";
import { addMonths } from "../periods";
import {
  MP_REPORT_COLUMNS,
  describeReportWait,
  mpPaymentToLine,
  mpReportDate,
  parseMpReleaseReport,
  pickMpReport,
  planMpReport,
  reportCursorAfterFailure,
  type MpPayment,
  type MpReportFile,
  type MpReportRequest,
  type NewLine,
} from "../statements";
import { parseDelimited } from "../tabular";
import type { AdminMpConnection, MpSyncSummary } from "../types";
import { adminSystemContext, dbFailure, isUuid, logAdminError, type ActionResult, type AdminCtx } from "./access";
import { autoMatchAccount, upsertLines } from "./reconcile";
import { putSecret, readSecret, wipeSecret } from "./secrets";

/**
 * Mercado Pago: varias cuentas conectadas a UNA aplicación de la plataforma
 * (MP_CLIENT_ID / MP_CLIENT_SECRET) por OAuth. Cada cuenta le da permiso a la
 * aplicación; acá queda un token por cuenta (en Vault) y con ese token se
 * leen sus movimientos. Nunca se guarda una contraseña ni se mueve plata: el
 * módulo sólo LEE.
 *
 * Dos fuentes, un solo renglón por operación (`external_id`):
 *   - los pagos de la API (`/v1/payments/search`): llegan al toque;
 *   - el reporte «Dinero en cuenta» (`/v1/account/release_report`): tarda unos
 *     minutos en generarse, pero trae TODO lo que movió el saldo (retiros,
 *     impuestos, devoluciones, rendimientos) y el saldo al cierre.
 */

const API = "https://api.mercadopago.com";
const AUTH_URL = "https://auth.mercadopago.com/authorization";
const STATE_TTL_MS = 15 * 60_000;
/** Los tokens duran 180 días; se renuevan cuando les quedan menos de 30. */
const REFRESH_BEFORE_MS = 30 * 86_400_000;
/** Cada cuánto se pide un reporte nuevo solo (trae las salidas: retiros, pagos, impuestos). */
const REPORT_EVERY_MS = 6 * 3_600_000;
/** Si una persona toca «Traer de Mercado Pago», alcanza con que el último tenga media hora. */
const REPORT_EVERY_MANUAL_MS = 30 * 60_000;

export const CONNECTION_COLUMNS =
  "id, organization_id, account_id, mp_user_id, nickname, email, full_name, site_id, access_token_secret_id, refresh_token_secret_id, token_expires_at, scope, live_mode, status, sync_from, synced_until, last_sync_at, last_sync_error, last_sync_summary, report_requested_at, report_begin, report_end, reported_balance, reported_balance_at, connected_by, created_at, updated_at";

export function mpConfigured(): boolean {
  return Boolean(process.env.MP_CLIENT_ID && process.env.MP_CLIENT_SECRET);
}

/** Tiene que coincidir exacto con la «URL de redireccionamiento» cargada en la aplicación de Mercado Pago. */
export function mpRedirectUri(): string {
  return (process.env.MP_REDIRECT_URI || "").trim() || absoluteUrl("/api/admin/mp/callback");
}

const SITE_CURRENCY: Record<string, string> = { MLA: "ARS" };

class MpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
  }
}

type MpInit = { method?: string; token?: string; body?: unknown; timeoutMs?: number; raw?: boolean };

/** Habla con Mercado Pago y devuelve el código y el cuerpo. Una respuesta de error lanza `MpError`. */
async function mpRequest(path: string, init: MpInit = {}): Promise<{ status: number; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 15_000);
  try {
    const res = await fetch(`${API}${path}`, {
      method: init.method ?? "GET",
      headers: {
        Accept: init.raw ? "text/csv, */*" : "application/json",
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
      cache: "no-store",
    });
    const text = await res.text();
    if (!res.ok) {
      let code: string | null = null;
      let message = `Mercado Pago respondió ${res.status}`;
      try {
        const j = JSON.parse(text) as { error?: string; message?: string; errorKey?: string; cause?: unknown };
        code = typeof j.error === "string" ? j.error : typeof j.errorKey === "string" && j.errorKey ? j.errorKey : null;
        if (typeof j.message === "string") message = j.message.slice(0, 200);
      } catch {
        /* no era JSON */
      }
      throw new MpError(message, res.status, code);
    }
    return { status: res.status, text };
  } catch (e) {
    if (e instanceof MpError) throw e;
    if (e instanceof Error && e.name === "AbortError") throw new MpError("Mercado Pago tardó demasiado en responder.", 0, "timeout");
    throw new MpError(e instanceof Error ? e.message : "No se pudo hablar con Mercado Pago.", 0, "network");
  } finally {
    clearTimeout(timer);
  }
}

async function mpFetch(path: string, init: MpInit = {}): Promise<unknown> {
  const { text } = await mpRequest(path, init);
  if (init.raw) return text;
  return text ? (JSON.parse(text) as unknown) : null;
}

type TokenResponse = { access_token: string; refresh_token?: string; expires_in?: number; scope?: string; user_id?: number; live_mode?: boolean };

// ── Conectar ─────────────────────────────────────────────────────────────────

/** Arma la URL de autorización (con `state` de un solo uso y PKCE) para llevar a la persona a Mercado Pago. */
export async function startMpAuthorization(ctx: AdminCtx, accountId: string | null): Promise<ActionResult<{ url: string }>> {
  if (!mpConfigured()) {
    return { ok: false, error: "Falta configurar la aplicación de Mercado Pago (MP_CLIENT_ID y MP_CLIENT_SECRET). Mirá Ajustes → Mercado Pago." };
  }
  if (accountId) {
    if (!isUuid(accountId)) return { ok: false, error: "Cuenta inválida." };
    const { data: acc } = await ctx.admin.from("cash_accounts").select("id, currency").eq("id", accountId).eq("organization_id", ctx.orgId).maybeSingle();
    if (!acc) return { ok: false, error: "No encontramos esa cuenta de Caja." };
    const { data: taken } = await ctx.admin.from("admin_mp_connections").select("id").eq("account_id", accountId).neq("status", "desconectada").maybeSingle();
    if (taken) return { ok: false, error: "Esa cuenta de Caja ya tiene una cuenta de Mercado Pago conectada." };
  }
  const state = randomBytes(24).toString("hex");
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const { error } = await ctx.admin.from("admin_oauth_states").insert({
    state,
    organization_id: ctx.orgId,
    user_id: ctx.userId,
    provider: "mercadopago",
    code_verifier: verifier,
    account_id: accountId,
    expires_at: new Date(Date.now() + STATE_TTL_MS).toISOString(),
  });
  if (error) return dbFailure("startMpAuthorization", error, "No se pudo iniciar la conexión. Probá de nuevo.");
  // Limpieza: los intentos viejos no sirven para nada.
  await ctx.admin.from("admin_oauth_states").delete().lt("expires_at", new Date(Date.now() - 86_400_000).toISOString());

  const q = new URLSearchParams({
    client_id: process.env.MP_CLIENT_ID!,
    response_type: "code",
    platform_id: "mp",
    state,
    redirect_uri: mpRedirectUri(),
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return { ok: true, url: `${AUTH_URL}?${q.toString()}` };
}

export type MpCallbackResult = { ok: true; accountId: string; nickname: string | null; created: boolean; connectionId: string } | { ok: false; error: string };

/**
 * La vuelta de Mercado Pago. Valida el `state` (existe, no se usó, no venció y
 * lo pidió ESTA persona), cambia el código por los tokens y deja la cuenta
 * conectada. El `state` se quema antes de hablar con Mercado Pago: un segundo
 * intento con el mismo link no hace nada.
 */
export async function completeMpAuthorization(input: { state: string; code: string; userId: string }): Promise<MpCallbackResult> {
  if (!mpConfigured()) return { ok: false, error: "Falta configurar la aplicación de Mercado Pago." };
  if (!/^[0-9a-f]{48}$/.test(input.state) || !input.code || input.code.length > 512) return { ok: false, error: "El enlace de Mercado Pago no es válido. Empezá la conexión de nuevo." };
  const { createAdminClient } = await import("@/lib/supabase/server");
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  const { data: claimed } = await admin
    .from("admin_oauth_states")
    .update({ used_at: nowIso })
    .eq("state", input.state)
    .eq("user_id", input.userId)
    .is("used_at", null)
    .gt("expires_at", nowIso)
    .select("organization_id, user_id, code_verifier, account_id")
    .maybeSingle();
  if (!claimed) return { ok: false, error: "La conexión venció o ya se usó. Empezala de nuevo desde Administración → Cuentas." };
  const st = claimed as { organization_id: string; user_id: string; code_verifier: string; account_id: string | null };

  const ctx = await adminSystemContext(st.organization_id, { userId: st.user_id });
  if (!ctx) return { ok: false, error: "La organización no tiene activado el módulo Administración." };
  // Sigue siendo administrador de ESA organización (pudo cambiar mientras estaba en Mercado Pago).
  const { data: member } = await admin.from("organization_members").select("role, active").eq("organization_id", st.organization_id).eq("user_id", st.user_id).maybeSingle();
  if (!member || (member as { active: boolean }).active === false || (member as { role: string }).role !== "admin") {
    return { ok: false, error: "Sólo un administrador puede conectar cuentas de Mercado Pago." };
  }

  let token: TokenResponse;
  let me: { id: number; nickname?: string; email?: string; first_name?: string; last_name?: string; site_id?: string };
  try {
    token = (await mpFetch("/oauth/token", {
      method: "POST",
      body: {
        client_id: process.env.MP_CLIENT_ID,
        client_secret: process.env.MP_CLIENT_SECRET,
        grant_type: "authorization_code",
        code: input.code,
        redirect_uri: mpRedirectUri(),
        code_verifier: st.code_verifier,
      },
    })) as TokenResponse;
    if (!token?.access_token) throw new MpError("Mercado Pago no devolvió el permiso.", 0, null);
    me = (await mpFetch("/users/me", { token: token.access_token })) as typeof me;
    if (!me?.id) throw new MpError("No se pudo leer la cuenta de Mercado Pago.", 0, null);
  } catch (e) {
    logAdminError("completeMpAuthorization", e);
    return { ok: false, error: "Mercado Pago no aceptó la conexión. Probá de nuevo; si sigue fallando, revisá que la URL de redirección de la aplicación sea la correcta." };
  }

  const { data: existingRow } = await admin.from("admin_mp_connections").select(CONNECTION_COLUMNS).eq("organization_id", ctx.orgId).eq("mp_user_id", me.id).maybeSingle();
  const existing = existingRow as AdminMpConnection | null;

  // A qué cuenta de Caja va: la que eligió, la que ya tenía, o una nueva.
  let accountId = st.account_id ?? existing?.account_id ?? null;
  let created = false;
  if (accountId) {
    const { data: acc } = await admin.from("cash_accounts").select("id").eq("id", accountId).eq("organization_id", ctx.orgId).maybeSingle();
    if (!acc) accountId = null;
  }
  if (accountId && accountId !== existing?.account_id) {
    const { data: taken } = await admin.from("admin_mp_connections").select("id").eq("account_id", accountId).neq("mp_user_id", me.id).maybeSingle();
    if (taken) return { ok: false, error: "Esa cuenta de Caja ya está conectada a otra cuenta de Mercado Pago. Elegí otra." };
  }
  if (!accountId) {
    const { data: acc, error: accErr } = await admin
      .from("cash_accounts")
      .insert({
        organization_id: ctx.orgId,
        name: `Mercado Pago ${me.nickname ?? me.id}`.slice(0, 80),
        type: "mp",
        currency: SITE_CURRENCY[me.site_id ?? "MLA"] ?? "ARS",
        opening_balance: 0,
        color: "#009ee3",
        icon: "wallet",
        active: true,
        is_expense_default: false,
      })
      .select("id")
      .single();
    if (accErr || !acc) {
      logAdminError("completeMpAuthorization.account", accErr);
      return { ok: false, error: "Se conectó, pero no se pudo crear la cuenta en Caja. Probá de nuevo." };
    }
    accountId = acc.id as string;
    created = true;
  }

  try {
    const accessId = await putSecret(admin, "mp_access", token.access_token, existing?.access_token_secret_id);
    const refreshId = token.refresh_token ? await putSecret(admin, "mp_refresh", token.refresh_token, existing?.refresh_token_secret_id) : (existing?.refresh_token_secret_id ?? null);
    const row = {
      organization_id: ctx.orgId,
      account_id: accountId,
      mp_user_id: me.id,
      nickname: me.nickname ?? null,
      email: me.email ?? null,
      full_name: [me.first_name, me.last_name].filter(Boolean).join(" ") || null,
      site_id: me.site_id ?? null,
      access_token_secret_id: accessId,
      refresh_token_secret_id: refreshId,
      token_expires_at: new Date(Date.now() + (token.expires_in ?? 15_552_000) * 1000).toISOString(),
      scope: token.scope ?? null,
      live_mode: token.live_mode ?? null,
      status: "activa",
      last_sync_error: null,
      connected_by: st.user_id,
    };
    if (existing) {
      const { error } = await admin.from("admin_mp_connections").update(row).eq("id", existing.id);
      if (error) throw new Error(error.message);
      return { ok: true, accountId, nickname: row.nickname, created, connectionId: existing.id };
    }
    // Se importa desde el primer día del mes pasado: alcanza para conciliar lo reciente sin traer años.
    const syncFrom = new Date(`${addMonths(ctx.today.slice(0, 7), -1)}-01T03:00:00.000Z`).toISOString();
    const { data: ins, error } = await admin.from("admin_mp_connections").insert({ ...row, sync_from: syncFrom }).select("id").single();
    if (error || !ins) throw new Error(error?.message ?? "sin id");
    return { ok: true, accountId, nickname: row.nickname, created, connectionId: ins.id as string };
  } catch (e) {
    logAdminError("completeMpAuthorization.save", e);
    return { ok: false, error: "Se autorizó en Mercado Pago, pero no se pudo guardar la conexión. Probá de nuevo." };
  }
}

// ── Tokens ───────────────────────────────────────────────────────────────────

async function markConnection(ctx: AdminCtx, id: string, patch: Record<string, unknown>): Promise<void> {
  await ctx.admin.from("admin_mp_connections").update(patch).eq("id", id).eq("organization_id", ctx.orgId);
}

/** El token vigente de la conexión; lo renueva si le queda poco o si Mercado Pago lo rechazó. */
async function accessToken(ctx: AdminCtx, conn: AdminMpConnection, forceRefresh = false): Promise<string> {
  const expiresAt = conn.token_expires_at ? Date.parse(conn.token_expires_at) : 0;
  const needsRefresh = forceRefresh || expiresAt - Date.now() < REFRESH_BEFORE_MS;
  if (!needsRefresh) {
    const token = await readSecret(ctx.admin, conn.access_token_secret_id);
    if (token) return token;
  }
  const refresh = await readSecret(ctx.admin, conn.refresh_token_secret_id);
  if (!refresh) throw new MpError("Hay que volver a conectar la cuenta.", 401, "invalid_grant");
  const t = (await mpFetch("/oauth/token", {
    method: "POST",
    body: { client_id: process.env.MP_CLIENT_ID, client_secret: process.env.MP_CLIENT_SECRET, grant_type: "refresh_token", refresh_token: refresh },
  })) as TokenResponse;
  if (!t?.access_token) throw new MpError("Hay que volver a conectar la cuenta.", 401, "invalid_grant");
  // Cada renovación trae un refresh token nuevo: se guardan los dos.
  const accessId = await putSecret(ctx.admin, "mp_access", t.access_token, conn.access_token_secret_id);
  const refreshId = t.refresh_token ? await putSecret(ctx.admin, "mp_refresh", t.refresh_token, conn.refresh_token_secret_id) : conn.refresh_token_secret_id;
  await markConnection(ctx, conn.id, {
    access_token_secret_id: accessId,
    refresh_token_secret_id: refreshId,
    token_expires_at: new Date(Date.now() + (t.expires_in ?? 15_552_000) * 1000).toISOString(),
  });
  return t.access_token;
}

const isAuthFailure = (e: unknown) => e instanceof MpError && (e.status === 401 || e.status === 403 || e.code === "invalid_grant" || e.code === "invalid_token");

// ── Sincronizar ──────────────────────────────────────────────────────────────

async function fetchPayments(token: string, mpUserId: number, fromIso: string, toIso: string): Promise<{ lines: NewLine[]; fetched: number; truncated: boolean }> {
  const lines: NewLine[] = [];
  let fetched = 0;
  let truncated = false;
  const WEEK = 7 * 86_400_000;
  for (let start = Date.parse(fromIso); start < Date.parse(toIso); start += WEEK) {
    const end = Math.min(start + WEEK, Date.parse(toIso));
    for (let offset = 0; offset < 1000; offset += 50) {
      const q = new URLSearchParams({
        sort: "date_created",
        criteria: "asc",
        range: "date_created",
        begin_date: new Date(start).toISOString(),
        end_date: new Date(end).toISOString(),
        limit: "50",
        offset: String(offset),
      });
      const page = (await mpFetch(`/v1/payments/search?${q.toString()}`, { token })) as { results?: MpPayment[]; paging?: { total?: number } };
      const results = page?.results ?? [];
      fetched += results.length;
      for (const p of results) {
        const line = mpPaymentToLine(p, mpUserId);
        if (line) lines.push(line);
      }
      if (results.length < 50) break;
      if (offset + 50 >= 1000) truncated = true;
    }
  }
  return { lines, fetched, truncated };
}

/**
 * La configuración del reporte que se crea en una cuenta que nunca lo pidió.
 * Pedir uno sin configuración es lo que rechazaba Mercado Pago en las cuentas
 * personales: sin el reporte sólo entraban los cobros, ni un retiro ni un pago.
 * La frecuencia es obligatoria pero no programa nada (eso es otro endpoint).
 */
const REPORT_CONFIG = {
  file_name_prefix: "rentos-liberaciones",
  columns: MP_REPORT_COLUMNS.map((key) => ({ key })),
  frequency: { type: "monthly", value: 1, hour: 0 },
  display_timezone: "GMT-03",
};
/** Después de un rechazo no se insiste en cada vuelta: Mercado Pago contestaría lo mismo. */
const REPORT_RETRY_MS = 6 * 3_600_000;

/** true si la cuenta no tenía configuración y se creó recién (vale la pena volver a pedir el reporte). */
async function ensureReportConfig(token: string): Promise<boolean> {
  try {
    await mpFetch("/v1/account/release_report/config", { token });
    return false;
  } catch (e) {
    if (!(e instanceof MpError) || e.status !== 404) throw e;
  }
  await mpFetch("/v1/account/release_report/config", { method: "POST", token, body: REPORT_CONFIG });
  return true;
}

/**
 * Pide el reporte. 202 = lo arma en segundo plano. 203 = NO lo armó (según la
 * guía de Mercado Pago hay que volver a pedirlo «con las fechas que indica»; no
 * documenta cómo las indica): se guarda lo que contestó y se reintenta más tarde.
 */
async function requestReport(token: string, begin: string, end: string): Promise<{ ok: true } | { ok: false; detail: string }> {
  const post = () => mpRequest("/v1/account/release_report", { method: "POST", token, body: { begin_date: begin, end_date: end } });
  let res: { status: number; text: string };
  try {
    res = await post();
  } catch (e) {
    if (!(e instanceof MpError) || (e.status !== 400 && e.status !== 404)) throw e;
    if (!(await ensureReportConfig(token))) throw e;
    res = await post();
  }
  if (res.status !== 203) return { ok: true };
  return { ok: false, detail: `Mercado Pago no armó el reporte (203)${res.text ? `: ${res.text.replace(/\s+/g, " ").slice(0, 160)}` : "."}` };
}

/**
 * El archivo del reporte pedido, si ya está. Se busca en `/search` (archivos,
 * con su nombre); si no aparece, `/list` (pedidos) dice en qué anda, y en una
 * cuenta donde todavía trae el nombre del archivo, también sirve para bajarlo.
 * Nada de esto abandona el pedido: si una búsqueda falla, se sigue esperando.
 */
async function findReportFile(token: string, wanted: MpReportRequest): Promise<{ file: (MpReportFile & { file_name: string }) | null; note: string | null }> {
  type SearchPage = { results?: MpReportFile[]; paging?: { total?: number } } | MpReportFile[] | null;
  const search = async (q: URLSearchParams) => {
    const res = (await mpFetch(`/v1/account/release_report/search?${q.toString()}`, { token })) as SearchPage;
    return Array.isArray(res) ? { files: res, total: res.length } : { files: res?.results ?? [], total: res?.paging?.total ?? 0 };
  };
  const notes: string[] = [];
  const failed = (what: string, e: unknown) => {
    if (!(e instanceof MpError) || e.status === 401) throw e;
    notes.push(e.status ? `${what} respondió ${e.status}${e.code ? ` (${e.code})` : ""}.` : `${what} no respondió (${e.code ?? "error de red"}).`);
  };
  try {
    // Los más nuevos primero; si la cuenta tiene más de una página, se buscan los creados desde el pedido.
    const first = await search(new URLSearchParams({ limit: "50", offset: "0" }));
    const file = pickMpReport(first.files, wanted);
    if (file) return { file, note: null };
    if (first.total > first.files.length) {
      const since = new Date(Date.parse(wanted.requestedAt) - 15 * 60_000).toISOString();
      const recent = await search(new URLSearchParams({ range: "date_created", range_begin_date: mpReportDate(since), range_end_date: mpReportDate(new Date().toISOString()), limit: "50", offset: "0" }));
      const again = pickMpReport(recent.files, wanted);
      if (again) return { file: again, note: null };
    }
  } catch (e) {
    failed("La búsqueda de archivos", e);
  }
  let tasks: MpReportFile[] = [];
  try {
    const res = (await mpFetch("/v1/account/release_report/list", { token })) as MpReportFile[] | null;
    tasks = Array.isArray(res) ? res : [];
  } catch (e) {
    failed("La lista de pedidos", e);
  }
  const legacy = pickMpReport(tasks, wanted);
  if (legacy) return { file: legacy, note: null };
  return { file: null, note: [describeReportWait(tasks, wanted), ...notes].join(" ") };
}

type ReportOutcome = {
  state: MpSyncSummary["report"];
  error: string | null;
  retryAt: string | null;
  note: string | null;
  inserted: number;
  updated: number;
  patch: Record<string, unknown>;
};

/** Un pedido que no aparece en un día no va a aparecer: se abandona y se pide otro desde el mismo punto. */
const REPORT_GIVE_UP_MS = 24 * 3_600_000;

/**
 * Pide el reporte de liberaciones y, si ya está el archivo del período pedido,
 * lo lee. Es lo único que trae las salidas: nunca se da por leído un período
 * que no entró entero (ver `reportCursorAfterFailure`).
 */
async function syncReport(ctx: AdminCtx, conn: AdminMpConnection, account: CashAccount, token: string, everyMs: number): Promise<ReportOutcome> {
  const out: ReportOutcome = { state: null, error: null, retryAt: null, note: null, inserted: 0, updated: 0, patch: {} };
  const prev = conn.last_sync_summary;
  if (prev?.report_retry_at && Date.parse(prev.report_retry_at) > Date.now()) {
    // Rechazado hace poco: se sigue mostrando el motivo hasta volver a probar.
    return { ...out, state: "sin_permiso", error: prev.report_error ?? null, retryAt: prev.report_retry_at };
  }
  const retryLater = () => new Date(Date.now() + REPORT_RETRY_MS).toISOString();
  const pending = Boolean(conn.report_requested_at && conn.report_begin && conn.report_end);
  try {
    if (pending) {
      const wanted: MpReportRequest = { begin: conn.report_begin!, end: conn.report_end!, requestedAt: conn.report_requested_at! };
      const stale = Date.now() - Date.parse(wanted.requestedAt) > REPORT_GIVE_UP_MS;
      const found = await findReportFile(token, wanted);
      if (!found.file) {
        if (stale) out.patch = reportCursorAfterFailure(conn.report_begin);
        return { ...out, state: "esperando", note: found.note };
      }
      let csv: string;
      try {
        csv = (await mpFetch(`/v1/account/release_report/${encodeURIComponent(found.file.file_name)}`, { token, raw: true, timeoutMs: 25_000 })) as string;
      } catch (e) {
        // Figura pero todavía no se puede bajar: se sigue esperando (hasta un día), sin perder el pedido.
        if (e instanceof MpError && e.status === 404) {
          if (stale) out.patch = reportCursorAfterFailure(conn.report_begin);
          return { ...out, state: "esperando", note: "Mercado Pago ya armó el reporte; el archivo todavía no se puede bajar." };
        }
        throw e;
      }
      const parsed = parseMpReleaseReport(parseDelimited(csv));
      if (!parsed.ok) {
        // Un período sin movimientos también es «leído»: no hay nada que traer.
        if (parsed.empty) {
          out.patch = { report_requested_at: null, report_begin: null };
          return { ...out, state: "leido" };
        }
        out.patch = reportCursorAfterFailure(conn.report_begin);
        return { ...out, state: "sin_permiso", error: `No pude leer el reporte: ${parsed.error}`, retryAt: retryLater() };
      }
      const r = await upsertLines(ctx, account, parsed.lines, conn.id);
      const lost = r.failed === 1 ? "un movimiento" : `${r.failed} movimientos`;
      if (r.failed > 0 && !stale) {
        // No se da por leído lo que no se guardó: el pedido queda y en la próxima vuelta se vuelve a leer (lo ya guardado no se duplica).
        return { ...out, state: "esperando", note: `No pude guardar ${lost} del reporte: lo vuelvo a leer.`, inserted: r.inserted, updated: r.updated };
      }
      // Sin `report_begin` = leído hasta `report_end` (ver planMpReport).
      out.patch = { report_requested_at: null, report_begin: null };
      if (parsed.closingBalance !== null) Object.assign(out.patch, { reported_balance: parsed.closingBalance, reported_balance_at: conn.report_end });
      const unreadable = parsed.unreadable ?? 0;
      return {
        ...out,
        state: "leido",
        inserted: r.inserted,
        updated: r.updated,
        note:
          [
            r.failed > 0 ? `Después de un día de reintentos, no pude guardar ${lost} del reporte.` : null,
            unreadable > 0 ? `${unreadable === 1 ? "Un movimiento" : `${unreadable} movimientos`} del reporte no se pudieron leer (sin fecha o sin número de operación).` : null,
          ]
            .filter(Boolean)
            .join(" ") || null,
      };
    }
    const plan = planMpReport({ requestedAt: conn.report_requested_at, begin: conn.report_begin, end: conn.report_end, syncFrom: conn.sync_from }, Date.now(), everyMs);
    if (!plan.due) return out;
    const asked = await requestReport(token, plan.begin, plan.end);
    if (!asked.ok) {
      logAdminError("mp.report.203", new Error(asked.detail));
      return { ...out, state: "sin_permiso", error: asked.detail.slice(0, 240), retryAt: retryLater() };
    }
    out.patch = { report_requested_at: new Date().toISOString(), report_begin: plan.begin, report_end: plan.end };
    return { ...out, state: "pedido" };
  } catch (e) {
    if (e instanceof MpError && (e.status === 403 || e.status === 404 || e.status === 400)) {
      // Se sigue con los pagos de la API y se guarda lo que contestó. Un pedido que estaba esperando
      // vuelve al punto de antes (nunca se saltea un período); si falló al pedirlo, no hay nada que mover.
      logAdminError("mp.report", e);
      out.patch = pending ? reportCursorAfterFailure(conn.report_begin) : {};
      return { ...out, state: "sin_permiso", error: `${e.status} · ${e.message}`.slice(0, 240), retryAt: retryLater() };
    }
    throw e;
  }
}

export type MpSyncResult = ActionResult<{ summary: MpSyncSummary; accountId: string | null }>;

/** Trae lo nuevo de una cuenta conectada y concilia lo que coincide. Nunca lanza. */
export async function syncMpConnection(ctx: AdminCtx, connectionId: string, opts: { manual?: boolean } = {}): Promise<MpSyncResult> {
  if (!isUuid(connectionId)) return { ok: false, error: "Conexión inválida." };
  const { data } = await ctx.admin.from("admin_mp_connections").select(CONNECTION_COLUMNS).eq("id", connectionId).eq("organization_id", ctx.orgId).maybeSingle();
  const conn = data as AdminMpConnection | null;
  if (!conn) return { ok: false, error: "No encontramos esa conexión." };
  if (conn.status === "desconectada") return { ok: false, error: "Esa cuenta está desconectada." };
  if (!mpConfigured()) return { ok: false, error: "Falta configurar la aplicación de Mercado Pago." };
  if (!conn.account_id) return { ok: false, error: "La conexión no tiene una cuenta de Caja. Elegile una en Cuentas." };
  const { data: acc } = await ctx.admin.from("cash_accounts").select("*").eq("id", conn.account_id).eq("organization_id", ctx.orgId).maybeSingle();
  const account = acc as CashAccount | null;
  if (!account) return { ok: false, error: "La cuenta de Caja de esta conexión ya no existe." };

  const nowIso = new Date().toISOString();
  // Se vuelve 3 días para atrás: un pago puede aprobarse después de creado.
  const fromIso = conn.synced_until ? new Date(Date.parse(conn.synced_until) - 3 * 86_400_000).toISOString() : (conn.sync_from ?? new Date(Date.now() - 45 * 86_400_000).toISOString());
  const run = async (token: string) => {
    const payments = await fetchPayments(token, conn.mp_user_id, fromIso, nowIso);
    const up = await upsertLines(ctx, account, payments.lines, conn.id);
    const report = await syncReport(ctx, conn, account, token, opts.manual ? REPORT_EVERY_MANUAL_MS : REPORT_EVERY_MS);
    const matched = await autoMatchAccount(ctx, account.id);
    const summary: MpSyncSummary = {
      fetched: payments.fetched,
      inserted: up.inserted + report.inserted,
      updated: up.updated + report.updated,
      matched,
      report: report.state,
      report_error: report.error,
      report_retry_at: report.retryAt,
      report_note: report.note,
      note: payments.truncated ? "Hay más de 1.000 pagos en una semana: puede faltar alguno hasta que llegue el reporte." : null,
    };
    await markConnection(ctx, conn.id, { status: "activa", synced_until: nowIso, last_sync_at: nowIso, last_sync_error: null, last_sync_summary: summary, ...report.patch });
    return summary;
  };

  try {
    let token = await accessToken(ctx, conn);
    try {
      return { ok: true, summary: await run(token), accountId: account.id };
    } catch (e) {
      if (!isAuthFailure(e)) throw e;
      // El token pudo haberse revocado o vencido antes de tiempo: una renovación y un reintento.
      token = await accessToken(ctx, conn, true);
      return { ok: true, summary: await run(token), accountId: account.id };
    }
  } catch (e) {
    const auth = isAuthFailure(e);
    const message = auth ? "Mercado Pago ya no reconoce el permiso de esta cuenta: hay que conectarla de nuevo." : e instanceof Error ? e.message.slice(0, 200) : "No se pudo sincronizar.";
    logAdminError(`syncMpConnection ${conn.id}`, e);
    await markConnection(ctx, conn.id, { status: auth ? "reconectar" : "error", last_sync_at: nowIso, last_sync_error: message });
    return { ok: false, error: message };
  }
}

/** Corta el permiso: borra los tokens guardados. Los movimientos importados quedan. */
export async function disconnectMp(ctx: AdminCtx, connectionId: string): Promise<ActionResult> {
  if (!isUuid(connectionId)) return { ok: false, error: "Conexión inválida." };
  const { data } = await ctx.admin.from("admin_mp_connections").select("id, access_token_secret_id, refresh_token_secret_id").eq("id", connectionId).eq("organization_id", ctx.orgId).maybeSingle();
  const conn = data as Pick<AdminMpConnection, "id" | "access_token_secret_id" | "refresh_token_secret_id"> | null;
  if (!conn) return { ok: false, error: "No encontramos esa conexión." };
  await Promise.all([wipeSecret(ctx.admin, conn.access_token_secret_id), wipeSecret(ctx.admin, conn.refresh_token_secret_id)]);
  // La cuenta de Caja queda libre para conectar otra (el índice único mira `account_id`).
  const { error } = await ctx.admin.from("admin_mp_connections").update({ status: "desconectada", account_id: null, token_expires_at: null, last_sync_error: null }).eq("id", conn.id).eq("organization_id", ctx.orgId);
  if (error) return dbFailure("disconnectMp", error, "No se pudo desconectar.");
  return { ok: true };
}

/**
 * Lo que corre solo cada pocos minutos: sincroniza las conexiones que hace más
 * de media hora que no se miran, de a pocas por vuelta para no pasarse de tiempo.
 * Una que espera un reporte se vuelve a mirar a los pocos minutos: Mercado Pago
 * lo arma en un rato y es lo que trae las salidas.
 */
export async function runMpBackgroundSync(limit = 3): Promise<{ synced: number; failed: number }> {
  if (!mpConfigured()) return { synced: 0, failed: 0 };
  const { createAdminClient } = await import("@/lib/supabase/server");
  const admin = createAdminClient();
  const cutoff = new Date(Date.now() - 30 * 60_000).toISOString();
  const waitingCutoff = new Date(Date.now() - 4 * 60_000).toISOString();
  const { data } = await admin
    .from("admin_mp_connections")
    .select("id, organization_id, connected_by")
    .in("status", ["activa", "error"])
    .not("account_id", "is", null)
    .or(`last_sync_at.is.null,last_sync_at.lt.${cutoff},and(report_requested_at.not.is.null,last_sync_at.lt.${waitingCutoff})`)
    .order("last_sync_at", { ascending: true, nullsFirst: true })
    .limit(limit);
  let synced = 0;
  let failed = 0;
  for (const c of (data ?? []) as Array<{ id: string; organization_id: string; connected_by: string | null }>) {
    const ctx = await adminSystemContext(c.organization_id, { userId: c.connected_by ?? "00000000-0000-0000-0000-000000000000" });
    if (!ctx) continue;
    const r = await syncMpConnection(ctx, c.id);
    if (r.ok) synced++;
    else failed++;
  }
  return { synced, failed };
}
