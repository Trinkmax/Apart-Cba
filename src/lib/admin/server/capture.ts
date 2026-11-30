import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * El link del QR «cargar desde el celular».
 *
 * La compu muestra un QR; el celular lo escanea y abre una página para sacar
 * fotos que caen en la bandeja de Comprobantes de esa organización. El
 * celular no necesita iniciar sesión: el link lleva un token firmado
 * (HMAC-SHA256) que dice de qué organización es, quién lo generó y hasta
 * cuándo vale. Sin base: nada que limpiar.
 *
 * Lo que el token permite es poco a propósito: SUBIR comprobantes a la
 * bandeja (quedan «para revisar», a nombre de quien generó el QR), durante 30
 * minutos y hasta 40 archivos. No deja ver nada ni confirmar nada.
 */

const CONTEXT = "apart:admin:captura:v1:";
export const CAPTURE_TTL_MINUTES = 30;
export const CAPTURE_MAX_FILES = 40;

function secret(): string {
  const s = process.env.MARKETPLACE_LINK_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!s) throw new Error("Falta el secreto para firmar links");
  return s;
}

const sign = (payload: string) => createHmac("sha256", secret()).update(`${CONTEXT}${payload}`, "utf8").digest("base64url");

export type CaptureClaims = { orgId: string; userId: string; expiresAt: number };

export function createCaptureToken(orgId: string, userId: string, now: number = Date.now()): { token: string; expiresAt: string } {
  const exp = Math.floor(now / 1000) + CAPTURE_TTL_MINUTES * 60;
  const payload = Buffer.from(JSON.stringify({ o: orgId, u: userId, e: exp, n: randomBytes(6).toString("base64url") }), "utf8").toString("base64url");
  return { token: `${payload}.${sign(payload)}`, expiresAt: new Date(exp * 1000).toISOString() };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** null si el token no es nuestro, está alterado o venció. */
export function verifyCaptureToken(token: string | null | undefined, now: number = Date.now()): CaptureClaims | null {
  if (typeof token !== "string" || token.length > 600) return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;
  const payload = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(sign(payload));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { o?: unknown; u?: unknown; e?: unknown };
    if (typeof p.o !== "string" || typeof p.u !== "string" || typeof p.e !== "number") return null;
    if (!UUID.test(p.o) || !UUID.test(p.u)) return null;
    if (p.e * 1000 < now) return null;
    return { orgId: p.o, userId: p.u, expiresAt: p.e * 1000 };
  } catch {
    return null;
  }
}
