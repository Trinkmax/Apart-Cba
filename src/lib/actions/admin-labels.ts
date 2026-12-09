"use server";

/**
 * Etiquetas (migración 088): elegirlas al cargar, contestar las dudas de Tex,
 * editar el catálogo y pedirle a Tex que etiquete lo que falta.
 *
 * Todo pasa por `adminContext()` (sesión + organización + módulo + permiso) y
 * filtra por organización. Las etiquetas NO son de Finanzas: las usa todo el
 * que carga un gasto. Los errores se devuelven, nunca se lanzan.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentOrg } from "./org";
import { can } from "@/lib/permissions";
import { CATEGORY_GROUPS, EXPENSE_CASH_CATEGORIES, kindOf, natureOf } from "@/lib/admin/categories";
import { ADMIN_BASE } from "@/lib/admin/nav";
import { adminContext, dbFailure, isUuid, type ActionResult } from "@/lib/admin/server/access";
import { financeContext, hasFinanceAccess } from "@/lib/admin/server/finance";
import { labelMovements, setMovementLabel, type LabelRun } from "@/lib/admin/server/labeler";
import { loadLabels, toPicker, type PickerLabel } from "@/lib/admin/server/labels";
import { expensePaths } from "@/lib/admin/server/ledger";

const revalidateModule = () => revalidatePath(ADMIN_BASE, "layout");

/**
 * Para los diálogos de Caja: las etiquetas de la organización, o una lista
 * vacía si no tiene Administración (ahí el diálogo queda como siempre).
 */
export async function listLabelsForPicker(): Promise<{ enabled: boolean; labels: PickerLabel[] }> {
  const { organization, role } = await getCurrentOrg();
  if (!organization.admin_enabled || role === "owner_view" || !can(role, "cash", "create")) return { enabled: false, labels: [] };
  const r = await adminContext("view");
  if (!r.ok) return { enabled: false, labels: [] };
  return { enabled: true, labels: toPicker(await loadLabels(r.ctx)) };
}

const setSchema = z.object({ movementId: z.string().uuid(), labelId: z.string().uuid().nullable() });

/** Una persona elige (o cambia, o saca) la etiqueta de un movimiento. También contesta una duda de Tex. */
export async function setLabel(input: z.input<typeof setSchema>): Promise<ActionResult> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  const p = setSchema.safeParse(input);
  if (!p.success) return { ok: false, error: "Datos inválidos." };
  const res = await setMovementLabel(r.ctx, p.data.movementId, p.data.labelId);
  if (!res.ok) return res;
  for (const path of expensePaths(res.accountId, res.billableTo)) revalidatePath(path);
  revalidateModule();
  return { ok: true };
}

/**
 * «Que Tex etiquete»: una tanda de lo que espera etiqueta (de lo más nuevo a
 * lo más viejo). La pantalla la llama de nuevo mientras quede algo.
 */
export async function runLabeling(): Promise<ActionResult<{ run: LabelRun }>> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  // Lo pidió una persona: también reintenta lo que había fallado.
  const run = await labelMovements(r.ctx, undefined, { limit: 60, force: true });
  revalidateModule();
  revalidatePath("/dashboard/caja");
  return { ok: true, run };
}

const labelSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, "Falta el nombre.").max(60, "Hasta 60 letras."),
  kind: z.enum(["gasto", "ingreso"]),
  group_key: z.string(),
  nature: z.enum(["fijo", "variable", "fuera"]),
  hint: z.string().trim().max(200, "Hasta 200 letras.").nullish(),
  keywords: z.string().trim().max(1200).nullish(),
  cash_category: z.string().nullish(),
  active: z.boolean().default(true),
});

