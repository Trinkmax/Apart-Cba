import "server-only";
import { generateKeyPair } from "node:crypto";
import { promisify } from "node:util";
import type { ArcaCsvRow } from "../arca-csv";
import { cbteCodesForTaxCondition, cbteInfo } from "../comprobantes";
import { cleanCuit } from "../cuit";
import type { AdminArcaCredential, AdminArcaPointOfSale, AdminDocument, AdminEntity, ArcaEnvironment, ArcaService, ArcaServiceState, DocDirection, PosSyncState } from "../types";
import { num } from "../types";
import { dbFailure, isUuid, logAdminError, type ActionResult, type AdminCtx } from "./access";
import {
  ArcaError,
  buildCsr,
  constatarComprobante,
  feGetComprobante,
  feLastNumber,
  fePointsOfSale,
  readCertificate,
  wsaaLogin,
  type ArcaAuth,
  type WsComprobante,
} from "./arca-ws";
import { DOC_COLUMNS, getDocumentRow } from "./documents";
import { loadSuppliers, matchSupplier } from "./ledger";
import { putSecret, readSecret } from "./secrets";

const generateKeyPairAsync = promisify(generateKeyPair);

export const CREDENTIAL_COLUMNS =
  "id, organization_id, entity_id, environment, cuit, alias, private_key_secret_id, csr_pem, certificate_pem, certificate_not_after, certificate_subject, status, services, last_error, last_check_at, created_at, updated_at";

const POS_COLUMNS = "id, organization_id, entity_id, number, emission_type, blocked, dropped_on, label, sync_enabled, sync_state, last_sync_at, last_sync_error, created_at, updated_at";

async function getCredential(ctx: AdminCtx, credentialId: string): Promise<AdminArcaCredential | null> {
  if (!isUuid(credentialId)) return null;
  const { data } = await ctx.admin.from("admin_arca_credentials").select(CREDENTIAL_COLUMNS).eq("id", credentialId).eq("organization_id", ctx.orgId).maybeSingle();
  return (data as AdminArcaCredential | null) ?? null;
}

// ── Paso 1: la clave y el pedido de certificado ──────────────────────────────

/**
 * Genera la clave privada (queda en Vault, nunca sale de ahí) y el pedido de
 * certificado (CSR) que la persona sube a ARCA. Volver a generarlo invalida el
 * certificado anterior: el viejo no corresponde a la clave nueva.
 */
export async function createArcaCredential(
  ctx: AdminCtx,
  input: { entityId: string; environment: ArcaEnvironment; alias: string },
): Promise<ActionResult<{ credential: AdminArcaCredential }>> {
  if (!isUuid(input.entityId)) return { ok: false, error: "Elegí el titular." };
  const { data: ent } = await ctx.admin.from("admin_entities").select("*").eq("id", input.entityId).eq("organization_id", ctx.orgId).maybeSingle();
  const entity = ent as AdminEntity | null;
  if (!entity) return { ok: false, error: "No encontramos ese titular." };
  const cuit = cleanCuit(entity.cuit);
  if (!cuit) return { ok: false, error: `Cargale el CUIT a ${entity.name} antes de conectarlo con ARCA.`, field: "cuit" };
  const alias = (input.alias ?? "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,39}$/.test(alias)) {
    return { ok: false, error: "El alias lleva entre 3 y 40 letras, números, puntos o guiones (sin espacios).", field: "alias" };
  }

  let privateKey: string;
  let publicKey: string;
  let csr: string;
  try {
    const pair = await generateKeyPairAsync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
    privateKey = pair.privateKey;
    publicKey = pair.publicKey;
    csr = buildCsr({ privateKeyPem: privateKey, publicKeyPem: publicKey, organization: entity.legal_name || entity.name, alias, cuit });
  } catch (e) {
    logAdminError("createArcaCredential.keygen", e);
    return { ok: false, error: "No se pudo generar la clave. Probá de nuevo." };
  }

  const { data: prev } = await ctx.admin.from("admin_arca_credentials").select(CREDENTIAL_COLUMNS).eq("entity_id", entity.id).eq("environment", input.environment).eq("organization_id", ctx.orgId).maybeSingle();
  const existing = prev as AdminArcaCredential | null;
  try {
    const secretId = await putSecret(ctx.admin, "arca_key", privateKey, existing?.private_key_secret_id);
    const row = {
      organization_id: ctx.orgId,
      entity_id: entity.id,
      environment: input.environment,
      cuit,
      alias,
      private_key_secret_id: secretId,
      csr_pem: csr,
      certificate_pem: null,
      certificate_not_after: null,
      certificate_subject: null,
      status: "esperando_certificado",
      services: {},
      last_error: null,
      last_check_at: null,
      created_by: ctx.userId,
    };
    const q = existing
      ? ctx.admin.from("admin_arca_credentials").update(row).eq("id", existing.id).eq("organization_id", ctx.orgId)
      : ctx.admin.from("admin_arca_credentials").insert(row);
    const { data, error } = await q.select(CREDENTIAL_COLUMNS).single();
    if (error || !data) return dbFailure("createArcaCredential", error, "No se pudo guardar la conexión con ARCA.");
    // Los permisos guardados eran del certificado anterior.
    if (existing) await ctx.admin.from("admin_arca_tickets").delete().eq("credential_id", existing.id);
    return { ok: true, credential: data as AdminArcaCredential };
  } catch (e) {
    logAdminError("createArcaCredential.save", e);
    return { ok: false, error: "No se pudo guardar la clave de forma segura. Probá de nuevo." };
  }
}

