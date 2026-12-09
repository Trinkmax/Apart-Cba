import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { RECEIPT_MIME_EXT, sniffReceiptMime } from "@/lib/marketplace/reservation-view";
import type { CashMovement } from "@/lib/types/database";
import { findCategoryByName, suggestCategory } from "../categories";
import { cbteCodeFor, cbteInfo, isCreditNote, parseFiscalQr, qrCurrency } from "../comprobantes";
import { cleanCuit } from "../cuit";
import { findCandidates } from "../matching";
import type { AdminCategory, AdminDocument, AdminEntity, AdminSupplier, DocExtraction, DocKind, DocLetter, DocSource, FiscalQr } from "../types";
import { num } from "../types";
import { dbFailure, isUuid, logAdminError, type ActionError, type ActionResult, type AdminCtx } from "./access";
import { aiBudgetLeft } from "./ai-budget";
import { labelSoon } from "./labeler";
import { extractDocument, extractionAvailable } from "./extract";
import { insertExpenseMovement, loadCategories, loadEntities, loadSuppliers, matchSupplier, noonIso, resolveSupplier } from "./ledger";

/**
 * El circuito de un comprobante:
 *
 *   subir (URL firmada, directo al bucket privado `admin-docs`)
 *     → registrar (tipo real por sus bytes, huella sha256, ¿ya estaba?, QR fiscal)
 *     → leer (Tex; después de responder, con `after()`)
 *     → revisar (una persona mira y corrige)
 *     → confirmar (queda como gasto en Caja, vinculado a un gasto que ya
 *       estaba, o «por pagar»).
 *
 * Nada llega a Caja sin que una persona confirme.
 */

export const ADMIN_BUCKET = "admin-docs";
export const DOC_MAX_BYTES = 15 * 1024 * 1024;
const SIGNED_URL_TTL = 900;
const OBJECT_NAME = /^\d{4}-\d{2}\/[0-9a-f-]{36}\.(pdf|jpg|png|webp|heic|heif)$/;
const DOC_CURRENCIES = new Set(["ARS", "USD", "EUR"]);
const FILE_TYPE_ERROR = "Tiene que ser un PDF o una imagen (JPG, PNG, WEBP o HEIC).";

export const DOC_COLUMNS =
  "id, organization_id, direction, status, source, entity_id, supplier_id, category_id, doc_kind, letter, cbte_tipo, point_of_sale, number, issue_date, due_date, service_from, service_to, issuer_cuit, issuer_name, receiver_doc_type, receiver_doc, receiver_name, currency, exchange_rate, net_amount, untaxed_amount, exempt_amount, vat_amount, other_taxes_amount, total_amount, vat_breakdown, cae, cae_due_date, auth_mode, qr_data, arca_status, arca_checked_at, arca_message, file_path, file_name, file_mime, file_size, file_sha256, extraction, extraction_error, extracted_at, ai_cost_usd, description, notes, unit_id, billable_to, movement_id, booking_id, duplicate_of, created_by, confirmed_by, confirmed_at, created_at, updated_at";

// ── Subida ───────────────────────────────────────────────────────────────────

/** Paso 1: una URL firmada para que el navegador suba directo al bucket (los archivos no pasan por la función). */
export async function prepareDocUpload(ctx: AdminCtx, input: { size: number; mime: string }): Promise<ActionResult<{ path: string; token: string }>> {
  const size = Number(input?.size);
  if (!Number.isFinite(size) || size <= 0) return { ok: false, error: "Elegí un archivo.", field: "file" };
  if (size > DOC_MAX_BYTES) return { ok: false, error: "El archivo pesa más de 15 MB. Probá con una foto o un PDF más liviano.", field: "file" };
  // Lo que dice el navegador sólo elige la extensión; el tipo real se verifica al registrar.
  const ext = RECEIPT_MIME_EXT[input?.mime] ?? "pdf";
  const path = `${ctx.orgId}/${ctx.today.slice(0, 7)}/${randomUUID()}.${ext}`;
  const { data, error } = await ctx.admin.storage.from(ADMIN_BUCKET).createSignedUploadUrl(path);
  if (error || !data) {
    logAdminError("prepareDocUpload", error);
    return { ok: false, error: "No se pudo preparar la subida. Probá de nuevo." };
  }
  return { ok: true, path: data.path ?? path, token: data.token };
}

function qrPrefill(qr: FiscalQr | null): Record<string, unknown> {
  if (!qr) return {};
  const info = cbteInfo(qr.tipoCmp);
  const currency = qrCurrency(qr.moneda);
  return {
    qr_data: qr,
    issuer_cuit: qr.cuit,
    cbte_tipo: info ? qr.tipoCmp : null,
    doc_kind: info?.kind ?? null,
    letter: info?.letter ?? null,
    point_of_sale: qr.ptoVta,
    number: qr.nroCmp,
    issue_date: qr.fecha,
    total_amount: qr.importe,
    ...(currency && DOC_CURRENCIES.has(currency) ? { currency } : {}),
    exchange_rate: qr.ctz && qr.ctz > 0 ? qr.ctz : null,
    receiver_doc_type: qr.tipoDocRec,
    receiver_doc: qr.nroDocRec,
    cae: qr.codAut,
    auth_mode: qr.codAut ? (qr.tipoCodAut === "A" ? "CAEA" : "CAE") : null,
  };
}

