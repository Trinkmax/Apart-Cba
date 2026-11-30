"use server";

/**
 * Comprobantes: subir, leer (Tex), revisar, confirmar como gasto, pagar,
 * descartar y verificar en ARCA. Errores DEVUELTOS, nunca lanzados.
 */
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { headers } from "next/headers";
import { getAppUrl } from "@/lib/app-url";
import { ADMIN_BASE } from "@/lib/admin/nav";
import type { AdminDocument, DocSource } from "@/lib/admin/types";
import { adminContext, dbFailure, isUuid, type ActionResult } from "@/lib/admin/server/access";
import { verifyDocumentWithArca } from "@/lib/admin/server/arca";
import { createCaptureToken, CAPTURE_TTL_MINUTES } from "@/lib/admin/server/capture";
import {
  confirmDocument,
  findMovementCandidates,
  getDocumentRow,
  payDocument,
  prepareDocUpload,
  processDocument,
  registerDocUpload,
  releaseStuckDocuments,
  saveDocumentFields,
  signedDocUrl,
  type DocFields,
  type DocPayment,
  type MovementCandidate,
} from "@/lib/admin/server/documents";
import { extractionAvailable } from "@/lib/admin/server/extract";
import { expensePaths } from "@/lib/admin/server/ledger";
import { loadDocumentsByIds, type DocListItem } from "@/lib/admin/server/queries";

const revalidateModule = () => revalidatePath(ADMIN_BASE, "layout");

// ── Subir ────────────────────────────────────────────────────────────────────

/** Paso 1 de la subida: la URL firmada para mandar el archivo directo al bucket privado. */
export async function prepareAdminDocUpload(input: { size: number; mime: string }): Promise<ActionResult<{ path: string; token: string }>> {
  const r = await adminContext("create");
  if (!r.ok) return r;
  return prepareDocUpload(r.ctx, input);
}

const SOURCES: readonly DocSource[] = ["archivo", "camara", "tex"];

/**
 * Paso 2: registra el archivo ya subido y deja a Tex leyéndolo (después de
 * responder, con `after()`: la pantalla no espera). Si ese archivo o ese
 * comprobante ya estaban, devuelve el que había.
 */
export async function finishAdminDocUpload(input: {
  path: string;
  fileName?: string | null;
  source?: DocSource;
  qrText?: string | null;
}): Promise<ActionResult<{ document: DocListItem; duplicate: boolean; attached: boolean }>> {
  const r = await adminContext("create");
  if (!r.ok) return r;
  const { ctx } = r;
  const source = SOURCES.includes(input?.source as DocSource) ? (input.source as DocSource) : "archivo";
  const reg = await registerDocUpload(ctx, { path: input?.path, fileName: input?.fileName ?? null, source, qrText: typeof input?.qrText === "string" ? input.qrText.slice(0, 4000) : null });
  if (!reg.ok) return reg;
  if (!reg.duplicate && !reg.attached && reg.document.status === "procesando") {
    const docId = reg.document.id;
    after(() => processDocument(ctx, docId));
  }
  revalidateModule();
  const [item] = await loadDocumentsByIds(ctx, [reg.document.id]);
  return { ok: true, document: item, duplicate: reg.duplicate, attached: Boolean(reg.attached) };
}

/** Cómo van los comprobantes que la pantalla está mirando (mientras Tex los lee). */
export async function pollAdminDocuments(ids: string[]): Promise<ActionResult<{ documents: DocListItem[] }>> {
  const r = await adminContext("view");
  if (!r.ok) return r;
  const clean = (Array.isArray(ids) ? ids : []).filter(isUuid).slice(0, 60);
  await releaseStuckDocuments(r.ctx);
  return { ok: true, documents: await loadDocumentsByIds(r.ctx, clean) };
}

