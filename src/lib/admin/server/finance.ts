import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/server";
import type { Action } from "@/lib/permissions";
import type { UserRole } from "@/lib/types/database";
import { financeAllowed } from "../finance/access";
import { adminContext, requireAdminPage, type ActionError, type AdminCtx } from "./access";

/**
 * Borde de seguridad de Finanzas (migración 088): el de Administración (sesión
 * + organización + módulo + permiso del rol) MÁS estar anotado en
 * `admin_finance_members`. Por persona, no por rol: ver `finance/access.ts`.
 * Las tablas tienen RLS sin políticas: este archivo ES el control de acceso.
 */

const NO_ACCESS = "Finanzas la ven sólo las personas que tienen acceso. Pedíselo a un socio.";

/** Quiénes ven Finanzas en una organización (ids de usuario). Una lectura por request. */
export const loadFinanceMembers = cache(async (orgId: string): Promise<string[]> => {
  const { data, error } = await createAdminClient().from("admin_finance_members").select("user_id").eq("organization_id", orgId);
  // Si no se pudo leer la lista, nadie la ve (una lista vacía la abriría a cualquier admin).
  if (error) return ["__sin_lectura__"];
  return ((data ?? []) as Array<{ user_id: string }>).map((r) => r.user_id);
});

/** Para el menú, la barra del celular y Tex: ¿esta persona ve Finanzas? */
export async function financeAccessFor(opts: { orgId: string; userId: string; role: UserRole; adminEnabled: boolean }): Promise<boolean> {
  if (!opts.adminEnabled || opts.role === "owner_view") return false;
  const members = await loadFinanceMembers(opts.orgId);
  return financeAllowed({ role: opts.role, userId: opts.userId, members, adminEnabled: opts.adminEnabled });
}

export async function hasFinanceAccess(ctx: AdminCtx): Promise<boolean> {
  return financeAccessFor({ orgId: ctx.orgId, userId: ctx.userId, role: ctx.role, adminEnabled: Boolean(ctx.organization.admin_enabled) });
}

/** Para server actions: nunca lanza por permisos; devuelve el error en castellano. */
export async function financeContext(action: Action = "view"): Promise<{ ok: true; ctx: AdminCtx } | ActionError> {
  const r = await adminContext(action);
  if (!r.ok) return r;
  if (!(await hasFinanceAccess(r.ctx))) return { ok: false, error: NO_ACCESS };
  return r;
}

/** Para pages: sin acceso → al Resumen del módulo (que sí puede ver). */
export async function requireFinancePage(action: Action = "view"): Promise<AdminCtx> {
  const ctx = await requireAdminPage(action);
  if (!(await hasFinanceAccess(ctx))) redirect("/dashboard/administracion");
  return ctx;
}
