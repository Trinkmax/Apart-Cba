"use server";

/**
 * Las dos conexiones del módulo: Mercado Pago (OAuth, sólo lectura) y ARCA
 * (certificado propio). Conectar, desconectar y tocar certificados pide rol
 * administrador. Errores DEVUELTOS, nunca lanzados.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ADMIN_BASE } from "@/lib/admin/nav";
import { parseArcaComprobantes } from "@/lib/admin/arca-csv";
import type { AdminArcaCredential, AdminArcaPointOfSale, ArcaService, ArcaServiceState, MpSyncSummary } from "@/lib/admin/types";
import { adminContext, dbFailure, isUuid, type ActionResult } from "@/lib/admin/server/access";
import { createArcaCredential, importArcaComprobantes, saveArcaCertificate, syncArcaInvoices, testArcaCredential, type ArcaImportSummary, type ArcaSyncSummary } from "@/lib/admin/server/arca";
import { readRowsFromFile } from "@/lib/admin/server/files";
import { disconnectMp, mpConfigured, mpRedirectUri, startMpAuthorization, syncMpConnection } from "@/lib/admin/server/mp";

const revalidateModule = () => revalidatePath(ADMIN_BASE, "layout");

// ── Mercado Pago ─────────────────────────────────────────────────────────────

/** ¿Está cargada la aplicación de Mercado Pago? Y la URL que hay que registrar en ella. */
export async function getMpSetup(): Promise<ActionResult<{ configured: boolean; redirectUri: string }>> {
  const r = await adminContext("view");
  if (!r.ok) return r;
  return { ok: true, configured: mpConfigured(), redirectUri: mpRedirectUri() };
}

/** Devuelve la URL de Mercado Pago a la que hay que mandar a la persona para que autorice. */
export async function connectMercadoPago(accountId: string | null): Promise<ActionResult<{ url: string }>> {
  const r = await adminContext("create", { owner: true });
  if (!r.ok) return r;
  return startMpAuthorization(r.ctx, accountId && isUuid(accountId) ? accountId : null);
}

export async function syncMercadoPago(connectionId: string): Promise<ActionResult<{ summary: MpSyncSummary }>> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  const result = await syncMpConnection(r.ctx, connectionId, { manual: true });
  revalidateModule();
  if (!result.ok) return result;
  return { ok: true, summary: result.summary };
}

export async function disconnectMercadoPago(connectionId: string): Promise<ActionResult> {
  const r = await adminContext("delete", { owner: true });
  if (!r.ok) return r;
  const result = await disconnectMp(r.ctx, connectionId);
  if (result.ok) revalidateModule();
  return result;
}

