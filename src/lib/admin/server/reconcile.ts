import "server-only";
import { countsInBalance } from "@/lib/cash/control";
import { ymdInTz, zonedTimeToUtc } from "@/lib/dates";
import type { CashAccount, CashMovement } from "@/lib/types/database";
import { findCandidates, matchStatement, reconciliationTotals, type MatchCandidate, type ReconciliationTotals } from "../matching";
import { addMonths, monthRangeIso } from "../periods";
import { openingPosition, reconcileLinesFilter, reconcileStartMonth } from "../reconcile-window";
import type { NewLine } from "../statements";
import type { AdminCategory, AdminMpConnection, AdminStatementLine, LineSource } from "../types";
import { num, round2 } from "../types";
import { dbFailure, isUuid, logAdminError, type ActionError, type ActionResult, type AdminCtx } from "./access";
import { insertExpenseMovement, loadCategories, resolveSupplier } from "./ledger";

/**
 * Conciliación: el extracto real de una cuenta (`admin_statement_lines`) contra
 * los movimientos de Caja de esa misma cuenta. Cada renglón queda conciliado
 * (con UN movimiento), pendiente o marcado «no va». Un movimiento se concilia
 * contra un solo renglón (índice único en la base).
 */

export const LINE_COLUMNS =
  "id, organization_id, account_id, connection_id, source, external_id, occurred_at, direction, amount, gross_amount, fee_amount, tax_amount, currency, kind, description, counterparty, payment_method, reference, status, balance_after, match_status, movement_id, match_kind, matched_by, matched_at, note, created_at, updated_at";

type LineRow = AdminStatementLine;

function toLine(r: Record<string, unknown>): LineRow {
  const l = r as unknown as LineRow;
  return {
    ...l,
    amount: num(l.amount),
    gross_amount: l.gross_amount === null ? null : num(l.gross_amount),
    fee_amount: l.fee_amount === null ? null : num(l.fee_amount),
    tax_amount: l.tax_amount === null ? null : num(l.tax_amount),
    balance_after: l.balance_after === null ? null : num(l.balance_after),
  };
}

function occurredIso(line: NewLine, tz: string): string {
  if ("iso" in line.occurred) return line.occurred.iso;
  return zonedTimeToUtc(line.occurred.ymd, line.occurred.time ?? "12:00", tz).toISOString();
}

export type UpsertSummary = {
  total: number;
  inserted: number;
  updated: number;
  skipped: number;
  /** Renglones nuevos que no se pudieron guardar (no por repetidos): quien llama no puede darlos por leídos. */
  failed: number;
};

/**
 * Guarda renglones de extracto sin duplicar (por `external_id`). Lo que ya
 * estaba se enriquece (saldo, comisión) pero nunca pierde su conciliación ni
 * cambia de importe una vez conciliado.
 */
export async function upsertLines(ctx: AdminCtx, account: CashAccount, lines: NewLine[], connectionId: string | null = null): Promise<UpsertSummary> {
  const summary: UpsertSummary = { total: lines.length, inserted: 0, updated: 0, skipped: 0, failed: 0 };
  const usable = lines.filter((l) => {
    const ok = !l.currency || l.currency === account.currency;
    if (!ok) summary.skipped++;
    return ok && l.amount > 0;
  });
  if (usable.length === 0) return summary;

  const existing = new Map<string, { id: string; match_status: string; source: LineSource; amount: number }>();
  for (let i = 0; i < usable.length; i += 200) {
    const ids = usable.slice(i, i + 200).map((l) => l.external_id);
    const { data } = await ctx.admin.from("admin_statement_lines").select("id, external_id, match_status, source, amount").eq("account_id", account.id).in("external_id", ids);
    for (const r of (data ?? []) as Array<{ id: string; external_id: string; match_status: string; source: LineSource; amount: number | string }>) {
      existing.set(r.external_id, { id: r.id, match_status: r.match_status, source: r.source, amount: num(r.amount) });
    }
  }

  const fresh = usable.filter((l) => !existing.has(l.external_id));
  // Todas las filas con las mismas claves: PostgREST manda NULL (no DEFAULT) en las que falten.
  const toRow = (l: NewLine) => ({
    organization_id: ctx.orgId,
    account_id: account.id,
    connection_id: connectionId,
    source: l.source,
    external_id: l.external_id,
    occurred_at: occurredIso(l, ctx.tz),
    direction: l.direction,
    amount: l.amount,
    gross_amount: l.gross_amount,
    fee_amount: l.fee_amount,
    tax_amount: l.tax_amount,
    currency: account.currency,
    kind: l.kind,
    description: l.description,
    counterparty: l.counterparty,
    payment_method: l.payment_method,
    reference: l.reference,
    status: l.status,
    balance_after: l.balance_after,
    raw: l.raw,
    match_status: "pendiente",
  });
  for (let i = 0; i < fresh.length; i += 250) {
    const batch = fresh.slice(i, i + 250).map(toRow);
    const { error } = await ctx.admin.from("admin_statement_lines").insert(batch);
    if (error) {
      // Una importación a la par pudo meter alguno: se insertan de a uno y se saltean los repetidos.
      for (const row of batch) {
        const { error: one } = await ctx.admin.from("admin_statement_lines").insert(row);
        if (!one) summary.inserted++;
        else if (!/admin_statement_lines_ext_key/.test(one.message)) {
          summary.failed++;
          logAdminError("upsertLines.insert", one);
        }
      }
    } else summary.inserted += batch.length;
  }

  for (const l of usable) {
    const prev = existing.get(l.external_id);
    if (!prev) continue;
    const patch: Record<string, unknown> = {};
    if (l.balance_after !== null) patch.balance_after = l.balance_after;
    if (l.gross_amount !== null) patch.gross_amount = l.gross_amount;
    if (l.fee_amount !== null) patch.fee_amount = l.fee_amount;
    if (l.tax_amount !== null) patch.tax_amount = l.tax_amount;
    // El reporte es lo que de verdad entró a la cuenta: corrige el neto que estimó la API, salvo que ya esté conciliado.
    if (l.source === "mp_reporte" && prev.source === "mp_api") {
      patch.source = "mp_reporte";
      if (prev.match_status !== "conciliado" && Math.abs(prev.amount - l.amount) > 0.004) patch.amount = l.amount;
    }
    if (Object.keys(patch).length === 0) continue;
    const { error } = await ctx.admin.from("admin_statement_lines").update(patch).eq("id", prev.id).eq("organization_id", ctx.orgId);
    if (!error) summary.updated++;
  }
  return summary;
}