// ── Paso 2: el certificado que devuelve ARCA ─────────────────────────────────

export async function saveArcaCertificate(ctx: AdminCtx, credentialId: string, pem: string): Promise<ActionResult<{ credential: AdminArcaCredential }>> {
  const cred = await getCredential(ctx, credentialId);
  if (!cred) return { ok: false, error: "No encontramos esa conexión con ARCA." };
  const key = await readSecret(ctx.admin, cred.private_key_secret_id);
  if (!key) return { ok: false, error: "No está la clave de esta conexión. Generá el pedido de certificado de nuevo." };
  try {
    const info = readCertificate(pem, key);
    if (info.cuit && info.cuit !== cred.cuit) {
      return { ok: false, error: `Ese certificado es del CUIT ${info.cuit} y este titular es ${cred.cuit}.`, field: "certificate" };
    }
    if (Date.parse(info.notAfter) < Date.now()) return { ok: false, error: "Ese certificado ya venció.", field: "certificate" };
    const { data, error } = await ctx.admin
      .from("admin_arca_credentials")
      .update({ certificate_pem: info.pem, certificate_not_after: info.notAfter, certificate_subject: info.subject, status: "lista", last_error: null, services: {} })
      .eq("id", cred.id)
      .eq("organization_id", ctx.orgId)
      .select(CREDENTIAL_COLUMNS)
      .single();
    if (error || !data) return dbFailure("saveArcaCertificate", error, "No se pudo guardar el certificado.");
    await ctx.admin.from("admin_arca_tickets").delete().eq("credential_id", cred.id);
    return { ok: true, credential: data as AdminArcaCredential };
  } catch (e) {
    if (e instanceof ArcaError) return { ok: false, error: e.message, field: "certificate" };
    logAdminError("saveArcaCertificate", e);
    return { ok: false, error: "No se pudo leer el certificado." };
  }
}

// ── El permiso de acceso (ticket), guardado y reusado ────────────────────────

/**
 * El token + sign de un servicio. ARCA da uno por 12 h y no entrega otro
 * mientras ése valga: se guarda en Vault y se reusa hasta 10 minutos antes de
 * vencer. Lanza `ArcaError` con el motivo en castellano.
 */