/** Lo que llegó a la bandeja desde un momento dado (para ver aparecer las fotos del celular). */
export async function listRecentUploads(sinceIso: string): Promise<ActionResult<{ documents: DocListItem[] }>> {
  const r = await adminContext("view");
  if (!r.ok) return r;
  const { ctx } = r;
  const since = Number.isNaN(Date.parse(sinceIso)) ? new Date(Date.now() - 30 * 60_000).toISOString() : new Date(sinceIso).toISOString();
  const { data } = await ctx.admin
    .from("admin_documents")
    .select("id")
    .eq("organization_id", ctx.orgId)
    .gte("created_at", since)
    .in("source", ["camara", "archivo", "qr", "tex"])
    .order("created_at", { ascending: false })
    .limit(60);
  return { ok: true, documents: await loadDocumentsByIds(ctx, ((data ?? []) as Array<{ id: string }>).map((d) => d.id)) };
}

/** Vuelve a leer un comprobante (la primera lectura falló o quedó colgada). */
export async function retryExtraction(docId: string): Promise<ActionResult> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  const { ctx } = r;
  const doc = await getDocumentRow(ctx, docId);
  if (!doc) return { ok: false, error: "No encontramos ese comprobante." };
  if (!doc.file_path) return { ok: false, error: "Este comprobante no tiene un archivo para leer." };
  if (doc.status !== "revisar" && doc.status !== "procesando") return { ok: false, error: "Ese comprobante ya está confirmado." };
  if (!extractionAvailable()) return { ok: false, error: "La lectura automática no está configurada." };
  const { error } = await ctx.admin.from("admin_documents").update({ status: "procesando", extraction_error: null }).eq("id", doc.id).eq("organization_id", ctx.orgId);
  if (error) return dbFailure("retryExtraction", error, "No se pudo reintentar.");
  after(() => processDocument(ctx, doc.id));
  revalidateModule();
  return { ok: true };
}

// ── Ver uno ──────────────────────────────────────────────────────────────────

export type DocDetail = {
  document: AdminDocument;
  fileUrl: string | null;
  candidates: MovementCandidate[];
  movement: { id: string; occurred_at: string; amount: number; currency: string; account_id: string; account_name: string; description: string | null } | null;
  original: { id: string; title: string } | null;
};

export async function getAdminDocument(docId: string): Promise<ActionResult<DocDetail>> {
  const r = await adminContext("view");
  if (!r.ok) return r;
  const { ctx } = r;
  const doc = await getDocumentRow(ctx, docId);
  if (!doc) return { ok: false, error: "No encontramos ese comprobante." };
  const [fileUrl, candidates, movementRes, originalRes] = await Promise.all([
    signedDocUrl(ctx, doc),
    doc.status === "revisar" && doc.direction === "recibido" && !doc.movement_id ? findMovementCandidates(ctx, doc) : Promise.resolve([]),
    doc.movement_id
      ? ctx.admin.from("cash_movements").select("id, occurred_at, amount, currency, account_id, description, account:cash_accounts(name)").eq("id", doc.movement_id).eq("organization_id", ctx.orgId).maybeSingle()
      : Promise.resolve({ data: null }),
    doc.duplicate_of ? ctx.admin.from("admin_documents").select("id, issuer_name").eq("id", doc.duplicate_of).eq("organization_id", ctx.orgId).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const m = movementRes.data as unknown as { id: string; occurred_at: string; amount: number | string; currency: string; account_id: string; description: string | null; account: { name: string } | null } | null;
  const o = originalRes.data as { id: string; issuer_name: string | null } | null;
  return {
    ok: true,
    document: doc,
    fileUrl,
    candidates,
    movement: m ? { id: m.id, occurred_at: m.occurred_at, amount: Number(m.amount), currency: m.currency, account_id: m.account_id, account_name: m.account?.name ?? "—", description: m.description } : null,
    original: o ? { id: o.id, title: o.issuer_name ?? "Comprobante" } : null,
  };
}

// ── Guardar y confirmar ──────────────────────────────────────────────────────

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida.");
const money = z.coerce.number().min(0).max(1e11).nullable();

const fieldsSchema = z.object({
  doc_kind: z.enum(["factura", "nota_credito", "nota_debito", "recibo", "ticket", "boleta_servicio", "otro"]),
  letter: z.enum(["A", "B", "C", "E", "M"]).nullable(),
  point_of_sale: z.coerce.number().int().min(0).max(99_999).nullable(),
  number: z.coerce.number().int().min(0).max(99_999_999).nullable(),
  issue_date: ymd.nullable(),
  due_date: ymd.nullable(),
  issuer_name: z.string().trim().max(160).nullable(),
  issuer_cuit: z.string().trim().max(20).nullable(),
  currency: z.enum(["ARS", "USD", "EUR"]),
  total_amount: money,
  net_amount: money,
  vat_amount: money,
  other_taxes_amount: money,
  cae: z.string().trim().max(20).nullable(),
  description: z.string().trim().max(300).nullable(),
  notes: z.string().trim().max(1000).nullable(),
  category_id: z.string().uuid().nullable(),
  entity_id: z.string().uuid().nullable(),
  unit_id: z.string().uuid().nullable(),
  billable_to: z.enum(["apartcba", "owner"]),
});

export type DocFieldsInput = z.input<typeof fieldsSchema>;

const paymentSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("pagado"), account_id: z.string().uuid("Elegí de qué cuenta salió."), paid_on: ymd, amount: z.coerce.number().positive().max(1e11).nullish() }),
  z.object({ mode: z.literal("vincular"), movement_id: z.string().uuid() }),
  z.object({ mode: z.literal("pendiente") }),
]);