/** Crear o editar una etiqueta. */
export async function saveLabel(input: z.input<typeof labelSchema>): Promise<ActionResult<{ id: string }>> {
  const r = await adminContext(input?.id ? "update" : "create");
  if (!r.ok) return r;
  const { ctx } = r;
  const p = labelSchema.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Revisá los datos.", field: String(p.error.issues[0]?.path[0] ?? "") };
  const v = p.data;
  const group = v.kind === "ingreso" ? "ingresos" : v.group_key;
  if (v.kind === "gasto" && !(CATEGORY_GROUPS as readonly string[]).includes(group)) return { ok: false, error: "Elegí un grupo.", field: "group_key" };
  const cash = v.kind === "ingreso" ? "other" : v.cash_category && (EXPENSE_CASH_CATEGORIES as readonly string[]).includes(v.cash_category) ? v.cash_category : "other";
  const row = { name: v.name, kind: v.kind, group_key: group, nature: v.nature, hint: v.hint || null, keywords: v.keywords || null, cash_category: cash, active: v.active };
  // Cómo cuenta una etiqueta en el resultado (fija, variable, «no cuenta»), de qué tipo es y lo que Tex lee
  // de ella cambian la ganancia: eso lo decide sólo quien ve Finanzas. El nombre y las palabras, cualquiera.
  const existing = v.id ? (await loadLabels(ctx)).find((l) => l.id === v.id) : null;
  if (v.id && !existing) return { ok: false, error: "Esa etiqueta ya no existe." };
  const touchesResult = existing
    ? kindOf(existing) !== v.kind || natureOf(existing) !== v.nature || (existing.hint ?? null) !== (v.hint || null)
    : v.nature === "fuera";
  if (touchesResult && !(await hasFinanceAccess(ctx))) {
    return { ok: false, error: "Cómo cuenta una etiqueta en el resultado lo cambia sólo quien ve Finanzas.", field: "nature" };
  }
  if (v.id) {
    if (!isUuid(v.id)) return { ok: false, error: "Etiqueta inválida." };
    const { data, error } = await ctx.admin.from("admin_categories").update(row).eq("id", v.id).eq("organization_id", ctx.orgId).select("id").maybeSingle();
    if (error || !data) return dbFailure("saveLabel.update", error, "No se pudo guardar la etiqueta.");
    revalidateModule();
    return { ok: true, id: (data as { id: string }).id };
  }
  const labels = await loadLabels(ctx);
  const { data, error } = await ctx.admin.from("admin_categories").insert({ ...row, organization_id: ctx.orgId, display_order: labels.length + 1 }).select("id").single();
  if (error || !data) {
    if (error && /admin_categories_org_name_key|duplicate key/.test(error.message)) return { ok: false, error: "Ya hay una etiqueta con ese nombre.", field: "name" };
    return dbFailure("saveLabel.insert", error, "No se pudo crear la etiqueta.");
  }
  revalidateModule();
  return { ok: true, id: (data as { id: string }).id };
}

/**
 * Juntar dos etiquetas: todo lo de `fromId` pasa a `toId` y `fromId` queda
 * inactiva. Lo que eligió una persona sigue como elegido por una persona.
 */
export async function mergeLabels(fromId: string, toId: string): Promise<ActionResult<{ moved: number }>> {
  // Juntar etiquetas cambia el resultado: sólo quien ve Finanzas.
  const r = await financeContext("update");
  if (!r.ok) return r;
  const { ctx } = r;
  if (!isUuid(fromId) || !isUuid(toId) || fromId === toId) return { ok: false, error: "Elegí dos etiquetas distintas." };
  const labels = await loadLabels(ctx);
  const from = labels.find((l) => l.id === fromId);
  const to = labels.find((l) => l.id === toId);
  if (!from || !to) return { ok: false, error: "Alguna de las dos etiquetas ya no existe." };
  if ((from.kind ?? "gasto") !== (to.kind ?? "gasto")) return { ok: false, error: "No se puede juntar una etiqueta de gasto con una de ingreso." };
  const { data, error } = await ctx.admin.from("cash_movements").update({ admin_category_id: to.id }).eq("organization_id", ctx.orgId).eq("admin_category_id", from.id).select("id");
  if (error) return dbFailure("mergeLabels.movements", error, "No se pudieron pasar los movimientos.");
  await Promise.all([
    ctx.admin.from("admin_documents").update({ category_id: to.id }).eq("organization_id", ctx.orgId).eq("category_id", from.id),
    ctx.admin.from("admin_recurring").update({ category_id: to.id }).eq("organization_id", ctx.orgId).eq("category_id", from.id),
    ctx.admin.from("admin_suppliers").update({ default_category_id: to.id }).eq("organization_id", ctx.orgId).eq("default_category_id", from.id),
    ctx.admin.from("admin_categories").update({ active: false }).eq("id", from.id).eq("organization_id", ctx.orgId),
  ]);
  revalidateModule();
  revalidatePath("/dashboard/caja");
  return { ok: true, moved: data?.length ?? 0 };
}
