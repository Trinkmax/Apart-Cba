import { after, type NextRequest } from "next/server";
import { z } from "zod";
import { adminSystemContext } from "@/lib/admin/server/access";
import { CAPTURE_MAX_FILES, verifyCaptureToken } from "@/lib/admin/server/capture";
import { prepareDocUpload, processDocument, registerDocUpload } from "@/lib/admin/server/documents";
import { loadDocumentsByIds } from "@/lib/admin/server/queries";

/**
 * POST /api/admin/capture/<token> — subir comprobantes desde el celular con
 * el link del QR, sin sesión.
 *
 * Lo único que autoriza es el token firmado del path (ver
 * `src/lib/admin/server/capture.ts`): de qué organización es, quién lo generó
 * y hasta cuándo vale. Permite SUBIR a la bandeja y ver cómo quedó lo que se
 * subió con ese mismo link; nada más. Tope de archivos por persona cada media
 * hora, para que un link filtrado no llene la bandeja ni gaste lecturas.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("prepare"), size: z.number().positive().max(20_000_000), mime: z.string().max(80) }),
  z.object({ action: z.literal("finish"), path: z.string().max(300), fileName: z.string().max(200).nullish(), qrText: z.string().max(4000).nullish() }),
  z.object({ action: z.literal("status"), ids: z.array(z.string().uuid()).max(CAPTURE_MAX_FILES) }),
]);

export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const claims = verifyCaptureToken(token);
  if (!claims) return json(401, { ok: false, error: "Este código venció. Generá uno nuevo desde la compu.", expired: true });
  const ctx = await adminSystemContext(claims.orgId, { userId: claims.userId });
  if (!ctx) return json(403, { ok: false, error: "Esta organización no tiene activada la Administración." });
  // Quien generó el link tiene que seguir siendo parte de la organización.
  const { data: member } = await ctx.admin.from("organization_members").select("active, role").eq("organization_id", claims.orgId).eq("user_id", claims.userId).maybeSingle();
  const m = member as { active: boolean; role: string } | null;
  if (!m || m.active === false || (m.role !== "admin" && m.role !== "recepcion")) return json(403, { ok: false, error: "Ese código ya no es válido." });

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch {
    return json(400, { ok: false, error: "Pedido inválido." });
  }

  if (body.action === "status") {
    const docs = await loadDocumentsByIds(ctx, body.ids);
    // Sólo lo que subió esta misma persona con la cámara: el link no es una ventana a la bandeja.
    return json(200, {
      ok: true,
      documents: docs
        .filter((d) => d.source === "camara" || d.source === "qr")
        .map((d) => ({ id: d.id, status: d.status, issuer_name: d.issuer_name, total_amount: d.total_amount, currency: d.currency, description: d.description, extraction_error: d.extraction_error })),
    });
  }

  const since = new Date(Date.now() - 30 * 60_000).toISOString();
  const { count } = await ctx.admin
    .from("admin_documents")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", ctx.orgId)
    .eq("created_by", ctx.userId)
    .in("source", ["camara", "qr"])
    .gte("created_at", since);
  if ((count ?? 0) >= CAPTURE_MAX_FILES) return json(429, { ok: false, error: "Ya subiste muchos comprobantes seguidos. Esperá un rato o seguí desde la compu." });

  if (body.action === "prepare") {
    const r = await prepareDocUpload(ctx, { size: body.size, mime: body.mime });
    return json(r.ok ? 200 : 400, r);
  }

  const reg = await registerDocUpload(ctx, { path: body.path, fileName: body.fileName ?? null, source: "camara", qrText: body.qrText ?? null });
  if (!reg.ok) return json(400, reg);
  if (!reg.duplicate && !reg.attached && reg.document.status === "procesando") {
    const docId = reg.document.id;
    after(() => processDocument(ctx, docId));
  }
  return json(200, { ok: true, id: reg.document.id, duplicate: reg.duplicate });
}