async function arcaAuth(ctx: AdminCtx, cred: AdminArcaCredential, service: ArcaService): Promise<ArcaAuth> {
  if (!cred.certificate_pem) throw new ArcaError("Falta cargar el certificado de ARCA.", "no_cert");
  if (cred.certificate_not_after && Date.parse(cred.certificate_not_after) < Date.now()) {
    await ctx.admin.from("admin_arca_credentials").update({ status: "vencida" }).eq("id", cred.id);
    throw new ArcaError("El certificado de ARCA venció. Hay que generar uno nuevo.", "cms.cert.expired");
  }
  const { data: t } = await ctx.admin.from("admin_arca_tickets").select("secret_id, expires_at").eq("credential_id", cred.id).eq("service", service).maybeSingle();
  const stored = t as { secret_id: string; expires_at: string } | null;
  if (stored && Date.parse(stored.expires_at) - Date.now() > 10 * 60_000) {
    const raw = await readSecret(ctx.admin, stored.secret_id);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { token: string; sign: string };
        if (parsed.token && parsed.sign) return { token: parsed.token, sign: parsed.sign, cuit: cred.cuit };
      } catch {
        /* se pide uno nuevo */
      }
    }
  }
  const key = await readSecret(ctx.admin, cred.private_key_secret_id);
  if (!key) throw new ArcaError("No está la clave de esta conexión. Generá el pedido de certificado de nuevo.", "no_key");
  const ticket = await wsaaLogin(cred.environment, service, cred.certificate_pem, key);
  const secretId = await putSecret(ctx.admin, `arca_ta_${service}`, JSON.stringify({ token: ticket.token, sign: ticket.sign }), stored?.secret_id);
  await ctx.admin.from("admin_arca_tickets").upsert({ credential_id: cred.id, service, secret_id: secretId, expires_at: ticket.expiresAt }, { onConflict: "credential_id,service" });
  return { token: ticket.token, sign: ticket.sign, cuit: cred.cuit };
}

/**
 * Corre una consulta con el permiso guardado y, si ARCA dice que ese permiso
 * ya no vale (error 600), lo descarta, pide uno nuevo y reintenta una vez.
 * Sin esto, un permiso roto dejaría la conexión trabada hasta que venza (12 h).
 */
async function withAuth<T>(ctx: AdminCtx, cred: AdminArcaCredential, service: ArcaService, fn: (auth: ArcaAuth) => Promise<T>): Promise<T> {
  const auth = await arcaAuth(ctx, cred, service);
  try {
    return await fn(auth);
  } catch (e) {
    if (!(e instanceof ArcaError) || e.code !== "600") throw e;
    await ctx.admin.from("admin_arca_tickets").delete().eq("credential_id", cred.id).eq("service", service);
    return fn(await arcaAuth(ctx, cred, service));
  }
}

// ── Paso 3: probar la conexión ───────────────────────────────────────────────

export type ArcaTestResult = ActionResult<{ credential: AdminArcaCredential; pointsOfSale: AdminArcaPointOfSale[]; services: Partial<Record<ArcaService, ArcaServiceState>> }>;

/** Prueba los dos servicios y trae los puntos de venta. Cada servicio puede andar o no por separado. */
export async function testArcaCredential(ctx: AdminCtx, credentialId: string): Promise<ArcaTestResult> {
  const cred = await getCredential(ctx, credentialId);
  if (!cred) return { ok: false, error: "No encontramos esa conexión con ARCA." };
  if (!cred.certificate_pem) return { ok: false, error: "Primero pegá el certificado que te dio ARCA." };
  const now = new Date().toISOString();
  const services: Partial<Record<ArcaService, ArcaServiceState>> = {};
  let firstError: string | null = null;

  try {
    const points = await withAuth(ctx, cred, "wsfe", (auth) => fePointsOfSale(cred.environment, auth));
    await savePointsOfSale(ctx, cred, points);
    services.wsfe = { ok: true, checked_at: now, message: points.length ? `${points.length} punto${points.length === 1 ? "" : "s"} de venta de web services` : "Sin puntos de venta de web services" };
  } catch (e) {
    const message = e instanceof ArcaError ? e.message : "No se pudo consultar la facturación.";
    if (!(e instanceof ArcaError)) logAdminError("testArcaCredential.wsfe", e);
    services.wsfe = { ok: false, checked_at: now, message };
    firstError ??= message;
  }
  try {
    await arcaAuth(ctx, cred, "wscdc");
    services.wscdc = { ok: true, checked_at: now, message: "Lista para verificar comprobantes" };
  } catch (e) {
    const message = e instanceof ArcaError ? e.message : "No se pudo habilitar la verificación de comprobantes.";
    if (!(e instanceof ArcaError)) logAdminError("testArcaCredential.wscdc", e);
    services.wscdc = { ok: false, checked_at: now, message };
    firstError ??= message;
  }

  const anyOk = Boolean(services.wsfe?.ok || services.wscdc?.ok);
  const { data } = await ctx.admin
    .from("admin_arca_credentials")
    .update({ services, status: anyOk ? "lista" : "error", last_error: anyOk ? null : firstError, last_check_at: now })
    .eq("id", cred.id)
    .eq("organization_id", ctx.orgId)
    .select(CREDENTIAL_COLUMNS)
    .single();
  const { data: pos } = await ctx.admin.from("admin_arca_points_of_sale").select(POS_COLUMNS).eq("organization_id", ctx.orgId).eq("entity_id", cred.entity_id).order("number");
  return { ok: true, credential: (data as AdminArcaCredential) ?? cred, pointsOfSale: (pos as AdminArcaPointOfSale[] | null) ?? [], services };
}

