import "server-only";
import { redirect } from "next/navigation";
import { requireSession, type SessionContext } from "@/lib/actions/auth";
import { getCurrentOrg } from "@/lib/actions/org";
import { can, type Action } from "@/lib/permissions";
import { createAdminClient } from "@/lib/supabase/server";
import { DEFAULT_ORG_TIMEZONE, todayYmdInTz } from "@/lib/dates";
import type { Organization, UserRole } from "@/lib/types/database";

/**
 * Borde de seguridad del módulo Administración (migración 084).
 *
 * Las tablas `admin_*` tienen RLS sin políticas: desde el navegador no existen.
 * Todo pasa por acá con service role, así que este archivo ES el control de
 * acceso: sesión + organización activa + módulo encendido + permiso del rol.
 * Lo delicado (certificado de ARCA, cuentas de Mercado Pago, titulares) pide
 * además rol administrador (`owner: true`): recepción opera hoy con permisos
 * de admin en el resto del sistema, pero no conecta las cuentas de la empresa.
 *
 * Las actions devuelven el error como valor (en producción Next.js pisa el
 * mensaje de cualquier throw); las pages usan `requireAdminPage`, que redirige.
 */

export type AdminClient = ReturnType<typeof createAdminClient>;

export interface AdminCtx {
  session: SessionContext;
  organization: Organization;
  role: UserRole;
  admin: AdminClient;
  orgId: string;
  userId: string;
  /** Zona horaria de la org y «hoy» en esa zona (YYYY-MM-DD). */
  tz: string;
  today: string;
  /** Moneda principal de la organización. */
  currency: string;
  actorName: string;
  /** ¿Puede tocar conexiones, certificados y titulares? */
  isOwner: boolean;
}

export type ActionError = { ok: false; error: string; field?: string };
export type ActionResult<T extends object = object> = ({ ok: true } & T) | ActionError;

const DENIED: Record<Action, string> = {
  view: "No tenés permiso para ver Administración.",
  create: "No tenés permiso para cargar datos en Administración.",
  update: "No tenés permiso para modificar datos de Administración.",
  delete: "No tenés permiso para borrar datos de Administración.",
};

const MODULE_OFF = "El módulo Administración no está activado para esta organización.";
const OWNER_ONLY = "Esto lo hace sólo un administrador de la organización.";

async function buildCtx(): Promise<AdminCtx> {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  const tz = organization.timezone || DEFAULT_ORG_TIMEZONE;
  return {
    session,
    organization,
    role,
    admin: createAdminClient(),
    orgId: organization.id,
    userId: session.userId,
    tz,
    today: todayYmdInTz(tz),
    currency: organization.default_currency || "ARS",
    actorName: session.profile?.full_name || "Alguien del equipo",
    isOwner: role === "admin",
  };
}

/** Para server actions: nunca lanza por permisos; devuelve el error en castellano. */
export async function adminContext(
  action: Action = "view",
  opts: { owner?: boolean } = {},
): Promise<{ ok: true; ctx: AdminCtx } | ActionError> {
  const ctx = await buildCtx();
  if (!ctx.organization.admin_enabled) return { ok: false, error: MODULE_OFF };
  if (ctx.role === "owner_view" || !can(ctx.role, "administracion", action)) return { ok: false, error: DENIED[action] };
  if (opts.owner && !ctx.isOwner) return { ok: false, error: OWNER_ONLY };
  return { ok: true, ctx };
}

/** Para pages (server components): sin acceso → vuelve al inicio. */
export async function requireAdminPage(action: Action = "view", opts: { owner?: boolean } = {}): Promise<AdminCtx> {
  const ctx = await buildCtx();
  const allowed = ctx.organization.admin_enabled && ctx.role !== "owner_view" && can(ctx.role, "administracion", action);
  if (!allowed) redirect("/dashboard");
  if (opts.owner && !ctx.isOwner) redirect("/dashboard/administracion");
  return ctx;
}

/**
 * Contexto para lo que corre sin una persona delante (cron, callback de
 * OAuth ya validado, subida desde el celular con un link firmado). Quien lo
 * usa ya verificó por otro medio que puede actuar sobre esa organización.
 */
export async function adminSystemContext(organizationId: string, actor: { userId: string; name?: string | null }): Promise<AdminCtx | null> {
  const admin = createAdminClient();
  const { data } = await admin.from("organizations").select("*").eq("id", organizationId).maybeSingle();
  const organization = data as Organization | null;
  if (!organization || !organization.admin_enabled || organization.active === false) return null;
  const tz = organization.timezone || DEFAULT_ORG_TIMEZONE;
  return {
    session: null as unknown as SessionContext,
    organization,
    role: "admin",
    admin,
    orgId: organization.id,
    userId: actor.userId,
    tz,
    today: todayYmdInTz(tz),
    currency: organization.default_currency || "ARS",
    actorName: actor.name || "El sistema",
    isOwner: true,
  };
}

export function logAdminError(context: string, e: unknown): void {
  const msg = e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : String(e);
  console.error(`[administracion] ${context}: ${msg}`);
}

const CONSTRAINT_MESSAGES: Record<string, string> = {
  admin_entities_org_cuit_key: "Ya hay un titular con ese CUIT.",
  admin_entities_one_primary: "Ya hay un titular marcado como principal.",
  admin_categories_org_name_key: "Ya hay una etiqueta con ese nombre.",
  admin_suppliers_org_cuit_key: "Ya hay un proveedor con ese CUIT.",
  admin_documents_file_key: "Ese archivo ya estaba subido.",
  admin_documents_cbte_key: "Ese comprobante ya está cargado (mismo emisor, tipo, punto de venta y número).",
  admin_mp_connections_org_user_key: "Esa cuenta de Mercado Pago ya está conectada.",
  admin_mp_connections_account_key: "Esa cuenta de Caja ya tiene una cuenta de Mercado Pago conectada.",
  admin_statement_lines_movement_key: "Ese movimiento ya está conciliado con otro renglón del extracto.",
  admin_arca_credentials_entity_env_key: "Ese titular ya tiene una conexión con ARCA en ese ambiente.",
};

/** Traduce un error de Postgres del módulo. null = no lo reconoce. */
export function translateAdminDbError(message: string | null | undefined): string | null {
  if (!message) return null;
  for (const [constraint, text] of Object.entries(CONSTRAINT_MESSAGES)) {
    if (message.includes(constraint)) return text;
  }
  if (message.includes("violates foreign key constraint")) return "No se puede: hay otros datos que dependen de esto.";
  if (message.includes("violates check constraint")) return "Algún dato no tiene un formato válido. Revisalo y probá de nuevo.";
  return null;
}

/** Error de escritura para devolver a la pantalla, logueando el detalle. */
export function dbFailure(context: string, error: { message?: string } | null | undefined, fallback: string): ActionError {
  const translated = translateAdminDbError(error?.message);
  if (translated) return { ok: false, error: translated };
  logAdminError(context, error);
  return { ok: false, error: fallback };
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);