type MovementLite = { id: string; occurred_at: string; created_at: string; direction: "in" | "out"; amount: number; description: string | null; category: string; party: string | null };

async function loadAccountMovements(ctx: AdminCtx, accountId: string, fromIso: string, toIso: string): Promise<MovementLite[]> {
  const out: MovementLite[] = [];
  for (let from = 0; from < 20_000; from += 1000) {
    const { data, error } = await ctx.admin
      .from("v_cash_movements_search")
      .select("id, occurred_at, created_at, direction, amount, description, category, party_name")
      .eq("organization_id", ctx.orgId)
      .eq("account_id", accountId)
      .gte("occurred_at", fromIso)
      .lt("occurred_at", toIso)
      .order("occurred_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as unknown as Array<{ id: string; occurred_at: string; created_at: string; direction: "in" | "out"; amount: number | string; description: string | null; category: string; party_name: string | null }>;
    out.push(...page.map((m) => ({ id: m.id, occurred_at: m.occurred_at, created_at: m.created_at, direction: m.direction, amount: num(m.amount), description: m.description, category: m.category, party: m.party_name?.trim() || null })));
    if (page.length < 1000) break;
  }
  return out;
}

async function linkedMovementIds(ctx: AdminCtx, accountId: string): Promise<Set<string>> {
  const ids = new Set<string>();
  for (let from = 0; from < 50_000; from += 1000) {
    const { data } = await ctx.admin.from("admin_statement_lines").select("movement_id").eq("account_id", accountId).not("movement_id", "is", null).range(from, from + 999);
    const page = (data ?? []) as Array<{ movement_id: string | null }>;
    for (const r of page) if (r.movement_id) ids.add(r.movement_id);
    if (page.length < 1000) break;
  }
  return ids;
}

const toMatchLine = (l: LineRow) => ({ id: l.id, direction: l.direction, amount: l.amount, gross: l.gross_amount, occurredAt: l.occurred_at, description: l.description, counterparty: l.counterparty });
const toMatchMovement = (m: MovementLite) => ({ id: m.id, direction: m.direction, amount: m.amount, occurredAt: m.occurred_at, description: m.description, party: m.party });

/** Concilia solo lo que coincide al centavo y en fecha. Devuelve cuántos cruzó. */
export async function autoMatchAccount(ctx: AdminCtx, accountId: string): Promise<number> {
  const { data } = await ctx.admin
    .from("admin_statement_lines")
    .select(LINE_COLUMNS)
    .eq("organization_id", ctx.orgId)
    .eq("account_id", accountId)
    .eq("match_status", "pendiente")
    .order("occurred_at", { ascending: false })
    .limit(2000);
  const lines = ((data ?? []) as Array<Record<string, unknown>>).map(toLine);
  if (lines.length === 0) return 0;
  const times = lines.map((l) => Date.parse(l.occurred_at));
  const fromIso = new Date(Math.min(...times) - 11 * 86_400_000).toISOString();
  const toIso = new Date(Math.max(...times) + 11 * 86_400_000).toISOString();
  const [movements, linked] = await Promise.all([loadAccountMovements(ctx, accountId, fromIso, toIso), linkedMovementIds(ctx, accountId)]);
  const free = movements.filter((m) => !linked.has(m.id));
  const { pairs } = matchStatement(lines.map(toMatchLine), free.map(toMatchMovement));
  let matched = 0;
  const now = new Date().toISOString();
  for (const p of pairs) {
    const { error } = await ctx.admin
      .from("admin_statement_lines")
      .update({ match_status: "conciliado", movement_id: p.movementId, match_kind: "auto", matched_by: null, matched_at: now })
      .eq("id", p.lineId)
      .eq("organization_id", ctx.orgId)
      .eq("match_status", "pendiente");
    if (!error) matched++;
  }
  return matched;
}

// ── Lo que pide conciliar ────────────────────────────────────────────────────

/** Las cuentas activas con su saldo inicial (de ahí sale desde cuándo se concilia cada una). */
async function reconcileAccounts(ctx: AdminCtx): Promise<Array<{ id: string; opening_balance_at: string | null }>> {
  const { data } = await ctx.admin.from("cash_accounts").select("id, opening_balance_at").eq("organization_id", ctx.orgId).eq("active", true);
  return (data ?? []) as Array<{ id: string; opening_balance_at: string | null }>;
}

/**
 * Cuántos renglones piden conciliar: pendientes, de una cuenta activa y desde
 * el mes en que arrancó su saldo (`reconcileStartIso`). Lo anterior ya está en
 * el saldo inicial: contarlo llenaba la pestaña de «99+» con octubre.
 */
export async function countLinesToReconcile(ctx: AdminCtx): Promise<number> {
  const filter = reconcileLinesFilter(await reconcileAccounts(ctx), ctx.tz);
  if (!filter) return 0;
  const { count } = await ctx.admin.from("admin_statement_lines").select("id", { count: "exact", head: true }).eq("organization_id", ctx.orgId).eq("match_status", "pendiente").or(filter);
  return count ?? 0;
}

/**
 * Renglones ya resueltos por cuenta: conciliados, o conciliados + «no va».
 * Paginado: PostgREST corta en 1000 filas sin avisar, y con el reporte de
 * Mercado Pago una sola cuenta trae cientos.
 */
export async function resolvedLinesByAccount(ctx: AdminCtx, which: "conciliados" | "resueltos"): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let from = 0; from < 50_000; from += 1000) {
    let q = ctx.admin.from("admin_statement_lines").select("account_id").eq("organization_id", ctx.orgId);
    q = which === "conciliados" ? q.eq("match_status", "conciliado") : q.neq("match_status", "pendiente");
    const { data } = await q.order("id").range(from, from + 999);
    const page = (data ?? []) as Array<{ account_id: string }>;
    for (const r of page) out.set(r.account_id, (out.get(r.account_id) ?? 0) + 1);
    if (page.length < 1000) break;
  }
  return out;
}