async function savePointsOfSale(ctx: AdminCtx, cred: AdminArcaCredential, points: Array<{ number: number; emissionType: string | null; blocked: boolean; droppedOn: string | null }>): Promise<void> {
  for (const p of points) {
    const { data: existing } = await ctx.admin.from("admin_arca_points_of_sale").select("id").eq("entity_id", cred.entity_id).eq("number", p.number).maybeSingle();
    const fields = { emission_type: p.emissionType, blocked: p.blocked, dropped_on: p.droppedOn };
    if (existing) await ctx.admin.from("admin_arca_points_of_sale").update(fields).eq("id", (existing as { id: string }).id);
    else await ctx.admin.from("admin_arca_points_of_sale").insert({ organization_id: ctx.orgId, entity_id: cred.entity_id, number: p.number, ...fields, sync_enabled: true, sync_state: {} });
  }
}

// ── Comprobantes emitidos por web service ────────────────────────────────────

function wsDocRow(ctx: AdminCtx, cred: AdminArcaCredential, entity: AdminEntity, c: WsComprobante) {
  const info = cbteInfo(c.cbteTipo);
  return {
    organization_id: ctx.orgId,
    direction: "emitido",
    status: "confirmado",
    source: "arca_ws",
    entity_id: entity.id,
    doc_kind: info?.kind ?? "factura",
    letter: info?.letter ?? null,
    cbte_tipo: c.cbteTipo,
    point_of_sale: c.pointOfSale,
    number: c.numberFrom,
    issue_date: c.date,
    due_date: c.dueDate,
    service_from: c.serviceFrom,
    service_to: c.serviceTo,
    issuer_cuit: cred.cuit,
    issuer_name: entity.legal_name || entity.name,
    receiver_doc_type: c.docType,
    receiver_doc: c.docNumber,
    currency: c.currency,
    exchange_rate: c.exchangeRate,
    net_amount: c.net,
    untaxed_amount: c.untaxed,
    exempt_amount: c.exempt,
    vat_amount: c.vat,
    other_taxes_amount: c.otherTaxes,
    total_amount: c.total,
    vat_breakdown: c.vatLines.map((v) => ({ rate: v.rate, base: v.base, amount: v.amount })),
    cae: c.cae,
    cae_due_date: c.caeDueDate,
    auth_mode: c.emissionType === "CAEA" ? "CAEA" : c.cae ? "CAE" : null,
    arca_status: "valido",
    arca_checked_at: new Date().toISOString(),
    notes: c.numberTo > c.numberFrom ? `Lote del ${c.numberFrom} al ${c.numberTo}.` : null,
    confirmed_at: new Date().toISOString(),
  };
}

export type ArcaSyncSummary = { fetched: number; inserted: number; pointsOfSale: number; pending: boolean; errors: string[] };

/**
 * Descarga lo facturado por web service de un titular. Va de a poco (un
 * pedido por comprobante): cada corrida trae hasta `budget` y recuerda por
 * dónde iba (`sync_state`), primero lo nuevo y después hacia atrás hasta el
 * 1° de enero del año pasado.
 */