async function removeObject(ctx: AdminCtx, path: string | null | undefined): Promise<void> {
  if (!path) return;
  await ctx.admin.storage.from(ADMIN_BUCKET).remove([path]).catch(() => undefined);
}

async function findByCbteKey(ctx: AdminCtx, d: { direction: string; issuer_cuit: unknown; cbte_tipo: unknown; point_of_sale: unknown; number: unknown }, exceptId?: string) {
  if (!d.issuer_cuit || !d.cbte_tipo || d.point_of_sale === null || d.point_of_sale === undefined || d.number === null || d.number === undefined) return null;
  let q = ctx.admin
    .from("admin_documents")
    .select(DOC_COLUMNS)
    .eq("organization_id", ctx.orgId)
    .eq("direction", d.direction)
    .eq("issuer_cuit", d.issuer_cuit as string)
    .eq("cbte_tipo", d.cbte_tipo as number)
    .eq("point_of_sale", d.point_of_sale as number)
    .eq("number", d.number as number)
    .neq("status", "descartado");
  if (exceptId) q = q.neq("id", exceptId);
  const { data } = await q.limit(1).maybeSingle();
  return (data as unknown as AdminDocument | null) ?? null;
}

export type RegisterResult = ActionResult<{ document: AdminDocument; duplicate: boolean; attached?: boolean }>;

/**
 * Paso 2: registra el archivo subido. Verifica el tipo por sus primeros bytes,
 * calcula la huella y, si ese archivo (o ese comprobante) ya estaba, no lo
 * duplica: devuelve el que había.
 */