/** Lo mismo que `countLinesToReconcile`, por cuenta. */
export async function linesToReconcileByAccount(ctx: AdminCtx): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const filter = reconcileLinesFilter(await reconcileAccounts(ctx), ctx.tz);
  if (!filter) return out;
  for (let from = 0; from < 20_000; from += 1000) {
    const { data } = await ctx.admin
      .from("admin_statement_lines")
      .select("account_id")
      .eq("organization_id", ctx.orgId)
      .eq("match_status", "pendiente")
      .or(filter)
      .order("id")
      .range(from, from + 999);
    const page = (data ?? []) as Array<{ account_id: string }>;
    for (const r of page) out.set(r.account_id, (out.get(r.account_id) ?? 0) + 1);
    if (page.length < 1000) break;
  }
  return out;
}

// ── La pantalla ──────────────────────────────────────────────────────────────

export type LineView = LineRow & {
  movement: MovementLite | null;
  suggestions: Array<MatchCandidate & { movement: MovementLite }>;
  /** Conciliado contra el bruto y todavía falta cargar la comisión que se quedó la billetera. */
  fee_pending: number | null;
  /** Antes del saldo inicial de la cuenta (ver `openingPosition`): esa plata ya está en el saldo de arranque. */
  opening: null | "historia" | "arranque";
  /**
   * Conciliado, de antes del saldo inicial, y su movimiento de Caja igual suma
   * al saldo (fecha posterior, o cargado después con fecha de las 24 h previas):
   * esa plata está dos veces. «fecha» = se arregla poniéndole al movimiento la
   * fecha real (la del extracto); «saldo_inicial» = ni así deja de sumar
   * (`cash_movement_counts`), hay que bajar el saldo inicial por ese importe.
   */
  doubled: null | "fecha" | "saldo_inicial";
};