export async function syncArcaInvoices(ctx: AdminCtx, credentialId: string, budget = 60): Promise<ActionResult<{ summary: ArcaSyncSummary }>> {
  const cred = await getCredential(ctx, credentialId);
  if (!cred) return { ok: false, error: "No encontramos esa conexión con ARCA." };
  if (cred.status !== "lista") return { ok: false, error: "La conexión con ARCA todavía no está lista." };
  const { data: ent } = await ctx.admin.from("admin_entities").select("*").eq("id", cred.entity_id).eq("organization_id", ctx.orgId).maybeSingle();
  const entity = ent as AdminEntity | null;
  if (!entity) return { ok: false, error: "El titular de esa conexión ya no existe." };

  const summary: ArcaSyncSummary = { fetched: 0, inserted: 0, pointsOfSale: 0, pending: false, errors: [] };
  const deadline = Date.now() + 40_000;
  const cutoff = `${Number(ctx.today.slice(0, 4)) - 1}-01-01`;
  let auth: ArcaAuth;
  try {
    // El permiso que sirvió para listar los puntos de venta es el que se usa en toda la tanda.
    auth = await withAuth(ctx, cred, "wsfe", async (a) => {
      await savePointsOfSale(ctx, cred, await fePointsOfSale(cred.environment, a));
      return a;
    });
  } catch (e) {
    const message = e instanceof ArcaError ? e.message : "No se pudo consultar ARCA.";
    if (!(e instanceof ArcaError)) logAdminError("syncArcaInvoices.auth", e);
    await ctx.admin.from("admin_arca_credentials").update({ last_error: message, last_check_at: new Date().toISOString() }).eq("id", cred.id);
    return { ok: false, error: message };
  }

  const { data: posRows } = await ctx.admin.from("admin_arca_points_of_sale").select(POS_COLUMNS).eq("organization_id", ctx.orgId).eq("entity_id", entity.id).eq("sync_enabled", true).order("number");
  const points = ((posRows ?? []) as AdminArcaPointOfSale[]).filter((p) => !p.dropped_on);
  summary.pointsOfSale = points.length;
  const types = cbteCodesForTaxCondition(entity.tax_condition);
  let remaining = budget;
  const out = () => remaining <= 0 || Date.now() > deadline;

  const store = async (c: WsComprobante): Promise<void> => {
    summary.fetched++;
    const { data: exists } = await ctx.admin
      .from("admin_documents")
      .select("id")
      .eq("organization_id", ctx.orgId)
      .eq("direction", "emitido")
      .eq("issuer_cuit", cred.cuit)
      .eq("cbte_tipo", c.cbteTipo)
      .eq("point_of_sale", c.pointOfSale)
      .eq("number", c.numberFrom)
      .neq("status", "descartado")
      .limit(1);
    if (exists?.length) return;
    const { error } = await ctx.admin.from("admin_documents").insert(wsDocRow(ctx, cred, entity, c));
    if (!error) summary.inserted++;
    else if (!/admin_documents_cbte_key/.test(error.message)) logAdminError("syncArcaInvoices.insert", error);
  };

  for (const pos of points) {
    const state: Record<string, PosSyncState> = { ...(pos.sync_state ?? {}) };
    let posError: string | null = null;
    for (const tipo of types) {
      if (out()) break;
      try {
        const last = await feLastNumber(cred.environment, auth, pos.number, tipo);
        remaining--;
        if (last === 0) continue;
        const s = state[String(tipo)] ?? { hi: 0, lo: 0, done: false };
        // Lo nuevo, del más viejo al más nuevo.
        let n = s.hi === 0 ? last : s.hi + 1;
        if (s.hi === 0) {
          // Primera vez: se arranca por el último y se va para atrás.
          s.hi = last;
          s.lo = last + 1;
        } else {
          for (; n <= last && !out(); n++) {
            const c = await feGetComprobante(cred.environment, auth, pos.number, tipo, n);
            remaining--;
            if (c) await store(c);
            s.hi = n;
          }
        }
        // Hacia atrás, hasta el corte.
        while (!s.done && s.lo > 1 && !out()) {
          const target = s.lo - 1;
          const c = await feGetComprobante(cred.environment, auth, pos.number, tipo, target);
          remaining--;
          s.lo = target;
          if (c) {
            if (c.date && c.date < cutoff) s.done = true;
            else await store(c);
          }
        }
        if (s.lo <= 1) s.done = true;
        if (!s.done || s.hi < last) summary.pending = true;
        state[String(tipo)] = s;
      } catch (e) {
        if (e instanceof ArcaError && (e.code === "11002" || e.code === "10104")) {
          posError = e.message;
          break;
        }
        // Un tipo que este contribuyente no emite: ARCA lo rechaza y se sigue con el próximo.
        if (e instanceof ArcaError && !e.transient) continue;
        posError = e instanceof ArcaError ? e.message : "Falló la consulta.";
        if (!(e instanceof ArcaError)) logAdminError("syncArcaInvoices.pos", e);
        break;
      }
    }
    if (posError) summary.errors.push(`Punto de venta ${pos.number}: ${posError}`);
    await ctx.admin
      .from("admin_arca_points_of_sale")
      .update({ sync_state: state, last_sync_at: new Date().toISOString(), last_sync_error: posError })
      .eq("id", pos.id)
      .eq("organization_id", ctx.orgId);
    if (out()) {
      summary.pending = true;
      break;
    }
  }
  await ctx.admin.from("admin_arca_credentials").update({ last_check_at: new Date().toISOString(), last_error: summary.errors[0] ?? null }).eq("id", cred.id);
  return { ok: true, summary };
}