export type DocPaymentInput = z.input<typeof paymentSchema>;

function parseFields(input: unknown): { ok: true; fields: DocFields } | { ok: false; error: string; field?: string } {
  const p = fieldsSchema.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Revisá los datos.", field: String(p.error.issues[0]?.path[0] ?? "") };
  return { ok: true, fields: p.data as DocFields };
}

export async function saveAdminDocument(docId: string, input: DocFieldsInput): Promise<ActionResult<{ document: AdminDocument }>> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  const f = parseFields(input);
  if (!f.ok) return f;
  const result = await saveDocumentFields(r.ctx, docId, f.fields);
  if (result.ok) revalidateModule();
  return result;
}

/** Confirma el comprobante: lo carga como gasto en Caja, lo vincula a uno que ya estaba, o lo deja por pagar. */
export async function confirmAdminDocument(docId: string, input: DocFieldsInput, payment: DocPaymentInput): Promise<ActionResult<{ document: AdminDocument; movementId: string | null }>> {
  const r = await adminContext("create");
  if (!r.ok) return r;
  const { ctx } = r;
  const f = parseFields(input);
  if (!f.ok) return f;
  const p = paymentSchema.safeParse(payment);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Decí cómo se pagó.", field: String(p.error.issues[0]?.path[0] ?? "") };
  if (p.data.mode === "pagado" && p.data.paid_on > ctx.today) return { ok: false, error: "La fecha de pago no puede ser futura.", field: "paid_on" };
  const result = await confirmDocument(ctx, docId, f.fields, p.data as DocPayment);
  if (!result.ok) return result;
  if (result.accountId) for (const path of expensePaths(result.accountId, f.fields.billable_to)) revalidatePath(path);
  revalidateModule();
  return { ok: true, document: result.document, movementId: result.movement?.id ?? null };
}

/** Registra el pago de un comprobante que estaba «por pagar». */
export async function payAdminDocument(docId: string, payment: DocPaymentInput): Promise<ActionResult<{ document: AdminDocument }>> {
  const r = await adminContext("create");
  if (!r.ok) return r;
  const { ctx } = r;
  const p = paymentSchema.safeParse(payment);
  if (!p.success || p.data.mode === "pendiente") return { ok: false, error: "Decí de qué cuenta salió y cuándo." };
  if (p.data.mode === "pagado" && p.data.paid_on > ctx.today) return { ok: false, error: "La fecha de pago no puede ser futura.", field: "paid_on" };
  const result = await payDocument(ctx, docId, p.data as Extract<DocPayment, { mode: "pagado" } | { mode: "vincular" }>);
  if (!result.ok) return result;
  if (result.accountId) for (const path of expensePaths(result.accountId, result.document.billable_to)) revalidatePath(path);
  revalidateModule();
  return { ok: true, document: result.document };
}