/** Desde qué día se importan los movimientos de una cuenta conectada (para traer más historia). */
export async function setMpSyncFrom(connectionId: string, ymd: string): Promise<ActionResult> {
  const r = await adminContext("update", { owner: true });
  if (!r.ok) return r;
  const { ctx } = r;
  if (!isUuid(connectionId) || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return { ok: false, error: "Fecha inválida." };
  if (ymd > ctx.today) return { ok: false, error: "La fecha no puede ser futura." };
  const oldest = `${Number(ctx.today.slice(0, 4)) - 1}-01-01`;
  if (ymd < oldest) return { ok: false, error: `Se puede traer desde el ${oldest.split("-").reverse().join("/")} en adelante.` };
  const iso = new Date(`${ymd}T03:00:00.000Z`).toISOString();
  // Volver el cursor para atrás hace que la próxima sincronización traiga ese tramo.
  const { error } = await ctx.admin
    .from("admin_mp_connections")
    .update({ sync_from: iso, synced_until: null, report_requested_at: null, report_begin: null, report_end: null })
    .eq("id", connectionId)
    .eq("organization_id", ctx.orgId);
  if (error) return dbFailure("setMpSyncFrom", error, "No se pudo guardar.");
  revalidateModule();
  return { ok: true };
}

// ── ARCA ─────────────────────────────────────────────────────────────────────

const credentialSchema = z.object({
  entityId: z.string().uuid("Elegí el titular."),
  environment: z.enum(["produccion", "homologacion"]).default("produccion"),
  alias: z.string().trim().min(3).max(40),
});

/** Paso 1: genera la clave (queda en Vault) y el pedido de certificado para subir a ARCA. */
export async function startArcaConnection(input: z.input<typeof credentialSchema>): Promise<ActionResult<{ credential: AdminArcaCredential }>> {
  const r = await adminContext("create", { owner: true });
  if (!r.ok) return r;
  const p = credentialSchema.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Revisá los datos.", field: String(p.error.issues[0]?.path[0] ?? "") };
  const result = await createArcaCredential(r.ctx, p.data);
  if (!result.ok) return result;
  revalidateModule();
  return { ok: true, credential: { ...result.credential, private_key_secret_id: null } };
}

/** Paso 2: el certificado que devolvió ARCA. */
export async function uploadArcaCertificate(credentialId: string, pem: string): Promise<ActionResult<{ credential: AdminArcaCredential }>> {
  const r = await adminContext("update", { owner: true });
  if (!r.ok) return r;
  if (typeof pem !== "string" || pem.length > 20_000) return { ok: false, error: "Eso no parece un certificado.", field: "certificate" };
  const result = await saveArcaCertificate(r.ctx, credentialId, pem);
  if (!result.ok) return result;
  revalidateModule();
  return { ok: true, credential: { ...result.credential, private_key_secret_id: null } };
}

/** Paso 3: prueba la conexión y trae los puntos de venta. */
export async function testArcaConnection(
  credentialId: string,
): Promise<ActionResult<{ credential: AdminArcaCredential; pointsOfSale: AdminArcaPointOfSale[]; services: Partial<Record<ArcaService, ArcaServiceState>> }>> {
  const r = await adminContext("update", { owner: true });
  if (!r.ok) return r;
  const result = await testArcaCredential(r.ctx, credentialId);
  revalidateModule();
  if (!result.ok) return result;
  return { ok: true, credential: { ...result.credential, private_key_secret_id: null }, pointsOfSale: result.pointsOfSale, services: result.services };
}

export async function deleteArcaConnection(credentialId: string): Promise<ActionResult> {
  const r = await adminContext("delete", { owner: true });
  if (!r.ok) return r;
  const { ctx } = r;
  if (!isUuid(credentialId)) return { ok: false, error: "Conexión inválida." };
  // Los comprobantes ya descargados quedan; se borra el certificado y sus permisos.
  const { error } = await ctx.admin.from("admin_arca_credentials").delete().eq("id", credentialId).eq("organization_id", ctx.orgId);
  if (error) return dbFailure("deleteArcaConnection", error, "No se pudo quitar la conexión.");
  revalidateModule();
  return { ok: true };
}

/** Baja lo facturado por web service (una tanda; si queda más, lo dice). */
export async function syncArca(credentialId: string): Promise<ActionResult<{ summary: ArcaSyncSummary }>> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  const result = await syncArcaInvoices(r.ctx, credentialId);
  revalidateModule();
  return result;
}

export async function setPointOfSale(id: string, patch: { label?: string | null; sync_enabled?: boolean }): Promise<ActionResult> {
  const r = await adminContext("update", { owner: true });
  if (!r.ok) return r;
  const { ctx } = r;
  if (!isUuid(id)) return { ok: false, error: "Punto de venta inválido." };
  const row: Record<string, unknown> = {};
  if (patch?.label !== undefined) row.label = (patch.label ?? "").trim().slice(0, 60) || null;
  if (typeof patch?.sync_enabled === "boolean") row.sync_enabled = patch.sync_enabled;
  if (Object.keys(row).length === 0) return { ok: true };
  const { error } = await ctx.admin.from("admin_arca_points_of_sale").update(row).eq("id", id).eq("organization_id", ctx.orgId);
  if (error) return dbFailure("setPointOfSale", error, "No se pudo guardar.");
  revalidateModule();
  return { ok: true };
}

/**
 * Importa una exportación de «Mis Comprobantes» de ARCA (el ZIP que baja el
 * botón «CSV», el CSV suelto o el Excel). Detecta sola si son emitidos o
 * recibidos; subirla dos veces no duplica nada.
 */
export async function importMisComprobantes(formData: FormData): Promise<ActionResult<{ summary: ArcaImportSummary; from: string | null; to: string | null }>> {
  const r = await adminContext("create");
  if (!r.ok) return r;
  if (!(formData instanceof FormData)) return { ok: false, error: "No llegó el archivo." };
  const entityId = String(formData.get("entity_id") ?? "");
  if (!isUuid(entityId)) return { ok: false, error: "Elegí de qué titular son los comprobantes.", field: "entity_id" };
  const file = formData.get("file");
  if (!file || typeof file === "string") return { ok: false, error: "Elegí el archivo que bajaste de ARCA.", field: "file" };
  const read = await readRowsFromFile(file as File);
  if (!read.ok) return { ok: false, error: read.error, field: "file" };
  const parsed = parseArcaComprobantes(read.rows);
  if (!parsed.ok) return { ok: false, error: parsed.error, field: "file" };
  const result = await importArcaComprobantes(r.ctx, { entityId, direction: parsed.direction, rows: parsed.rows, fileName: read.name, from: parsed.from, to: parsed.to });
  if (!result.ok) return result;
  revalidateModule();
  return { ok: true, summary: { ...result.summary, skipped: result.summary.skipped + parsed.skipped }, from: parsed.from, to: parsed.to };
}