// ── Verificar un comprobante recibido ────────────────────────────────────────

/** La conexión con la que se puede constatar: cualquiera lista sirve (se consulta por el CUIT del emisor). */
async function verifierCredential(ctx: AdminCtx): Promise<AdminArcaCredential | null> {
  const { data } = await ctx.admin.from("admin_arca_credentials").select(CREDENTIAL_COLUMNS).eq("organization_id", ctx.orgId).eq("status", "lista").eq("environment", "produccion").order("created_at");
  const all = (data ?? []) as AdminArcaCredential[];
  return all.find((c) => c.services?.wscdc?.ok) ?? all[0] ?? null;
}

export type VerifyResult = ActionResult<{ document: AdminDocument; status: AdminDocument["arca_status"]; message: string }>;

/** Le pregunta a ARCA si ese comprobante existe con esos datos y guarda la respuesta. */
export async function verifyDocumentWithArca(ctx: AdminCtx, docId: string): Promise<VerifyResult> {
  const doc = await getDocumentRow(ctx, docId);
  if (!doc) return { ok: false, error: "No encontramos ese comprobante." };
  const missing: string[] = [];
  if (!doc.cae) missing.push("el CAE");
  if (!doc.issuer_cuit) missing.push("el CUIT del emisor");
  if (!doc.cbte_tipo) missing.push("el tipo y la letra");
  if (doc.point_of_sale === null) missing.push("el punto de venta");
  if (doc.number === null) missing.push("el número");
  if (!doc.issue_date) missing.push("la fecha");
  if (!(num(doc.total_amount) > 0)) missing.push("el total");
  if (missing.length) return { ok: false, error: `Para verificarlo en ARCA falta ${missing.join(", ")}.` };
  const cred = await verifierCredential(ctx);
  if (!cred) return { ok: false, error: "Todavía no hay una conexión con ARCA. Se configura en Ajustes → ARCA." };

  const save = async (status: AdminDocument["arca_status"], message: string) => {
    const { data } = await ctx.admin
      .from("admin_documents")
      .update({ arca_status: status, arca_checked_at: new Date().toISOString(), arca_message: message.slice(0, 500) })
      .eq("id", doc.id)
      .eq("organization_id", ctx.orgId)
      .select(DOC_COLUMNS)
      .single();
    return (data as unknown as AdminDocument) ?? doc;
  };
  try {
    // El receptor es obligatorio en las «A» (con CUIT) y opcional en el resto; va entero o no va.
    const needsReceiver = [1, 2, 3, 4, 51, 52, 53, 54, 201, 202, 203].includes(doc.cbte_tipo!);
    const receiverDoc = cleanCuit(doc.receiver_doc) ?? (needsReceiver ? cred.cuit : null);
    const r = await withAuth(ctx, cred, "wscdc", (auth) =>
      constatarComprobante(cred.environment, auth, {
        mode: doc.auth_mode ?? "CAE",
        issuerCuit: doc.issuer_cuit!,
        pointOfSale: doc.point_of_sale!,
        cbteTipo: doc.cbte_tipo!,
        number: doc.number!,
        date: doc.issue_date!,
        total: num(doc.total_amount),
        authCode: doc.cae!,
        receiverDocType: receiverDoc ? 80 : null,
        receiverDoc,
      }),
    );
    if (r.approved) {
      const status = r.observations.length ? "observado" : "valido";
      const message = r.observations.length ? r.observations.join(" · ") : "ARCA confirmó el comprobante.";
      return { ok: true, document: await save(status, message), status, message };
    }
    const message = r.observations.join(" · ") || "ARCA no reconoce ese comprobante con esos datos.";
    return { ok: true, document: await save("invalido", message), status: "invalido", message };
  } catch (e) {
    const message = e instanceof ArcaError ? e.message : "No se pudo consultar ARCA.";
    if (!(e instanceof ArcaError)) logAdminError("verifyDocumentWithArca", e);
    return { ok: true, document: await save("error", message), status: "error", message };
  }
}