/** Descarta o recupera un comprobante. Descartar NO borra el gasto de Caja si lo tenía: sólo los separa. */
export async function setAdminDocumentDiscarded(docId: string, discarded: boolean): Promise<ActionResult<{ keptMovement: boolean }>> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  const { ctx } = r;
  const doc = await getDocumentRow(ctx, docId);
  if (!doc) return { ok: false, error: "No encontramos ese comprobante." };
  if (discarded) {
    const { error } = await ctx.admin.from("admin_documents").update({ status: "descartado", movement_id: null }).eq("id", doc.id).eq("organization_id", ctx.orgId);
    if (error) return dbFailure("discardDocument", error, "No se pudo descartar.");
    revalidateModule();
    return { ok: true, keptMovement: Boolean(doc.movement_id) };
  }
  if (doc.status !== "descartado") return { ok: true, keptMovement: false };
  const { error } = await ctx.admin.from("admin_documents").update({ status: "revisar", duplicate_of: null }).eq("id", doc.id).eq("organization_id", ctx.orgId);
  if (error) return dbFailure("restoreDocument", error, "No se puede recuperar: ya hay otro comprobante igual cargado.");
  revalidateModule();
  return { ok: true, keptMovement: false };
}

/** Separa el comprobante de su gasto de Caja (el gasto queda; el comprobante vuelve a revisión). */
export async function unlinkAdminDocument(docId: string): Promise<ActionResult> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  const { ctx } = r;
  const doc = await getDocumentRow(ctx, docId);
  if (!doc) return { ok: false, error: "No encontramos ese comprobante." };
  const { error } = await ctx.admin.from("admin_documents").update({ movement_id: null, status: "revisar", confirmed_at: null, confirmed_by: null }).eq("id", doc.id).eq("organization_id", ctx.orgId);
  if (error) return dbFailure("unlinkDocument", error, "No se pudo separar.");
  revalidateModule();
  return { ok: true };
}

/** Le pregunta a ARCA si el comprobante existe con esos datos. */
export async function verifyAdminDocument(docId: string): Promise<ActionResult<{ document: AdminDocument; status: AdminDocument["arca_status"]; message: string }>> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  const result = await verifyDocumentWithArca(r.ctx, docId);
  if (result.ok) revalidateModule();
  return result;
}

/** Carga un comprobante a mano, sin archivo (un recibo en papel que no se va a escanear). */
export async function createManualDocument(): Promise<ActionResult<{ documentId: string }>> {
  const r = await adminContext("create");
  if (!r.ok) return r;
  const { ctx } = r;
  const { data, error } = await ctx.admin
    .from("admin_documents")
    .insert({ organization_id: ctx.orgId, direction: "recibido", status: "revisar", source: "manual", doc_kind: "ticket", issue_date: ctx.today, arca_status: "no_aplica", created_by: ctx.userId })
    .select("id")
    .single();
  if (error || !data) return dbFailure("createManualDocument", error, "No se pudo crear el comprobante.");
  revalidateModule();
  return { ok: true, documentId: data.id as string };
}

// ── El QR para cargar desde el celular ───────────────────────────────────────

/** Un link de 30 minutos para sacar fotos con el celular sin iniciar sesión ahí. */
export async function createCaptureLink(): Promise<ActionResult<{ url: string; expiresAt: string; minutes: number }>> {
  const r = await adminContext("create");
  if (!r.ok) return r;
  const { ctx } = r;
  const { token, expiresAt } = createCaptureToken(ctx.orgId, ctx.userId);
  // El celular tiene que caer en ESTE mismo sitio (el dominio desde el que se está mirando).
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const proto = h.get("x-forwarded-proto") ?? (host && /^(localhost|127\.|192\.168\.|10\.)/.test(host) ? "http" : "https");
  const origin = host ? `${proto}://${host}` : getAppUrl();
  return { ok: true, url: `${origin}/capturar/${token}`, expiresAt, minutes: CAPTURE_TTL_MINUTES };
}
