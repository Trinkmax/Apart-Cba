/**
 * Quién ve Finanzas (migración 088). Puro, con tests.
 *
 * Por persona, no por rol: en Apart CBA cinco personas son «admin» y Finanzas
 * (el resultado, los sueldos) la ven tres. La lista vive en
 * `admin_finance_members`. Mientras la organización no anote a nadie, la ve
 * sólo el rol admin (para poder empezar); con al menos una persona anotada,
 * sólo las anotadas. El propietario (owner_view) nunca.
 */
import type { UserRole } from "@/lib/types/database";

export function financeAllowed(opts: { role: UserRole; userId: string; members: readonly string[]; adminEnabled: boolean }): boolean {
  if (!opts.adminEnabled || opts.role === "owner_view") return false;
  if (opts.members.length === 0) return opts.role === "admin";
  return opts.members.includes(opts.userId);
}

/**
 * ¿Se puede sacar a esta persona? No puede quedar la lista vacía: vacía
 * significaría «la ve cualquier admin», justo lo contrario de lo que se quiso.
 */
export function canRemoveFinanceMember(members: readonly string[], userId: string): { ok: true } | { ok: false; error: string } {
  if (!members.includes(userId)) return { ok: false, error: "Esa persona ya no tenía acceso." };
  if (members.length <= 1) return { ok: false, error: "Tiene que quedar al menos una persona con acceso a Finanzas." };
  return { ok: true };
}