// ── «Mis Comprobantes» ───────────────────────────────────────────────────────

export type ArcaImportSummary = { total: number; inserted: number; existing: number; skipped: number; direction: DocDirection };

/**
 * Carga una exportación de «Mis Comprobantes». Los emitidos quedan
 * confirmados (son la facturación); los recibidos quedan para revisar, con el
 * proveedor y el rubro sugeridos, para decidir cuál es un gasto del negocio.
 */
export async function importArcaComprobantes(
  ctx: AdminCtx,
  input: { entityId: string; direction: DocDirection; rows: ArcaCsvRow[]; fileName: string | null; from: string | null; to: string | null },
): Promise<ActionResult<{ summary: ArcaImportSummary }>> {
  if (!isUuid(input.entityId)) return { ok: false, error: "Elegí de qué titular son los comprobantes." };
  const { data: ent } = await ctx.admin.from("admin_entities").select("*").eq("id", input.entityId).eq("organization_id", ctx.orgId).maybeSingle();
  const entity = ent as AdminEntity | null;
  if (!entity) return { ok: false, error: "No encontramos ese titular." };
  const ownCuit = cleanCuit(entity.cuit);
  if (!ownCuit) return { ok: false, error: `Cargale el CUIT a ${entity.name} para importar sus comprobantes.` };

  const summary: ArcaImportSummary = { total: input.rows.length, inserted: 0, existing: 0, skipped: 0, direction: input.direction };
  const suppliers = input.direction === "recibido" ? await loadSuppliers(ctx) : [];
  const now = new Date().toISOString();

  type Keyed = { key: string; row: Record<string, unknown> };
  const prepared: Keyed[] = [];
  for (const r of input.rows) {
    const info = cbteInfo(r.cbte_tipo);
    const issuerCuit = input.direction === "emitido" ? ownCuit : cleanCuit(r.counterpart_doc);
    if (!info || !issuerCuit) {
      summary.skipped++;
      continue;
    }
    const supplier = input.direction === "recibido" ? matchSupplier(suppliers, issuerCuit, r.counterpart_name) : null;
    prepared.push({
      key: `${issuerCuit}|${r.cbte_tipo}|${r.point_of_sale}|${r.number}`,
      row: {
        organization_id: ctx.orgId,
        direction: input.direction,
        status: input.direction === "emitido" ? "confirmado" : "revisar",
        source: "arca_csv",
        entity_id: entity.id,
        supplier_id: supplier?.id ?? null,
        category_id: supplier?.default_category_id ?? null,
        doc_kind: info.kind,
        letter: info.letter,
        cbte_tipo: r.cbte_tipo,
        point_of_sale: r.point_of_sale,
        number: r.number,
        issue_date: r.issue_date,
        issuer_cuit: issuerCuit,
        issuer_name: input.direction === "emitido" ? entity.legal_name || entity.name : (r.counterpart_name ?? supplier?.name ?? null),
        receiver_doc_type: input.direction === "emitido" ? r.counterpart_doc_type : 80,
        receiver_doc: input.direction === "emitido" ? r.counterpart_doc : ownCuit,
        receiver_name: input.direction === "emitido" ? r.counterpart_name : entity.legal_name || entity.name,
        currency: ["ARS", "USD", "EUR"].includes(r.currency) ? r.currency : "ARS",
        exchange_rate: r.exchange_rate,
        net_amount: r.net,
        untaxed_amount: r.untaxed,
        exempt_amount: r.exempt,
        vat_amount: r.vat,
        other_taxes_amount: r.other_taxes,
        total_amount: r.total,
        vat_breakdown: r.vat_breakdown,
        cae: r.cae,
        auth_mode: r.cae ? "CAE" : null,
        arca_status: "valido",
        arca_checked_at: now,
        arca_message: "Figura en «Mis Comprobantes» de ARCA.",
        description: input.direction === "recibido" ? (r.counterpart_name ?? null) : null,
        notes: r.number_to ? `Lote del ${r.number} al ${r.number_to}.` : null,
        created_by: ctx.userId,
        confirmed_by: input.direction === "emitido" ? ctx.userId : null,
        confirmed_at: input.direction === "emitido" ? now : null,
      },
    });
  }

  // Lo que ya estaba (por emisor + tipo + punto de venta + número) no se vuelve a cargar.
  const have = new Set<string>();
  const cuits = [...new Set(prepared.map((p) => p.row.issuer_cuit as string))];
  for (let i = 0; i < cuits.length; i += 40) {
    for (let from = 0; from < 100_000; from += 1000) {
      const { data } = await ctx.admin
        .from("admin_documents")
        .select("issuer_cuit, cbte_tipo, point_of_sale, number")
        .eq("organization_id", ctx.orgId)
        .eq("direction", input.direction)
        .neq("status", "descartado")
        .in("issuer_cuit", cuits.slice(i, i + 40))
        .range(from, from + 999);
      const page = (data ?? []) as Array<{ issuer_cuit: string; cbte_tipo: number; point_of_sale: number; number: number }>;
      for (const d of page) have.add(`${d.issuer_cuit}|${d.cbte_tipo}|${d.point_of_sale}|${d.number}`);
      if (page.length < 1000) break;
    }
  }
  const fresh: Array<Record<string, unknown>> = [];
  for (const p of prepared) {
    if (have.has(p.key)) summary.existing++;
    else {
      have.add(p.key);
      fresh.push(p.row);
    }
  }
  for (let i = 0; i < fresh.length; i += 200) {
    const batch = fresh.slice(i, i + 200);
    const { error } = await ctx.admin.from("admin_documents").insert(batch);
    if (!error) {
      summary.inserted += batch.length;
      continue;
    }
    for (const row of batch) {
      const { error: one } = await ctx.admin.from("admin_documents").insert(row);
      if (!one) summary.inserted++;
      else if (/admin_documents_cbte_key/.test(one.message)) summary.existing++;
      else {
        summary.skipped++;
        logAdminError("importArcaComprobantes.insert", one);
      }
    }
  }
  await ctx.admin.from("admin_imports").insert({
    organization_id: ctx.orgId,
    kind: input.direction === "emitido" ? "arca_emitidos" : "arca_recibidos",
    entity_id: entity.id,
    account_id: null,
    file_name: input.fileName?.slice(0, 200) ?? null,
    period_from: input.from,
    period_to: input.to,
    rows_total: summary.total,
    rows_new: summary.inserted,
    rows_existing: summary.existing,
    rows_skipped: summary.skipped,
    summary: null,
    created_by: ctx.userId,
  });
  return { ok: true, summary };
}

