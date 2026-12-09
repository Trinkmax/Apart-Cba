import "server-only";
import { DEFAULT_CATEGORIES, kindOf, natureOf } from "../categories";
import type { CatalogLabel } from "../finance/labeling";
import type { AdminCategory } from "../types";
import { logAdminError, type AdminCtx } from "./access";

/**
 * Las etiquetas de la organización (migración 088; en la 084 se llamaban
 * rubros). Si la organización no tiene ninguna de un tipo, se crean las del
 * catálogo: así las etiquetas aparecen en Caja sin que nadie tenga que pasar
 * por el primer paso del módulo (Apart CBA tuvo el módulo 9 días con cero
 * rubros). Nunca se resucita una que la organización borró: sólo se siembra un
 * tipo cuando no hay NINGUNA de ese tipo.
 */

type Row = AdminCategory;

function seedRows(ctx: AdminCtx, kind: "gasto" | "ingreso", offset: number) {
  return DEFAULT_CATEGORIES.filter((c) => c.kind === kind).map((c, i) => ({
    organization_id: ctx.orgId,
    name: c.name,
    group_key: c.group_key,
    cash_category: c.cash_category,
    icon: c.icon,
    color: null,
    keywords: c.keywords,
    active: true,
    display_order: offset + i,
    kind: c.kind,
    nature: c.nature,
    hint: c.hint,
  }));
}

async function readAll(ctx: AdminCtx): Promise<Row[]> {
  const { data } = await ctx.admin.from("admin_categories").select("*").eq("organization_id", ctx.orgId).order("display_order").order("name");
  return (data as Row[] | null) ?? [];
}

/** Todas las etiquetas (activas e inactivas), sembrando las que falten. */
export async function loadLabels(ctx: AdminCtx): Promise<Row[]> {
  let rows = await readAll(ctx);
  const hasExpense = rows.some((r) => kindOf(r) === "gasto");
  const hasIncome = rows.some((r) => kindOf(r) === "ingreso");
  if (hasExpense && hasIncome) return rows;
  const toInsert = [...(hasExpense ? [] : seedRows(ctx, "gasto", rows.length)), ...(hasIncome ? [] : seedRows(ctx, "ingreso", rows.length + 100))];
  const have = new Set(rows.map((r) => r.name.toLowerCase()));
  const fresh = toInsert.filter((r) => !have.has(r.name.toLowerCase()));
  if (fresh.length) {
    const { error } = await ctx.admin.from("admin_categories").insert(fresh);
    // Otra pestaña las creó al mismo tiempo (índice único por nombre): se leen las que quedaron.
    if (error && !/duplicate key|admin_categories_org_name_key/.test(error.message)) logAdminError("loadLabels.seed", error);
    rows = await readAll(ctx);
  }
  return rows;
}

/** Para el etiquetador y los selectores. */
export function toCatalog(rows: readonly Row[]): CatalogLabel[] {
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    kind: kindOf(r),
    nature: natureOf(r),
    group: r.group_key,
    keywords: r.keywords,
    hint: r.hint ?? null,
    active: r.active,
    display_order: r.display_order,
  }));
}

/** Lo que viaja al navegador para elegir una etiqueta (con las palabras, para sugerir mientras se escribe). */
export type PickerLabel = {
  id: string;
  name: string;
  kind: "gasto" | "ingreso";
  nature: "fijo" | "variable" | "fuera";
  group: AdminCategory["group_key"];
  hint: string | null;
  keywords: string | null;
  cash_category: AdminCategory["cash_category"];
  display_order: number;
};

export function toPicker(rows: readonly Row[]): PickerLabel[] {
  return rows
    .filter((r) => r.active)
    .map((r) => ({
      id: r.id,
      name: r.name,
      kind: kindOf(r),
      nature: natureOf(r),
      group: r.group_key,
      hint: r.hint ?? null,
      keywords: r.keywords,
      cash_category: r.cash_category,
      display_order: r.display_order,
    }));
}
