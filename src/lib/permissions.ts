import { DEFAULT_ROLE_PERMISSIONS } from "./constants";
import type { UserRole } from "./types/database";

export type Action = "view" | "create" | "update" | "delete";
export type Resource =
  | "units"
  | "owners"
  | "bookings"
  | "guests"
  | "payments"
  | "tickets"
  | "cleaning"
  | "cash"
  | "settlements"
  | "concierge"
  | "amenities"
  | "ical"
  | "channels"
  | "messaging"
  | "users"
  | "crm_inbox"
  | "crm_workflows"
  | "crm_rapidos"
  | "crm_config"
  | "parte_diario"
  | "date_marks"
  | "unit_tips"
  /** Alquileres tradicionales (contratos, cobranzas, rendiciones). Migración 068. */
  | "rentals"
  /** Administración (gastos, comprobantes, ARCA, Mercado Pago, conciliación). Migración 084. */
  | "administracion";

export function can(role: UserRole, resource: Resource, action: Action = "view"): boolean {
  const perms = DEFAULT_ROLE_PERMISSIONS[role];
  if (!perms) return false;
  if (perms["*"]?.includes(action)) return true;
  return perms[resource]?.includes(action) ?? false;
}

export function canAny(role: UserRole, checks: Array<[Resource, Action?]>): boolean {
  return checks.some(([res, act]) => can(role, res, act ?? "view"));
}

/**
 * TEMPORAL: recepción opera con acceso equivalente a admin.
 *
 * Hay gates en el código que usan checks literales `role === "admin"` y NO
 * pasan por `can()` (grupo Configuración del sidebar, acciones de organización
 * y equipo, infraestructura de CRM, forzados de reservas). Este helper los
 * unifica para que recepción los cruce igual que admin.
 *
 * Para rebajar recepción más adelante: quitá "recepcion" de este helper y
 * revisá `DEFAULT_ROLE_PERMISSIONS.recepcion` en `constants.ts`.
 */
export function isAdminLevel(role: UserRole | null | undefined): boolean {
  return role === "admin" || role === "recepcion";
}

/**
 * A dónde llevar a cada rol después de entrar. Limpieza y mantenimiento viven
 * en la versión mobile (`/m`: sus tabs, sus tareas asignadas); el resto opera
 * en el PMS de escritorio. Sin rol (superadmin sin org, cuenta sin membresía)
 * → `/dashboard`, que ya sabe redirigir a /superadmin o /sin-acceso.
 */
export function landingPathForRole(role: UserRole | null | undefined): "/m" | "/dashboard" {
  return role === "limpieza" || role === "mantenimiento" ? "/m" : "/dashboard";
}