export type ReconciliationView = {
  account: CashAccount;
  month: string;
  systemBalance: number;
  connection: Pick<AdminMpConnection, "id" | "nickname" | "status" | "last_sync_at" | "last_sync_error" | "reported_balance" | "reported_balance_at" | "synced_until"> | null;
  lines: LineView[];
  /** Movimientos de Caja de ese mes que el extracto no muestra. */
  orphans: MovementLite[];
  totals: ReconciliationTotals;
  /** Qué días cubre el extracto cargado de esta cuenta (para no llamar «huérfano» a lo que está fuera). */
  coverage: { from: string | null; to: string | null; lines: number };
  statementBalance: { amount: number; at: string } | null;
  feesPending: { count: number; total: number };
  /** El mes desde el que se concilia esta cuenta (el de su saldo inicial); null = sin saldo inicial. */
  startMonth: string | null;
  /** Lo que suma dos veces (ver `LineView.doubled`). */
  doubled: { count: number; total: number };
};

export async function loadReconciliation(ctx: AdminCtx, accountId: string, month: string, balances: Record<string, number>): Promise<ReconciliationView | null> {
  if (!isUuid(accountId)) return null;
  const { data: acc } = await ctx.admin.from("cash_accounts").select("*").eq("id", accountId).eq("organization_id", ctx.orgId).maybeSingle();
  const account = acc as CashAccount | null;
  if (!account) return null;
  const range = monthRangeIso(month, ctx.tz);
  const wide = { fromIso: monthRangeIso(addMonths(month, -1), ctx.tz).fromIso, toIso: monthRangeIso(addMonths(month, 1), ctx.tz).toIso };

  const [linesRes, movements, linked, coverageFirst, coverageLast, lastBalance, conn, countRes] = await Promise.all([
    ctx.admin
      .from("admin_statement_lines")
      .select(`${LINE_COLUMNS}, raw`)
      .eq("organization_id", ctx.orgId)
      .eq("account_id", accountId)
      .gte("occurred_at", range.fromIso)
      .lt("occurred_at", range.toIso)
      .order("occurred_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(3000),
    loadAccountMovements(ctx, accountId, wide.fromIso, wide.toIso),
    linkedMovementIds(ctx, accountId),
    ctx.admin.from("admin_statement_lines").select("occurred_at").eq("account_id", accountId).order("occurred_at", { ascending: true }).limit(1),
    ctx.admin.from("admin_statement_lines").select("occurred_at").eq("account_id", accountId).order("occurred_at", { ascending: false }).limit(1),
    ctx.admin.from("admin_statement_lines").select("balance_after, occurred_at").eq("account_id", accountId).not("balance_after", "is", null).order("occurred_at", { ascending: false }).limit(1),
    ctx.admin
      .from("admin_mp_connections")
      .select("id, nickname, status, last_sync_at, last_sync_error, reported_balance, reported_balance_at, synced_until")
      .eq("organization_id", ctx.orgId)
      .eq("account_id", accountId)
      .neq("status", "desconectada")
      .maybeSingle(),
    ctx.admin.from("admin_statement_lines").select("id", { count: "exact", head: true }).eq("account_id", accountId),
  ]);

  const rawLines = (linesRes.data ?? []) as Array<Record<string, unknown>>;
  const lines = rawLines.map(toLine);
  const byId = new Map(movements.map((m) => [m.id, m]));
  const free = movements.filter((m) => !linked.has(m.id));
  const pending = lines.filter((l) => l.match_status === "pendiente");
  const { suggestions } = matchStatement(pending.map(toMatchLine), free.map(toMatchMovement), { autoWindowDays: -1 });

  // Un conciliado cuyo movimiento quedó fuera de la ventana cargada: se trae aparte.
  const missing = lines.filter((l) => l.movement_id && !byId.has(l.movement_id)).map((l) => l.movement_id!);
  for (let i = 0; i < missing.length; i += 200) {
    const { data } = await ctx.admin
      .from("v_cash_movements_search")
      .select("id, occurred_at, created_at, direction, amount, description, category, party_name")
      .eq("organization_id", ctx.orgId)
      .in("id", missing.slice(i, i + 200));
    for (const m of (data ?? []) as unknown as Array<{ id: string; occurred_at: string; created_at: string; direction: "in" | "out"; amount: number | string; description: string | null; category: string; party_name: string | null }>) {
      byId.set(m.id, { id: m.id, occurred_at: m.occurred_at, created_at: m.created_at, direction: m.direction, amount: num(m.amount), description: m.description, category: m.category, party: m.party_name });
    }
  }

  let feesCount = 0;
  let feesTotal = 0;
  let doubledCount = 0;
  let doubledTotal = 0;
  const anchor = account.opening_balance_at ?? null;
  const view: LineView[] = lines.map((l, i) => {
    const movement = l.movement_id ? (byId.get(l.movement_id) ?? null) : null;
    const raw = (rawLines[i].raw ?? {}) as { fee_movement_id?: string };
    const opening = openingPosition(l.occurred_at, anchor);
    // Se concilió contra el bruto: la diferencia con lo que entró es la comisión, que todavía no está en Caja.
    // Lo de antes del saldo inicial no: ese saldo ya es el neto, y la comisión cargada hoy sumaría (ver registerLineFees).
    const diff = movement && l.direction === "in" ? round2(movement.amount - l.amount) : 0;
    const feePending = !opening && l.match_status === "conciliado" && diff > 0.004 && !raw.fee_movement_id ? diff : null;
    if (feePending) {
      feesCount++;
      feesTotal += feePending;
    }
    const doubled: LineView["doubled"] =
      opening && movement && l.match_status === "conciliado" && countsInBalance(movement.occurred_at, movement.created_at, anchor)
        ? countsInBalance(l.occurred_at, movement.created_at, anchor)
          ? "saldo_inicial"
          : "fecha"
        : null;
    if (doubled && movement) {
      doubledCount++;
      doubledTotal += movement.amount;
    }
    return {
      ...l,
      movement,
      suggestions: (suggestions[l.id] ?? []).map((c) => ({ ...c, movement: byId.get(c.movementId)! })).filter((s) => s.movement),
      fee_pending: feePending,
      opening,
      doubled,
    };
  });

  const from = (coverageFirst.data?.[0] as { occurred_at: string } | undefined)?.occurred_at ?? null;
  const to = (coverageLast.data?.[0] as { occurred_at: string } | undefined)?.occurred_at ?? null;
  // Un movimiento es «huérfano» sólo dentro de lo que el extracto cubre (con un día de margen).
  const orphans =
    from && to
      ? free.filter((m) => m.occurred_at >= range.fromIso && m.occurred_at < range.toIso && m.occurred_at >= new Date(Date.parse(from) - 86_400_000).toISOString() && m.occurred_at <= new Date(Date.parse(to) + 86_400_000).toISOString())
      : [];
  const bal = lastBalance.data?.[0] as { balance_after: number | string; occurred_at: string } | undefined;
  const connection = (conn.data as ReconciliationView["connection"]) ?? null;
  const statementBalance =
    connection?.reported_balance !== null && connection?.reported_balance !== undefined && connection.reported_balance_at
      ? { amount: num(connection.reported_balance), at: connection.reported_balance_at }
      : bal
        ? { amount: num(bal.balance_after), at: bal.occurred_at }
        : null;

  return {
    account,
    month,
    systemBalance: balances[account.id] ?? num(account.opening_balance),
    connection,
    lines: view,
    orphans,
    totals: reconciliationTotals(lines, orphans),
    coverage: { from: from ? ymdInTz(new Date(from), ctx.tz) : null, to: to ? ymdInTz(new Date(to), ctx.tz) : null, lines: countRes.count ?? 0 },
    statementBalance,
    feesPending: { count: feesCount, total: round2(feesTotal) },
    startMonth: reconcileStartMonth(account.opening_balance_at, ctx.tz),
    doubled: { count: doubledCount, total: round2(doubledTotal) },
  };
}

// ── Acciones sobre un renglón ────────────────────────────────────────────────

async function getLine(ctx: AdminCtx, lineId: string): Promise<(LineRow & { raw: Record<string, unknown> | null }) | null> {
  if (!isUuid(lineId)) return null;
  const { data } = await ctx.admin.from("admin_statement_lines").select(`${LINE_COLUMNS}, raw`).eq("id", lineId).eq("organization_id", ctx.orgId).maybeSingle();
  if (!data) return null;
  return { ...toLine(data as Record<string, unknown>), raw: ((data as Record<string, unknown>).raw as Record<string, unknown> | null) ?? null };
}

async function link(ctx: AdminCtx, lineId: string, movementId: string, kind: "manual" | "creado"): Promise<ActionError | null> {
  const { error } = await ctx.admin
    .from("admin_statement_lines")
    .update({ match_status: "conciliado", movement_id: movementId, match_kind: kind, matched_by: ctx.userId, matched_at: new Date().toISOString() })
    .eq("id", lineId)
    .eq("organization_id", ctx.orgId);
  return error ? dbFailure("reconcile.link", error, "No se pudo conciliar.") : null;
}

export async function matchLine(ctx: AdminCtx, lineId: string, movementId: string): Promise<ActionResult<{ accountId: string }>> {
  const line = await getLine(ctx, lineId);
  if (!line) return { ok: false, error: "No encontramos ese renglón." };
  if (!isUuid(movementId)) return { ok: false, error: "Elegí el movimiento." };
  const { data: mv } = await ctx.admin.from("cash_movements").select("id, account_id, direction").eq("id", movementId).eq("organization_id", ctx.orgId).maybeSingle();
  const m = mv as Pick<CashMovement, "id" | "account_id" | "direction"> | null;
  if (!m) return { ok: false, error: "No encontramos ese movimiento." };
  if (m.account_id !== line.account_id) return { ok: false, error: "Ese movimiento es de otra cuenta." };
  if (m.direction !== line.direction) return { ok: false, error: "Uno es una entrada y el otro una salida: no pueden ser lo mismo." };
  const err = await link(ctx, line.id, m.id, "manual");
  return err ?? { ok: true, accountId: line.account_id };
}

export async function unmatchLine(ctx: AdminCtx, lineId: string): Promise<ActionResult<{ accountId: string; keptMovement: boolean }>> {
  const line = await getLine(ctx, lineId);
  if (!line) return { ok: false, error: "No encontramos ese renglón." };
  const { error } = await ctx.admin
    .from("admin_statement_lines")
    .update({ match_status: "pendiente", movement_id: null, match_kind: null, matched_by: null, matched_at: null })
    .eq("id", line.id)
    .eq("organization_id", ctx.orgId);
  if (error) return dbFailure("unmatchLine", error, "No se pudo deshacer.");
  return { ok: true, accountId: line.account_id, keptMovement: line.match_kind === "creado" };
}

export async function setLineIgnored(ctx: AdminCtx, lineId: string, ignored: boolean, note?: string | null): Promise<ActionResult<{ accountId: string }>> {
  const line = await getLine(ctx, lineId);
  if (!line) return { ok: false, error: "No encontramos ese renglón." };
  if (ignored && line.match_status === "conciliado") return { ok: false, error: "Ese renglón ya está conciliado. Deshacé el cruce primero." };
  const { error } = await ctx.admin
    .from("admin_statement_lines")
    .update({ match_status: ignored ? "ignorado" : "pendiente", note: ignored ? (note ?? "").trim().slice(0, 200) || null : null, matched_by: ignored ? ctx.userId : null, matched_at: ignored ? new Date().toISOString() : null })
    .eq("id", line.id)
    .eq("organization_id", ctx.orgId);
  if (error) return dbFailure("setLineIgnored", error, "No se pudo guardar.");
  return { ok: true, accountId: line.account_id };
}

export type CreateFromLine =
  | { kind: "gasto"; category_id: string | null; supplier_name?: string | null; description?: string | null; unit_id?: string | null; billable_to?: "apartcba" | "owner" }
  | { kind: "ingreso"; description?: string | null }
  | { kind: "transferencia"; other_account_id: string; description?: string | null };

/**
 * «Esto falta en el sistema»: crea en Caja el movimiento que explica el
 * renglón (con su fecha e importe reales) y lo deja conciliado.
 */
export async function createFromLine(ctx: AdminCtx, lineId: string, input: CreateFromLine): Promise<ActionResult<{ accountId: string; movementId: string; otherAccountId?: string }>> {
  const line = await getLine(ctx, lineId);
  if (!line) return { ok: false, error: "No encontramos ese renglón." };
  if (line.match_status === "conciliado") return { ok: false, error: "Ese renglón ya está conciliado." };
  const { data: acc } = await ctx.admin.from("cash_accounts").select("*").eq("id", line.account_id).eq("organization_id", ctx.orgId).maybeSingle();
  const account = acc as CashAccount | null;
  if (!account) return { ok: false, error: "No encontramos la cuenta." };
  // Cargarlo ahora lo sumaría al saldo, y esa plata ya está en el saldo inicial: quedaría dos veces.
  if (openingPosition(line.occurred_at, account.opening_balance_at) === "arranque") {
    return { ok: false, error: "Es de las horas antes del saldo inicial de la cuenta: esa plata ya está en ese saldo, y cargarla ahora la sumaría dos veces. Marcalo «Ya está en el saldo inicial»." };
  }
  const label = (input.description ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || [line.description, line.counterparty].filter(Boolean).join(" · ") || null;

  if (input.kind === "gasto") {
    if (line.direction !== "out") return { ok: false, error: "Un gasto es plata que salió: este renglón es una entrada." };
    let category: AdminCategory | null = null;
    if (input.category_id) {
      category = (await loadCategories(ctx)).find((c) => c.id === input.category_id) ?? null;
      if (!category) return { ok: false, error: "Esa etiqueta ya no existe.", field: "category_id" };
    }
    const sup = await resolveSupplier(ctx, { name: input.supplier_name ?? null, categoryId: category?.id ?? null });
    if (!sup.ok) return sup;
    const r = await insertExpenseMovement(ctx, {
      accountId: line.account_id,
      amount: line.amount,
      occurredAtIso: line.occurred_at,
      category,
      supplierId: sup.supplier?.id ?? null,
      description: label,
      unitId: input.unit_id ?? null,
      billableTo: input.billable_to ?? "apartcba",
    });
    if (!r.ok) return r;
    const err = await link(ctx, line.id, r.movement.id, "creado");
    if (err) {
      await ctx.admin.from("cash_movements").delete().eq("id", r.movement.id).eq("organization_id", ctx.orgId);
      return err;
    }
    return { ok: true, accountId: line.account_id, movementId: r.movement.id };
  }

  const base = { organization_id: ctx.orgId, occurred_at: line.occurred_at, created_by: ctx.userId, billable_to: "apartcba" as const };

  if (input.kind === "ingreso") {
    if (line.direction !== "in") return { ok: false, error: "Este renglón es una salida de plata." };
    const { data, error } = await ctx.admin
      .from("cash_movements")
      .insert({ ...base, account_id: account.id, direction: "in", amount: line.amount, currency: account.currency, category: "other", description: label ?? "Ingreso" })
      .select("id")
      .single();
    if (error || !data) return dbFailure("createFromLine.ingreso", error, "No se pudo registrar el ingreso.");
    const err = await link(ctx, line.id, data.id, "creado");
    if (err) {
      await ctx.admin.from("cash_movements").delete().eq("id", data.id).eq("organization_id", ctx.orgId);
      return err;
    }
    return { ok: true, accountId: account.id, movementId: data.id };
  }

  // Transferencia entre cuentas propias: las dos patas, con la fecha real.
  if (!isUuid(input.other_account_id) || input.other_account_id === account.id) return { ok: false, error: "Elegí la otra cuenta.", field: "other_account_id" };
  const { data: otherRow } = await ctx.admin.from("cash_accounts").select("*").eq("id", input.other_account_id).eq("organization_id", ctx.orgId).maybeSingle();
  const other = otherRow as CashAccount | null;
  if (!other) return { ok: false, error: "No encontramos la otra cuenta.", field: "other_account_id" };
  if (other.currency !== account.currency) {
    return { ok: false, error: "Las cuentas son de monedas distintas: cargá esa transferencia desde Caja, con el tipo de cambio.", field: "other_account_id" };
  }
  if (openingPosition(line.occurred_at, other.opening_balance_at) === "arranque") {
    return { ok: false, error: `Es de las horas antes del saldo inicial de ${other.name.trim()}: allá esa plata ya está en el saldo de arranque y quedaría dos veces. Cargá sólo el movimiento de esta cuenta, desde Caja.`, field: "other_account_id" };
  }
  const outAcc = line.direction === "out" ? account : other;
  const inAcc = line.direction === "out" ? other : account;
  const text = label ?? `Transferencia ${outAcc.name} → ${inAcc.name}`;
  const { data: outMv, error: e1 } = await ctx.admin
    .from("cash_movements")
    .insert({ ...base, account_id: outAcc.id, direction: "out", amount: line.amount, currency: outAcc.currency, category: "transfer", description: text })
    .select("id")
    .single();
  if (e1 || !outMv) return dbFailure("createFromLine.transfer.out", e1, "No se pudo registrar la transferencia.");
  const { data: inMv, error: e2 } = await ctx.admin
    .from("cash_movements")
    .insert({ ...base, account_id: inAcc.id, direction: "in", amount: line.amount, currency: inAcc.currency, category: "transfer", description: text })
    .select("id")
    .single();
  if (e2 || !inMv) {
    await ctx.admin.from("cash_movements").delete().eq("id", outMv.id).eq("organization_id", ctx.orgId);
    return dbFailure("createFromLine.transfer.in", e2, "No se pudo registrar la transferencia. No quedó nada cargado.");
  }
  const { error: e3 } = await ctx.admin.from("cash_transfers").insert({ organization_id: ctx.orgId, from_movement_id: outMv.id, to_movement_id: inMv.id, exchange_rate: 1 });
  const mine = line.direction === "out" ? outMv.id : inMv.id;
  const err = e3 ? dbFailure("createFromLine.transfer.pair", e3, "No se pudo registrar la transferencia.") : await link(ctx, line.id, mine, "creado");
  if (err) {
    await ctx.admin.from("cash_movements").delete().in("id", [outMv.id, inMv.id]).eq("organization_id", ctx.orgId);
    return err;
  }
  return { ok: true, accountId: account.id, movementId: mine, otherAccountId: other.id };
}

/**
 * Carga como gasto la comisión de los cobros que se conciliaron contra el
 * bruto: sin eso, el saldo del sistema queda por arriba del real por
 * exactamente lo que se quedó la billetera.
 */
export async function registerLineFees(ctx: AdminCtx, accountId: string, lineIds: string[]): Promise<ActionResult<{ created: number; total: number }>> {
  if (!isUuid(accountId)) return { ok: false, error: "Cuenta inválida." };
  const ids = lineIds.filter(isUuid).slice(0, 300);
  if (ids.length === 0) return { ok: false, error: "No hay comisiones para cargar." };
  const { data } = await ctx.admin.from("admin_statement_lines").select(`${LINE_COLUMNS}, raw`).eq("organization_id", ctx.orgId).eq("account_id", accountId).eq("match_status", "conciliado").in("id", ids);
  const rows = (data ?? []) as Array<Record<string, unknown>>;
  const { data: accRow } = await ctx.admin.from("cash_accounts").select("opening_balance_at").eq("id", accountId).eq("organization_id", ctx.orgId).maybeSingle();
  const anchor = (accRow as { opening_balance_at: string | null } | null)?.opening_balance_at ?? null;
  const categories = await loadCategories(ctx);
  const category = categories.find((c) => c.active && c.name.toLowerCase() === "comisiones de cobro") ?? categories.find((c) => c.active && c.cash_category === "commission") ?? null;
  let created = 0;
  let total = 0;
  for (const row of rows) {
    const line = toLine(row);
    const raw = (row.raw ?? {}) as Record<string, unknown>;
    if (raw.fee_movement_id || !line.movement_id || line.direction !== "in") continue;
    // De antes del saldo inicial: ese saldo ya era el neto; la comisión cargada hoy podría sumar al saldo y quedaría dos veces.
    if (openingPosition(line.occurred_at, anchor)) continue;
    const { data: mv } = await ctx.admin.from("cash_movements").select("amount").eq("id", line.movement_id).eq("organization_id", ctx.orgId).maybeSingle();
    const fee = round2(num((mv as { amount: number | string } | null)?.amount) - line.amount);
    if (!(fee > 0.004)) continue;
    const r = await insertExpenseMovement(ctx, {
      accountId,
      amount: fee,
      occurredAtIso: line.occurred_at,
      category,
      cashCategory: "commission",
      description: `Comisión e impuestos del cobro${line.counterparty ? ` de ${line.counterparty}` : ""}`,
    });
    if (!r.ok) return created > 0 ? { ok: true, created, total: round2(total) } : r;
    await ctx.admin.from("admin_statement_lines").update({ raw: { ...raw, fee_movement_id: r.movement.id } }).eq("id", line.id).eq("organization_id", ctx.orgId);
    created++;
    total += fee;
  }
  return { ok: true, created, total: round2(total) };
}

/** Candidatos para un renglón, a pedido (cuando la persona abre «buscar otro»). */
export async function searchMovementsForLine(ctx: AdminCtx, lineId: string, text: string): Promise<ActionResult<{ candidates: Array<MatchCandidate & { movement: MovementLite }>; others: MovementLite[] }>> {
  const line = await getLine(ctx, lineId);
  if (!line) return { ok: false, error: "No encontramos ese renglón." };
  const center = Date.parse(line.occurred_at);
  const [movements, linked] = await Promise.all([
    loadAccountMovements(ctx, line.account_id, new Date(center - 45 * 86_400_000).toISOString(), new Date(center + 45 * 86_400_000).toISOString()),
    linkedMovementIds(ctx, line.account_id),
  ]);
  const free = movements.filter((m) => !linked.has(m.id) && m.direction === line.direction);
  const byId = new Map(free.map((m) => [m.id, m]));
  const candidates = findCandidates(toMatchLine(line), free.map(toMatchMovement), { suggestWindowDays: 45, approxTolerance: 0.05 })
    .slice(0, 8)
    .map((c) => ({ ...c, movement: byId.get(c.movementId)! }));
  const q = text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
  const taken = new Set(candidates.map((c) => c.movementId));
  const others = free
    .filter((m) => !taken.has(m.id))
    .filter((m) => {
      if (!q) return true;
      const hay = `${m.description ?? ""} ${m.party ?? ""} ${m.amount}`.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
      return hay.includes(q);
    })
    .slice(0, 20);
  return { ok: true, candidates, others };
}

export type { MovementLite };
