import "server-only";
import { createAdminClient } from "@/lib/supabase/server";
import type { Organization } from "@/lib/types/database";
import { kindOf } from "../categories";
import { isLabelable } from "../finance/labeling";
import type { AdminCategory, ExpenseCashCategory } from "../types";
import { logAdminError } from "./access";
import { labelSoon, recordChosenLabel } from "./labeler";

/**
 * Los enganches del etiquetado en las actions de siempre (Caja, Deudas,
 * comprobantes). Sin el módulo Administración no hacen nada: las demás
 * organizaciones siguen exactamente igual. Nunca lanzan: una etiqueta no
 * puede trabar la carga de un gasto.
 */

export type ChosenLabel = { id: string; cashCategory: ExpenseCashCategory | null };

/** La etiqueta que eligió la persona al cargar, si es válida para ese movimiento. */
export async function chosenLabelFor(org: Pick<Organization, "id" | "admin_enabled">, labelId: string | null | undefined, direction: "in" | "out"): Promise<ChosenLabel | null> {
  if (!org.admin_enabled || !labelId) return null;
  try {
    const { data } = await createAdminClient().from("admin_categories").select("id, kind, group_key, cash_category, active").eq("id", labelId).eq("organization_id", org.id).maybeSingle();
    const label = data as Pick<AdminCategory, "id" | "kind" | "group_key" | "cash_category" | "active"> | null;
    if (!label || !label.active) return null;
    const kind = kindOf(label);
    if ((direction === "out") !== (kind === "gasto")) return null;
    return { id: label.id, cashCategory: kind === "gasto" ? label.cash_category : null };
  } catch (e) {
    logAdminError("chosenLabelFor", e);
    return null;
  }
}

/** Después de insertar: anota que la eligió una persona o le pide a Tex que la ponga (después de responder). */
export async function labelAfterInsert(
  org: Pick<Organization, "id" | "admin_enabled">,
  movementId: string,
  opts: { userId: string; chosen: boolean; movement?: { direction: "in" | "out"; category: string; billable_to: string } },
): Promise<void> {
  if (!org.admin_enabled || !movementId) return;
  // Un cobro de reserva, una transferencia o un ajuste no llevan etiqueta: ni se mira.
  if (opts.movement && !isLabelable({ direction: opts.movement.direction, cash_category: opts.movement.category, billable_to: opts.movement.billable_to })) return;
  try {
    if (opts.chosen) await recordChosenLabel({ admin: createAdminClient(), orgId: org.id, userId: opts.userId }, movementId);
    else labelSoon(org.id, [movementId], { userId: opts.userId });
  } catch (e) {
    logAdminError("labelAfterInsert", e);
  }
}