// ── Para las pantallas ───────────────────────────────────────────────────────

export type ArcaView = { credentials: AdminArcaCredential[]; pointsOfSale: AdminArcaPointOfSale[] };

/** Las conexiones con ARCA de la organización. El CSR y el certificado se muestran; la clave privada nunca sale de Vault. */
export async function loadArca(ctx: AdminCtx): Promise<ArcaView> {
  const [creds, pos] = await Promise.all([
    ctx.admin.from("admin_arca_credentials").select(CREDENTIAL_COLUMNS).eq("organization_id", ctx.orgId).order("created_at"),
    ctx.admin.from("admin_arca_points_of_sale").select(POS_COLUMNS).eq("organization_id", ctx.orgId).order("number"),
  ]);
  return {
    credentials: ((creds.data ?? []) as AdminArcaCredential[]).map((c) => ({ ...c, private_key_secret_id: null })),
    pointsOfSale: (pos.data ?? []) as AdminArcaPointOfSale[],
  };
}

/** Lo que corre solo a la noche: baja lo facturado de cada conexión lista (de a tandas). */
export async function runArcaBackgroundSync(): Promise<{ credentials: number; inserted: number }> {
  const { createAdminClient } = await import("@/lib/supabase/server");
  const { adminSystemContext } = await import("./access");
  const admin = createAdminClient();
  const { data } = await admin.from("admin_arca_credentials").select("id, organization_id, created_by").eq("status", "lista").eq("environment", "produccion").limit(20);
  let inserted = 0;
  let credentials = 0;
  for (const c of (data ?? []) as Array<{ id: string; organization_id: string; created_by: string | null }>) {
    const ctx = await adminSystemContext(c.organization_id, { userId: c.created_by ?? "00000000-0000-0000-0000-000000000000" });
    if (!ctx) continue;
    const r = await syncArcaInvoices(ctx, c.id, 80);
    credentials++;
    if (r.ok) inserted += r.summary.inserted;
  }
  return { credentials, inserted };
}