export async function registerDocUpload(
  ctx: AdminCtx,
  input: { path: string; fileName?: string | null; source: DocSource; qrText?: string | null },
): Promise<RegisterResult> {
  const prefix = `${ctx.orgId}/`;
  const path = String(input?.path ?? "");
  if (!path.startsWith(prefix) || !OBJECT_NAME.test(path.slice(prefix.length))) {
    return { ok: false, error: "No encontramos el archivo subido. Probá de nuevo." };
  }
  const { data: blob, error } = await ctx.admin.storage.from(ADMIN_BUCKET).download(path);
  if (error || !blob) {
    logAdminError("registerDocUpload.download", error);
    return { ok: false, error: "No encontramos el archivo subido. Probá de nuevo." };
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const mime = sniffReceiptMime(bytes.subarray(0, 2048));
  if (!mime || bytes.byteLength > DOC_MAX_BYTES) {
    await removeObject(ctx, path);
    return { ok: false, error: mime ? "El archivo pesa más de 15 MB." : FILE_TYPE_ERROR, field: "file" };
  }
  const sha = createHash("sha256").update(bytes).digest("hex");

  const { data: same } = await ctx.admin
    .from("admin_documents")
    .select(DOC_COLUMNS)
    .eq("organization_id", ctx.orgId)
    .eq("file_sha256", sha)
    .neq("status", "descartado")
    .limit(1)
    .maybeSingle();
  if (same) {
    await removeObject(ctx, path);
    return { ok: true, document: same as unknown as AdminDocument, duplicate: true };
  }

  const qr = parseFiscalQr(input.qrText);
  const prefill = qrPrefill(qr);
  const fileFields = {
    file_path: path,
    file_name: (input.fileName ?? "").replace(/[\\/]/g, " ").trim().slice(0, 160) || null,
    file_mime: mime,
    file_size: bytes.byteLength,
    file_sha256: sha,
  };

  // El mismo comprobante ya estaba (importado de ARCA, o subido con otra foto).
  if (qr) {
    const existing = await findByCbteKey(ctx, { direction: "recibido", ...(prefill as { issuer_cuit: string; cbte_tipo: number; point_of_sale: number; number: number }) });
    if (existing) {
      if (!existing.file_path) {
        const { data: updated } = await ctx.admin.from("admin_documents").update(fileFields).eq("id", existing.id).eq("organization_id", ctx.orgId).select(DOC_COLUMNS).single();
        return { ok: true, document: (updated as unknown as AdminDocument) ?? existing, duplicate: false, attached: true };
      }
      await removeObject(ctx, path);
      return { ok: true, document: existing, duplicate: true };
    }
  }

  const { data: inserted, error: insErr } = await ctx.admin
    .from("admin_documents")
    .insert({
      organization_id: ctx.orgId,
      direction: "recibido",
      status: "procesando",
      source: qr && input.source === "archivo" ? "qr" : input.source,
      ...fileFields,
      ...prefill,
      arca_status: "sin_verificar",
      created_by: ctx.userId,
    })
    .select(DOC_COLUMNS)
    .single();
  if (insErr || !inserted) {
    await removeObject(ctx, path);
    return dbFailure("registerDocUpload.insert", insErr, "No se pudo registrar el comprobante. Probá de nuevo.");
  }
  return { ok: true, document: inserted as unknown as AdminDocument, duplicate: false };
}

// ── Lectura ──────────────────────────────────────────────────────────────────

/** Lo que queda del presupuesto mensual de IA (vive en ai-budget.ts; se re-exporta por quien lo importaba de acá). */
export { aiBudgetLeft };

type PatchLists = { entities: AdminEntity[]; categories: AdminCategory[]; suppliers: AdminSupplier[] };

/** De lo que leyó Tex (y del QR, que manda) a columnas del comprobante. */
export function extractionPatch(ex: DocExtraction, qr: FiscalQr | null, lists: PatchLists): Record<string, unknown> {
  const code = (qr && cbteInfo(qr.tipoCmp) ? qr.tipoCmp : null) ?? ex.codigo_tipo ?? cbteCodeFor(ex.tipo, ex.letra);
  const info = cbteInfo(code);
  const kind: DocKind = info?.kind ?? ex.tipo;
  const letter: DocLetter | null = info?.letter ?? ex.letra;
  const issuerCuit = qr?.cuit ?? ex.emisor_cuit;
  const receiverDoc = qr?.nroDocRec ?? ex.receptor_documento;

  const own = lists.entities.filter((e) => e.cuit);
  const issuerEntity = issuerCuit ? own.find((e) => e.cuit === issuerCuit) : undefined;
  const direction = issuerEntity ? "emitido" : "recibido";
  const receiverEntity = receiverDoc ? own.find((e) => e.cuit === cleanCuit(receiverDoc)) : undefined;
  const entity = issuerEntity ?? receiverEntity ?? lists.entities.find((e) => e.is_primary) ?? null;

  const supplier = direction === "recibido" ? matchSupplier(lists.suppliers, issuerCuit, ex.emisor_nombre) : null;
  const byName = findCategoryByName(ex.categoria_sugerida, lists.categories);
  const byText = suggestCategory(`${ex.descripcion} ${ex.emisor_nombre ?? ""}`, lists.categories);
  const categoryId = byName?.id ?? supplier?.default_category_id ?? byText?.categoryId ?? null;

  const cae = qr?.codAut ?? ex.cae;
  const qrCur = qrCurrency(qr?.moneda);
  const currency = qrCur && DOC_CURRENCIES.has(qrCur) ? qrCur : DOC_CURRENCIES.has(ex.moneda) ? ex.moneda : "ARS";

  return {
    direction,
    entity_id: entity?.id ?? null,
    supplier_id: supplier?.id ?? null,
    category_id: direction === "recibido" ? categoryId : null,
    doc_kind: kind,
    letter,
    cbte_tipo: info ? code : null,
    point_of_sale: qr?.ptoVta ?? ex.punto_de_venta,
    number: qr?.nroCmp ?? ex.numero,
    issue_date: qr?.fecha ?? ex.fecha_emision,
    due_date: ex.fecha_vencimiento,
    service_from: ex.periodo_desde,
    service_to: ex.periodo_hasta,
    issuer_cuit: issuerCuit,
    issuer_name: ex.emisor_nombre ?? supplier?.name ?? null,
    receiver_doc_type: qr?.tipoDocRec ?? null,
    receiver_doc: receiverDoc,
    receiver_name: ex.receptor_nombre,
    currency,
    exchange_rate: qr?.ctz && qr.ctz > 0 ? qr.ctz : null,
    net_amount: ex.importe_neto,
    untaxed_amount: ex.importe_no_gravado,
    exempt_amount: ex.importe_exento,
    vat_amount: ex.importe_iva,
    other_taxes_amount: ex.importe_otros_tributos,
    total_amount: qr?.importe ?? ex.importe_total,
    vat_breakdown: ex.iva_detalle.map((v) => ({ rate: v.alicuota, base: v.base, amount: v.importe })),
    cae,
    cae_due_date: ex.cae_vencimiento,
    auth_mode: cae ? (qr?.tipoCodAut === "A" ? "CAEA" : "CAE") : null,
    arca_status: cae ? "sin_verificar" : "no_aplica",
    description: ex.descripcion || null,
  };
}

/**
 * Lee el comprobante y lo deja «para revisar». Nunca lanza: si no se puede
 * leer, queda igual para revisar con el motivo, y se carga a mano.
 */
export async function processDocument(ctx: AdminCtx, docId: string): Promise<void> {
  const settle = async (patch: Record<string, unknown>) => {
    await ctx.admin.from("admin_documents").update({ status: "revisar", ...patch }).eq("id", docId).eq("organization_id", ctx.orgId).eq("status", "procesando");
  };
  try {
    const { data } = await ctx.admin.from("admin_documents").select(DOC_COLUMNS).eq("id", docId).eq("organization_id", ctx.orgId).maybeSingle();
    const doc = data as unknown as AdminDocument | null;
    if (!doc || doc.status !== "procesando" || !doc.file_path) return;

    if (!extractionAvailable()) return void (await settle({ extraction_error: "La lectura automática no está configurada. Cargá los datos a mano." }));
    if ((await aiBudgetLeft(ctx)) <= 0) {
      return void (await settle({ extraction_error: "Se llegó al tope mensual de uso de Tex. Cargá los datos a mano o pedí que lo amplíen." }));
    }
    const { data: blob, error } = await ctx.admin.storage.from(ADMIN_BUCKET).download(doc.file_path);
    if (error || !blob) return void (await settle({ extraction_error: "No se pudo abrir el archivo para leerlo." }));

    const [entities, categories, suppliers] = await Promise.all([loadEntities(ctx), loadCategories(ctx), loadSuppliers(ctx)]);
    // Un comprobante recibido es un gasto: sólo etiquetas de gasto.
    const active = categories.filter((c) => c.active && (c.kind ?? "gasto") === "gasto");
    const result = await extractDocument({
      bytes: new Uint8Array(await blob.arrayBuffer()),
      mime: doc.file_mime ?? "application/pdf",
      context: { today: ctx.today, entities: entities.filter((e) => e.active).map((e) => ({ name: e.legal_name || e.name, cuit: e.cuit })), categories: active.map((c) => c.name) },
    });
    const cost = Math.round((num(doc.ai_cost_usd) + result.costUsd) * 1_000_000) / 1_000_000;
    if (!result.ok) return void (await settle({ extraction_error: result.error, ai_cost_usd: cost }));

    const patch = extractionPatch(result.data, doc.qr_data, { entities, categories: active, suppliers });
    const meta = { extraction: result.data, extraction_error: null, extracted_at: new Date().toISOString(), ai_cost_usd: cost };

    // ¿El mismo comprobante ya estaba cargado? No se duplica: éste se descarta apuntando al original.
    const twin = await findByCbteKey(ctx, patch as { direction: string; issuer_cuit: unknown; cbte_tipo: unknown; point_of_sale: unknown; number: unknown }, doc.id);
    if (twin) {
      if (!twin.file_path) {
        await ctx.admin
          .from("admin_documents")
          .update({ file_path: doc.file_path, file_name: doc.file_name, file_mime: doc.file_mime, file_size: doc.file_size, file_sha256: null })
          .eq("id", twin.id)
          .eq("organization_id", ctx.orgId);
      }
      await ctx.admin
        .from("admin_documents")
        .update({ status: "descartado", duplicate_of: twin.id, notes: "Era el mismo comprobante que ya estaba cargado.", ...meta, description: (patch.description as string | null) ?? null })
        .eq("id", doc.id)
        .eq("organization_id", ctx.orgId);
      return;
    }
    const { error: upErr } = await ctx.admin.from("admin_documents").update({ status: "revisar", ...patch, ...meta }).eq("id", doc.id).eq("organization_id", ctx.orgId).eq("status", "procesando");
    if (upErr) {
      logAdminError("processDocument.update", upErr);
      await settle({ ...meta, extraction_error: "Se leyó, pero algún dato no se pudo guardar. Revisalo a mano." });
    }
  } catch (e) {
    logAdminError("processDocument", e);
    await settle({ extraction_error: "No se pudo leer en este momento. Probá de nuevo o cargá los datos a mano." }).catch(() => undefined);
  }
}

/** Un comprobante que quedó «leyendo» porque la función murió no queda colgado: pasa a revisión. */
export async function releaseStuckDocuments(ctx: AdminCtx): Promise<void> {
  const cutoff = new Date(Date.now() - 3 * 60_000).toISOString();
  await ctx.admin
    .from("admin_documents")
    .update({ status: "revisar", extraction_error: "No se terminó de leer. Tocá «Leer de nuevo» o cargá los datos a mano." })
    .eq("organization_id", ctx.orgId)
    .eq("status", "procesando")
    .lt("updated_at", cutoff);
}

// ── Lectura para las pantallas ───────────────────────────────────────────────

export async function getDocumentRow(ctx: AdminCtx, docId: string): Promise<AdminDocument | null> {
  if (!isUuid(docId)) return null;
  const { data } = await ctx.admin.from("admin_documents").select(DOC_COLUMNS).eq("id", docId).eq("organization_id", ctx.orgId).maybeSingle();
  return (data as unknown as AdminDocument | null) ?? null;
}

export async function signedDocUrl(ctx: AdminCtx, doc: Pick<AdminDocument, "file_path" | "file_name">, download = false): Promise<string | null> {
  if (!doc.file_path) return null;
  const { data } = await ctx.admin.storage.from(ADMIN_BUCKET).createSignedUrl(doc.file_path, SIGNED_URL_TTL, download ? { download: doc.file_name || true } : undefined);
  return data?.signedUrl ?? null;
}

export type MovementCandidate = {
  id: string;
  occurred_at: string;
  amount: number;
  currency: string;
  description: string | null;
  account_name: string;
  exact: boolean;
  day_diff: number;
};

/** Gastos de Caja que podrían ser este comprobante (ya cargados a mano, sin comprobante). */
export async function findMovementCandidates(ctx: AdminCtx, doc: AdminDocument): Promise<MovementCandidate[]> {
  const total = num(doc.total_amount);
  if (!(total > 0)) return [];
  const anchor = doc.issue_date ?? ctx.today;
  const from = new Date(Date.parse(noonIso(anchor, ctx.tz)) - 10 * 86_400_000).toISOString();
  const to = new Date(Date.parse(noonIso(anchor, ctx.tz)) + 60 * 86_400_000).toISOString();
  const { data } = await ctx.admin
    .from("cash_movements")
    .select("id, occurred_at, amount, currency, description, direction, account:cash_accounts(name)")
    .eq("organization_id", ctx.orgId)
    .eq("direction", "out")
    .eq("currency", doc.currency)
    .gte("amount", total * 0.98)
    .lte("amount", total * 1.02)
    .gte("occurred_at", from)
    .lte("occurred_at", to)
    .order("occurred_at", { ascending: false })
    .limit(40);
  const rows = (data ?? []) as unknown as Array<{ id: string; occurred_at: string; amount: number | string; currency: string; description: string | null; account: { name: string } | null }>;
  if (rows.length === 0) return [];

  const { data: taken } = await ctx.admin
    .from("admin_documents")
    .select("movement_id")
    .eq("organization_id", ctx.orgId)
    .neq("status", "descartado")
    .neq("id", doc.id)
    .in("movement_id", rows.map((r) => r.id));
  const used = new Set(((taken ?? []) as Array<{ movement_id: string | null }>).map((t) => t.movement_id));
  const free = rows.filter((r) => !used.has(r.id));
  const ranked = findCandidates(
    { id: doc.id, direction: "out", amount: total, gross: null, occurredAt: noonIso(anchor, ctx.tz), description: doc.description, counterparty: doc.issuer_name },
    free.map((r) => ({ id: r.id, direction: "out" as const, amount: num(r.amount), occurredAt: r.occurred_at, description: r.description })),
    { suggestWindowDays: 60, approxTolerance: 0.02 },
  );
  const byId = new Map(free.map((r) => [r.id, r]));
  return ranked.slice(0, 5).map((c) => {
    const r = byId.get(c.movementId)!;
    return { id: r.id, occurred_at: r.occurred_at, amount: num(r.amount), currency: r.currency, description: r.description, account_name: r.account?.name ?? "—", exact: c.exact, day_diff: Math.round(c.dayDiff) };
  });
}

// ── Guardar y confirmar ──────────────────────────────────────────────────────

export type DocFields = {
  doc_kind: DocKind;
  letter: DocLetter | null;
  point_of_sale: number | null;
  number: number | null;
  issue_date: string | null;
  due_date: string | null;
  issuer_name: string | null;
  issuer_cuit: string | null;
  currency: string;
  total_amount: number | null;
  net_amount: number | null;
  vat_amount: number | null;
  other_taxes_amount: number | null;
  cae: string | null;
  description: string | null;
  notes: string | null;
  category_id: string | null;
  entity_id: string | null;
  unit_id: string | null;
  billable_to: "apartcba" | "owner";
};

async function fieldsPatch(ctx: AdminCtx, doc: AdminDocument, f: DocFields): Promise<{ ok: true; patch: Record<string, unknown>; category: AdminCategory | null; supplier: AdminSupplier | null } | ActionError> {
  let category: AdminCategory | null = null;
  if (f.category_id) {
    const { data } = await ctx.admin.from("admin_categories").select("*").eq("id", f.category_id).eq("organization_id", ctx.orgId).maybeSingle();
    if (!data) return { ok: false, error: "Esa etiqueta ya no existe.", field: "category_id" };
    category = data as AdminCategory;
  }
  if (f.entity_id) {
    const { data } = await ctx.admin.from("admin_entities").select("id").eq("id", f.entity_id).eq("organization_id", ctx.orgId).maybeSingle();
    if (!data) return { ok: false, error: "Ese titular ya no existe.", field: "entity_id" };
  }
  if (f.unit_id) {
    const { data } = await ctx.admin.from("units").select("id").eq("id", f.unit_id).eq("organization_id", ctx.orgId).maybeSingle();
    if (!data) return { ok: false, error: "No encontramos ese depto.", field: "unit_id" };
  }
  let supplier: AdminSupplier | null = null;
  if (doc.direction === "recibido") {
    const r = await resolveSupplier(ctx, { name: f.issuer_name, cuit: f.issuer_cuit, categoryId: category?.id ?? null });
    if (!r.ok) return r;
    supplier = r.supplier;
  }
  const cae = (f.cae ?? "").replace(/\D/g, "");
  // El tipo de ARCA que vino del QR o de la importación se conserva si la persona no cambió la clase ni la letra.
  const keepCode = doc.cbte_tipo !== null && cbteInfo(doc.cbte_tipo)?.kind === f.doc_kind && (cbteInfo(doc.cbte_tipo)?.letter ?? null) === f.letter;
  const patch: Record<string, unknown> = {
    doc_kind: f.doc_kind,
    letter: f.letter,
    cbte_tipo: keepCode ? doc.cbte_tipo : cbteCodeFor(f.doc_kind, f.letter),
    point_of_sale: f.point_of_sale,
    number: f.number,
    issue_date: f.issue_date,
    due_date: f.due_date,
    issuer_name: f.issuer_name,
    issuer_cuit: cleanCuit(f.issuer_cuit),
    currency: f.currency,
    total_amount: f.total_amount,
    net_amount: f.net_amount,
    vat_amount: f.vat_amount,
    other_taxes_amount: f.other_taxes_amount,
    cae: cae.length === 14 ? cae : null,
    auth_mode: cae.length === 14 ? (doc.auth_mode ?? "CAE") : null,
    description: f.description,
    notes: f.notes,
    category_id: category?.id ?? null,
    entity_id: f.entity_id,
    unit_id: f.unit_id,
    billable_to: f.billable_to,
    supplier_id: supplier?.id ?? null,
  };
  // Si cambió algo de lo que ARCA verificó, la verificación ya no vale.
  const verifiedKeys = ["issuer_cuit", "cbte_tipo", "point_of_sale", "number", "issue_date", "total_amount", "cae"] as const;
  const before = doc as unknown as Record<string, unknown>;
  const changed = verifiedKeys.some((k) => String(before[k] ?? "") !== String(patch[k] ?? "") && !(k === "total_amount" && Math.abs(num(before[k]) - num(patch[k])) < 0.005));
  if (changed || doc.arca_status === "no_aplica" || doc.arca_status === "sin_verificar") {
    patch.arca_status = patch.cae ? "sin_verificar" : "no_aplica";
    if (changed) {
      patch.arca_checked_at = null;
      patch.arca_message = null;
    }
  }
  return { ok: true, patch, category, supplier };
}

/** Guarda lo que la persona corrigió, sin confirmar. Si ya tiene un gasto vinculado, le pasa el rubro y el proveedor. */
export async function saveDocumentFields(ctx: AdminCtx, docId: string, fields: DocFields): Promise<ActionResult<{ document: AdminDocument }>> {
  const doc = await getDocumentRow(ctx, docId);
  if (!doc) return { ok: false, error: "No encontramos ese comprobante." };
  if (doc.status === "descartado") return { ok: false, error: "Ese comprobante está descartado. Recuperalo para editarlo." };
  const built = await fieldsPatch(ctx, doc, fields);
  if (!built.ok) return built;
  const { data, error } = await ctx.admin
    .from("admin_documents")
    .update({ ...built.patch, ...(doc.status === "procesando" ? { status: "revisar" } : {}) })
    .eq("id", doc.id)
    .eq("organization_id", ctx.orgId)
    .select(DOC_COLUMNS)
    .single();
  if (error) return dbFailure("saveDocumentFields", error, "No se pudieron guardar los cambios.");
  if (doc.movement_id) {
    // El gasto unido sigue al comprobante. Dejar el comprobante sin rubro no se lo borra al gasto (eso se hace en Gastos).
    const follow: Record<string, string> = {};
    if (built.category) follow.admin_category_id = built.category.id;
    if (built.supplier) follow.supplier_id = built.supplier.id;
    if (Object.keys(follow).length) await ctx.admin.from("cash_movements").update(follow).eq("id", doc.movement_id).eq("organization_id", ctx.orgId);
  }
  return { ok: true, document: data as unknown as AdminDocument };
}

export type DocPayment =
  | { mode: "pagado"; account_id: string; paid_on: string; amount?: number | null }
  | { mode: "vincular"; movement_id: string }
  | { mode: "pendiente" };

export type ConfirmResult = ActionResult<{ document: AdminDocument; movement: CashMovement | null; accountId: string | null }>;

/**
 * Confirma el comprobante. Según cómo se pagó: crea el gasto en Caja, lo
 * vincula a un gasto que ya estaba cargado, o lo deja «por pagar».
 * Si el segundo paso falla, el gasto recién creado se borra: nunca queda un
 * egreso suelto que nadie pidió.
 */
export async function confirmDocument(ctx: AdminCtx, docId: string, fields: DocFields, payment: DocPayment): Promise<ConfirmResult> {
  const doc = await getDocumentRow(ctx, docId);
  if (!doc) return { ok: false, error: "No encontramos ese comprobante." };
  if (doc.status === "descartado") return { ok: false, error: "Ese comprobante está descartado." };
  if (doc.movement_id) return { ok: false, error: "Este comprobante ya tiene un gasto en Caja. Editá el gasto o quitale el vínculo." };
  if (!(num(fields.total_amount) > 0)) return { ok: false, error: "Falta el importe total.", field: "total_amount" };
  if (!fields.issue_date) return { ok: false, error: "Falta la fecha del comprobante.", field: "issue_date" };

  const built = await fieldsPatch(ctx, doc, fields);
  if (!built.ok) return built;
  const merged = { ...doc, ...(built.patch as Partial<AdminDocument>) };
  const noMovement = merged.direction === "emitido" || isCreditNote(merged);
  const pay: DocPayment = noMovement ? { mode: "pendiente" } : payment;

  let movement: CashMovement | null = null;
  let created = false;
  if (pay.mode === "pagado") {
    const amount = pay.amount && pay.amount > 0 ? pay.amount : num(fields.total_amount);
    const r = await insertExpenseMovement(ctx, {
      accountId: pay.account_id,
      amount,
      paidOn: pay.paid_on,
      category: built.category,
      supplierId: built.supplier?.id ?? null,
      description: fields.description || [built.supplier?.name ?? fields.issuer_name, built.category?.name].filter(Boolean).join(" · ") || null,
      unitId: fields.unit_id,
      billableTo: fields.billable_to,
    });
    if (!r.ok) return r;
    if (!pay.amount && r.account.currency !== fields.currency) {
      await ctx.admin.from("cash_movements").delete().eq("id", r.movement.id).eq("organization_id", ctx.orgId);
      return { ok: false, error: `El comprobante está en ${fields.currency} y la cuenta en ${r.account.currency}. Elegí una cuenta en ${fields.currency} o escribí cuánto salió de esa cuenta.`, field: "account_id" };
    }
    movement = r.movement;
    created = true;
  } else if (pay.mode === "vincular") {
    if (!isUuid(pay.movement_id)) return { ok: false, error: "Elegí el gasto de Caja." };
    const { data: mv } = await ctx.admin.from("cash_movements").select("*").eq("id", pay.movement_id).eq("organization_id", ctx.orgId).maybeSingle();
    if (!mv || (mv as CashMovement).direction !== "out") return { ok: false, error: "No encontramos ese gasto en Caja." };
    const { data: other } = await ctx.admin.from("admin_documents").select("id").eq("organization_id", ctx.orgId).eq("movement_id", pay.movement_id).neq("status", "descartado").limit(1);
    if (other?.length) return { ok: false, error: "Ese gasto ya tiene otro comprobante." };
    movement = mv as CashMovement;
    // El gasto hereda el rubro y el proveedor del comprobante, pero un comprobante sin rubro no le borra el que ya
    // tenía: al revés, lo toma del gasto, para que las dos pantallas digan lo mismo.
    const inherit: Record<string, string> = {};
    if (built.category) inherit.admin_category_id = built.category.id;
    else if (movement.admin_category_id) built.patch.category_id = movement.admin_category_id;
    if (built.supplier) inherit.supplier_id = built.supplier.id;
    else if (movement.supplier_id) built.patch.supplier_id = movement.supplier_id;
    if (Object.keys(inherit).length) await ctx.admin.from("cash_movements").update(inherit).eq("id", movement.id).eq("organization_id", ctx.orgId);
  }

  const { data, error } = await ctx.admin
    .from("admin_documents")
    .update({ ...built.patch, status: "confirmado", movement_id: movement?.id ?? null, confirmed_by: ctx.userId, confirmed_at: new Date().toISOString() })
    .eq("id", doc.id)
    .eq("organization_id", ctx.orgId)
    .select(DOC_COLUMNS)
    .single();
  if (error || !data) {
    if (created && movement) await ctx.admin.from("cash_movements").delete().eq("id", movement.id).eq("organization_id", ctx.orgId);
    return dbFailure("confirmDocument", error, "No se pudo confirmar el comprobante. No se cargó nada en Caja.");
  }
  // La etiqueta del gasto: la del comprobante (confirmada por una persona) o, si no tiene, la pone Tex.
  if (movement) {
    if (built.category) {
      await ctx.admin
        .from("admin_movement_labels")
        .upsert({ movement_id: movement.id, organization_id: ctx.orgId, status: "etiquetado", source: "comprobante", confidence: "alta", reason: "La dice el comprobante.", question: null, options: [], decided_by: ctx.userId }, { onConflict: "movement_id" });
    } else if (!movement.admin_category_id) {
      labelSoon(ctx.orgId, [movement.id], { userId: ctx.userId, name: ctx.actorName });
    }
  }
  return { ok: true, document: data as unknown as AdminDocument, movement, accountId: movement?.account_id ?? null };
}

/** Paga un comprobante que estaba «por pagar». */
export async function payDocument(ctx: AdminCtx, docId: string, payment: Extract<DocPayment, { mode: "pagado" } | { mode: "vincular" }>): Promise<ConfirmResult> {
  const doc = await getDocumentRow(ctx, docId);
  if (!doc) return { ok: false, error: "No encontramos ese comprobante." };
  if (doc.status !== "confirmado") return { ok: false, error: "Primero hay que confirmar el comprobante." };
  if (doc.movement_id) return { ok: false, error: "Este comprobante ya figura pagado." };
  // Reusa la confirmación con los datos tal como están guardados.
  const reopened = await ctx.admin.from("admin_documents").update({ status: "revisar" }).eq("id", doc.id).eq("organization_id", ctx.orgId);
  if (reopened.error) return dbFailure("payDocument", reopened.error, "No se pudo registrar el pago.");
  const result = await confirmDocument(ctx, doc.id, docToFields(doc), payment);
  if (!result.ok) await ctx.admin.from("admin_documents").update({ status: "confirmado" }).eq("id", doc.id).eq("organization_id", ctx.orgId);
  return result;
}

export function docToFields(doc: AdminDocument): DocFields {
  return {
    doc_kind: doc.doc_kind ?? "otro",
    letter: doc.letter,
    point_of_sale: doc.point_of_sale,
    number: doc.number,
    issue_date: doc.issue_date,
    due_date: doc.due_date,
    issuer_name: doc.issuer_name,
    issuer_cuit: doc.issuer_cuit,
    currency: doc.currency,
    total_amount: doc.total_amount === null ? null : num(doc.total_amount),
    net_amount: doc.net_amount === null ? null : num(doc.net_amount),
    vat_amount: doc.vat_amount === null ? null : num(doc.vat_amount),
    other_taxes_amount: doc.other_taxes_amount === null ? null : num(doc.other_taxes_amount),
    cae: doc.cae,
    description: doc.description,
    notes: doc.notes,
    category_id: doc.category_id,
    entity_id: doc.entity_id,
    unit_id: doc.unit_id,
    billable_to: doc.billable_to,
  };
}

/** Todo lo que la pantalla de revisión necesita de un comprobante. */
export type DocumentDetail = {
  document: AdminDocument;
  fileUrl: string | null;
  candidates: MovementCandidate[];
  movement: { id: string; occurred_at: string; amount: number; currency: string; account_id: string; account_name: string; description: string | null } | null;
  original: { id: string; title: string } | null;
};

/**
 * El comprobante con su archivo (enlace firmado), los gastos de Caja que
 * podrían ser el mismo pago, el movimiento al que ya está unido y, si es un
 * duplicado, cuál es el original. `null` si no existe en esta organización.
 */
export async function loadDocumentDetail(ctx: AdminCtx, docId: string): Promise<DocumentDetail | null> {
  const doc = await getDocumentRow(ctx, docId);
  if (!doc) return null;
  const [fileUrl, candidates, movementRes, originalRes] = await Promise.all([
    signedDocUrl(ctx, doc),
    // También para uno confirmado que quedó «por pagar»: el pago puede haberse cargado después, a mano, en Caja.
    (doc.status === "revisar" || doc.status === "confirmado") && doc.direction === "recibido" && !doc.movement_id ? findMovementCandidates(ctx, doc) : Promise.resolve([]),
    doc.movement_id
      ? ctx.admin.from("cash_movements").select("id, occurred_at, amount, currency, account_id, description, account:cash_accounts(name)").eq("id", doc.movement_id).eq("organization_id", ctx.orgId).maybeSingle()
      : Promise.resolve({ data: null }),
    doc.duplicate_of ? ctx.admin.from("admin_documents").select("id, issuer_name").eq("id", doc.duplicate_of).eq("organization_id", ctx.orgId).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const m = movementRes.data as unknown as { id: string; occurred_at: string; amount: number | string; currency: string; account_id: string; description: string | null; account: { name: string } | null } | null;
  const o = originalRes.data as { id: string; issuer_name: string | null } | null;
  return {
    document: doc,
    fileUrl,
    candidates,
    movement: m ? { id: m.id, occurred_at: m.occurred_at, amount: Number(m.amount), currency: m.currency, account_id: m.account_id, account_name: m.account?.name ?? "—", description: m.description } : null,
    original: o ? { id: o.id, title: o.issuer_name ?? "Comprobante" } : null,
  };
}
