import { after, NextResponse, type NextRequest } from "next/server";
import { getSession } from "@/lib/actions/auth";
import { getAppUrl } from "@/lib/app-url";
import { adminSystemContext } from "@/lib/admin/server/access";
import { completeMpAuthorization, syncMpConnection } from "@/lib/admin/server/mp";

/**
 * GET /api/admin/mp/callback — la vuelta de Mercado Pago después de que la
 * persona autorizó (o no) la conexión.
 *
 * Mercado Pago manda `code` y el `state` que generamos al empezar. El `state`
 * es de un solo uso, vence a los 15 minutos y sólo vale para quien lo pidió:
 * por eso hace falta la sesión (el navegador vuelve con la cookie). Nada de lo
 * que llega por la URL se muestra tal cual: los mensajes salen de una lista.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MESSAGES = {
  ok: "ok",
  denied: "No se autorizó la conexión en Mercado Pago.",
  session: "Tu sesión venció. Entrá de nuevo y volvé a conectar la cuenta.",
} as const;

function back(req: NextRequest, params: Record<string, string>): NextResponse {
  // Se vuelve al mismo sitio desde el que se está navegando (no al dominio por defecto).
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const proto = req.headers.get("x-forwarded-proto") ?? "https";
  const url = new URL("/dashboard/administracion/cuentas", host ? `${proto}://${host}` : getAppUrl());
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v.slice(0, 300));
  const res = NextResponse.redirect(url, 303);
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const code = q.get("code") ?? "";
  const state = q.get("state") ?? "";
  if (q.get("error") || !code) return back(req, { mp_error: MESSAGES.denied });

  const session = await getSession();
  if (!session) return back(req, { mp_error: MESSAGES.session });

  const result = await completeMpAuthorization({ state, code, userId: session.userId });
  if (!result.ok) return back(req, { mp_error: result.error });

  // La primera importación corre después de responder: la pantalla vuelve enseguida.
  after(async () => {
    const { createAdminClient } = await import("@/lib/supabase/server");
    const { data } = await createAdminClient().from("admin_mp_connections").select("organization_id").eq("id", result.connectionId).maybeSingle();
    const orgId = (data as { organization_id: string } | null)?.organization_id;
    if (!orgId) return;
    const ctx = await adminSystemContext(orgId, { userId: session.userId });
    if (ctx) await syncMpConnection(ctx, result.connectionId);
  });
  return back(req, { mp: MESSAGES.ok, cuenta: result.accountId, ...(result.created ? { nueva: "1" } : {}) });
}
