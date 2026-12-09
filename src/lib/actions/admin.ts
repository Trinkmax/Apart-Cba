"use server";

/**
 * Administración: titulares, rubros, proveedores y gastos.
 *
 * Todo pasa por `adminContext()` (sesión + organización + módulo encendido +
 * permiso) y filtra por `organization_id`. Los errores se DEVUELVEN, nunca se
 * lanzan: en producción Next.js pisa el mensaje de todo throw de una action.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSession } from "./auth";
import { createAdminClient } from "@/lib/supabase/server";
import { deleteMovement } from "./cash";
import { DEFAULT_CATEGORIES, EXPENSE_CASH_CATEGORIES, CATEGORY_GROUPS, kindOf, suggestCategory } from "@/lib/admin/categories";
import { cleanCuit, isValidCuit } from "@/lib/admin/cuit";
import { holderColor } from "@/lib/admin/holders";
import { ADMIN_BASE } from "@/lib/admin/nav";
import { monthRangeIso, isMonthKey } from "@/lib/admin/periods";
import type { AdminCategory, AdminEntity, AdminSupplier } from "@/lib/admin/types";
import { adminContext, dbFailure, isUuid, type ActionResult } from "@/lib/admin/server/access";
import { expensePaths, insertExpenseMovement, loadCategories, loadSuppliers, resolveSupplier } from "@/lib/admin/server/ledger";
import { loadExpenses } from "@/lib/admin/server/queries";
import { labelSoon, recordChosenLabel } from "@/lib/admin/server/labeler";

const revalidateModule = () => revalidatePath(ADMIN_BASE, "layout");

// ── Superadmin: encender el módulo por organización ──────────────────────────

export async function setOrgAdminEnabled(orgId: string, enabled: boolean): Promise<ActionResult> {
  const session = await getSession();
  if (!session?.profile.is_superadmin) return { ok: false, error: "Sólo el equipo de la plataforma puede activar Administración." };
  if (!isUuid(orgId)) return { ok: false, error: "Organización inválida." };
  const { error } = await createAdminClient().from("organizations").update({ admin_enabled: enabled }).eq("id", orgId);
  if (error) return { ok: false, error: error.message };
  console.log(JSON.stringify({ tag: "admin_module_toggle", org: orgId, enabled, by: session.userId }));
  revalidatePath("/superadmin");
  revalidatePath("/dashboard", "layout");
  return { ok: true };
}

// ── Primer paso: titulares + rubros ──────────────────────────────────────────

const setupSchema = z.object({
  holders: z
    .array(
      z.object({
        name: z.string().trim().min(1, "Falta el nombre de un titular.").max(80),
        kind: z.enum(["sociedad", "persona"]),
        cuit: z.string().trim().max(20).nullish(),
        accountIds: z.array(z.string().uuid()).max(100),
      }),
    )
    .max(40),
});

/**
 * Deja listo el módulo: crea los rubros de gasto del catálogo y los titulares
 * que la persona confirmó, y le pone titular a cada cuenta. Se puede correr
 * más de una vez: no duplica rubros ni titulares que ya existan.
 */
export async function setupAdminModule(input: z.input<typeof setupSchema>): Promise<ActionResult<{ entities: number; categories: number }>> {
  const r = await adminContext("create", { owner: true });
  if (!r.ok) return r;
  const { ctx } = r;
  const parsed = setupSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Revisá los titulares." };

  const existingCats = await loadCategories(ctx);
  const haveCat = new Set(existingCats.map((c) => c.name.toLowerCase()));
  const newCats = DEFAULT_CATEGORIES.filter((c) => !haveCat.has(c.name.toLowerCase())).map((c, i) => ({
    organization_id: ctx.orgId,
    name: c.name,
    group_key: c.group_key,
    cash_category: c.cash_category,
    icon: c.icon,
    color: null,
    keywords: c.keywords,
    active: true,
    display_order: existingCats.length + i,
    kind: c.kind,
    nature: c.nature,
    hint: c.hint,
  }));
  if (newCats.length) {
    const { error } = await ctx.admin.from("admin_categories").insert(newCats);
    if (error) return dbFailure("setupAdminModule.categories", error, "No se pudieron crear las etiquetas.");
  }

  const { data: existingEnt } = await ctx.admin.from("admin_entities").select("*").eq("organization_id", ctx.orgId);
  const entities = (existingEnt as AdminEntity[] | null) ?? [];
  const { data: accRows } = await ctx.admin.from("cash_accounts").select("id").eq("organization_id", ctx.orgId);
  const ownAccounts = new Set(((accRows ?? []) as Array<{ id: string }>).map((a) => a.id));
  let created = 0;
  let hasPrimary = entities.some((e) => e.is_primary);

  for (const h of parsed.data.holders) {
    const cuit = h.cuit ? cleanCuit(h.cuit) : null;
    if (h.cuit && h.cuit.trim() && !isValidCuit(cuit)) return { ok: false, error: `El CUIT de ${h.name} no es válido.` };
    let entity = entities.find((e) => e.name.toLowerCase() === h.name.toLowerCase() || (cuit && e.cuit === cuit)) ?? null;
    if (!entity) {
      const primary = h.kind === "sociedad" && !hasPrimary;
      const { data, error } = await ctx.admin
        .from("admin_entities")
        .insert({
          organization_id: ctx.orgId,
          kind: h.kind,
          name: h.name,
          legal_name: h.kind === "sociedad" ? (ctx.organization.legal_name?.trim() || null) : null,
          cuit: cuit ?? (h.kind === "sociedad" ? cleanCuit(ctx.organization.tax_id) : null),
          color: holderColor(entities.length),
          is_primary: primary,
          active: true,
          created_by: ctx.userId,
        })
        .select()
        .single();
      if (error || !data) return dbFailure("setupAdminModule.entity", error, `No se pudo crear el titular ${h.name}.`);
      entity = data as AdminEntity;
      entities.push(entity);
      if (primary) hasPrimary = true;
      created++;
    }
    const ids = h.accountIds.filter((id) => ownAccounts.has(id));
    if (ids.length) {
      const { error } = await ctx.admin.from("cash_accounts").update({ entity_id: entity.id }).eq("organization_id", ctx.orgId).in("id", ids);
      if (error) return dbFailure("setupAdminModule.assign", error, "No se pudieron asignar las cuentas.");
    }
  }
  revalidateModule();
  return { ok: true, entities: created, categories: newCats.length };
}

// ── Titulares ────────────────────────────────────────────────────────────────

const entitySchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, "Falta el nombre.").max(80),
  kind: z.enum(["sociedad", "persona"]),
  legal_name: z.string().trim().max(160).nullish(),
  cuit: z.string().trim().max(20).nullish(),
  tax_condition: z.enum(["responsable_inscripto", "monotributo", "exento", "no_alcanzado"]).nullish(),
  color: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/).nullish(),
  is_primary: z.boolean().default(false),
  active: z.boolean().default(true),
  notes: z.string().trim().max(500).nullish(),
});

export async function saveEntity(input: z.input<typeof entitySchema>): Promise<ActionResult<{ entity: AdminEntity }>> {
  const r = await adminContext(input?.id ? "update" : "create", { owner: true });
  if (!r.ok) return r;
  const { ctx } = r;
  const p = entitySchema.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Revisá los datos.", field: String(p.error.issues[0]?.path[0] ?? "") };
  const v = p.data;
  const cuit = v.cuit ? cleanCuit(v.cuit) : null;
  if (v.cuit && v.cuit.trim() && !isValidCuit(cuit)) return { ok: false, error: "Ese CUIT no es válido: revisá los 11 dígitos.", field: "cuit" };

  if (v.is_primary) {
    // Uno solo es el principal: se libera el anterior antes (hay un índice único).
    let q = ctx.admin.from("admin_entities").update({ is_primary: false }).eq("organization_id", ctx.orgId).eq("is_primary", true);
    if (v.id) q = q.neq("id", v.id);
    await q;
  }
  const row = {
    name: v.name,
    kind: v.kind,
    legal_name: v.legal_name || null,
    cuit,
    tax_condition: v.tax_condition ?? null,
    color: v.color ?? null,
    is_primary: v.is_primary,
    active: v.active,
    notes: v.notes || null,
  };
  const q = v.id
    ? ctx.admin.from("admin_entities").update(row).eq("id", v.id).eq("organization_id", ctx.orgId)
    : ctx.admin.from("admin_entities").insert({ ...row, organization_id: ctx.orgId, created_by: ctx.userId });
  const { data, error } = await q.select().single();
  if (error || !data) return dbFailure("saveEntity", error, "No se pudo guardar el titular.");
  revalidateModule();
  return { ok: true, entity: data as AdminEntity };
}

export async function deleteEntity(id: string): Promise<ActionResult> {
  const r = await adminContext("delete", { owner: true });
  if (!r.ok) return r;
  const { ctx } = r;
  if (!isUuid(id)) return { ok: false, error: "Titular inválido." };
  const { count } = await ctx.admin.from("admin_arca_credentials").select("id", { count: "exact", head: true }).eq("entity_id", id).eq("organization_id", ctx.orgId);
  if (count) return { ok: false, error: "Ese titular tiene una conexión con ARCA. Desactivalo en vez de borrarlo." };
  // Sus cuentas quedan «sin titular» (la base las desvincula sola).
  const { error } = await ctx.admin.from("admin_entities").delete().eq("id", id).eq("organization_id", ctx.orgId);
  if (error) return dbFailure("deleteEntity", error, "No se pudo borrar el titular.");
  revalidateModule();
  return { ok: true };
}

/** De quién es una cuenta de Caja (null = sin titular). */
export async function setAccountEntity(accountId: string, entityId: string | null): Promise<ActionResult> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  const { ctx } = r;
  if (!isUuid(accountId) || (entityId !== null && !isUuid(entityId))) return { ok: false, error: "Datos inválidos." };
  if (entityId) {
    const { data } = await ctx.admin.from("admin_entities").select("id").eq("id", entityId).eq("organization_id", ctx.orgId).maybeSingle();
    if (!data) return { ok: false, error: "Ese titular ya no existe." };
  }
  const { error } = await ctx.admin.from("cash_accounts").update({ entity_id: entityId }).eq("id", accountId).eq("organization_id", ctx.orgId);
  if (error) return dbFailure("setAccountEntity", error, "No se pudo guardar el titular de la cuenta.");
  revalidateModule();
  return { ok: true };
}

// ── Rubros ───────────────────────────────────────────────────────────────────

const categorySchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, "Falta el nombre.").max(60),
  group_key: z.enum(CATEGORY_GROUPS as unknown as [string, ...string[]]),
  cash_category: z.enum(EXPENSE_CASH_CATEGORIES as unknown as [string, ...string[]]),
  keywords: z.string().trim().max(1200).nullish(),
  active: z.boolean().default(true),
});

export async function saveCategory(input: z.input<typeof categorySchema>): Promise<ActionResult<{ category: AdminCategory }>> {
  const r = await adminContext(input?.id ? "update" : "create");
  if (!r.ok) return r;
  const { ctx } = r;
  const p = categorySchema.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Revisá los datos.", field: String(p.error.issues[0]?.path[0] ?? "") };
  const v = p.data;
  const row = { name: v.name, group_key: v.group_key, cash_category: v.cash_category, keywords: v.keywords || null, active: v.active };
  let q;
  if (v.id) q = ctx.admin.from("admin_categories").update(row).eq("id", v.id).eq("organization_id", ctx.orgId);
  else {
    const { count } = await ctx.admin.from("admin_categories").select("id", { count: "exact", head: true }).eq("organization_id", ctx.orgId);
    q = ctx.admin.from("admin_categories").insert({ ...row, organization_id: ctx.orgId, display_order: count ?? 0 });
  }
  const { data, error } = await q.select().single();
  if (error || !data) return dbFailure("saveCategory", error, "No se pudo guardar la etiqueta.");
  revalidateModule();
  return { ok: true, category: data as AdminCategory };
}

// ── Proveedores ──────────────────────────────────────────────────────────────

const supplierSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, "Falta el nombre.").max(160),
  cuit: z.string().trim().max(20).nullish(),
  default_category_id: z.string().uuid().nullish(),
  notes: z.string().trim().max(500).nullish(),
});

export async function saveSupplier(input: z.input<typeof supplierSchema>): Promise<ActionResult<{ supplier: AdminSupplier }>> {
  const r = await adminContext(input?.id ? "update" : "create");
  if (!r.ok) return r;
  const { ctx } = r;
  const p = supplierSchema.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Revisá los datos.", field: String(p.error.issues[0]?.path[0] ?? "") };
  const v = p.data;
  const cuit = v.cuit ? cleanCuit(v.cuit) : null;
  if (v.cuit && v.cuit.trim() && !isValidCuit(cuit)) return { ok: false, error: "Ese CUIT no es válido.", field: "cuit" };
  if (v.default_category_id) {
    const { data } = await ctx.admin.from("admin_categories").select("id").eq("id", v.default_category_id).eq("organization_id", ctx.orgId).maybeSingle();
    if (!data) return { ok: false, error: "Esa etiqueta ya no existe.", field: "default_category_id" };
  }
  const row = { name: v.name, cuit, default_category_id: v.default_category_id ?? null, notes: v.notes || null };
  const q = v.id
    ? ctx.admin.from("admin_suppliers").update(row).eq("id", v.id).eq("organization_id", ctx.orgId)
    : ctx.admin.from("admin_suppliers").insert({ ...row, organization_id: ctx.orgId });
  const { data, error } = await q.select().single();
  if (error || !data) return dbFailure("saveSupplier", error, "No se pudo guardar el proveedor.");
  revalidateModule();
  return { ok: true, supplier: data as AdminSupplier };
}

export async function deleteSupplier(id: string): Promise<ActionResult> {
  const r = await adminContext("delete");
  if (!r.ok) return r;
  const { ctx } = r;
  if (!isUuid(id)) return { ok: false, error: "Proveedor inválido." };
  // Sus gastos y comprobantes quedan (la base les saca el proveedor).
  const { error } = await ctx.admin.from("admin_suppliers").delete().eq("id", id).eq("organization_id", ctx.orgId);
  if (error) return dbFailure("deleteSupplier", error, "No se pudo borrar el proveedor.");
  revalidateModule();
  return { ok: true };
}

// ── Gastos ───────────────────────────────────────────────────────────────────

const expenseSchema = z.object({
  account_id: z.string().uuid("Elegí de qué cuenta salió."),
  amount: z.coerce.number().positive("El importe tiene que ser mayor a 0.").max(1e11),
  paid_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida."),
  category_id: z.string().uuid().nullish(),
  supplier_id: z.string().uuid().nullish(),
  supplier_name: z.string().trim().max(160).nullish(),
  description: z.string().trim().max(300).nullish(),
  unit_id: z.string().uuid().nullish(),
  billable_to: z.enum(["apartcba", "owner"]).default("apartcba"),
});

export type ExpenseFormInput = z.input<typeof expenseSchema>;

/** Carga un gasto: un egreso de Caja con su rubro y su proveedor. */
export async function createExpense(input: ExpenseFormInput): Promise<ActionResult<{ movementId: string; accountId: string }>> {
  const r = await adminContext("create");
  if (!r.ok) return r;
  const { ctx } = r;
  const p = expenseSchema.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Revisá los datos.", field: String(p.error.issues[0]?.path[0] ?? "") };
  const v = p.data;
  if (v.paid_on > ctx.today) return { ok: false, error: "La fecha no puede ser futura.", field: "paid_on" };

  let category: AdminCategory | null = null;
  if (v.category_id) {
    category = (await loadCategories(ctx)).find((c) => c.id === v.category_id) ?? null;
    if (!category) return { ok: false, error: "Esa etiqueta ya no existe.", field: "category_id" };
    if (kindOf(category) !== "gasto") return { ok: false, error: "Ésa es una etiqueta de ingreso: elegí una de gasto.", field: "category_id" };
  }
  const sup = await resolveSupplier(ctx, { supplierId: v.supplier_id ?? null, name: v.supplier_name ?? null, categoryId: category?.id ?? null });
  if (!sup.ok) return sup;
  const ins = await insertExpenseMovement(ctx, {
    accountId: v.account_id,
    amount: v.amount,
    paidOn: v.paid_on,
    category,
    supplierId: sup.supplier?.id ?? null,
    description: v.description || [sup.supplier?.name, category?.name].filter(Boolean).join(" · ") || null,
    unitId: v.unit_id ?? null,
    billableTo: v.billable_to,
  });
  if (!ins.ok) return ins;
  // Con etiqueta elegida queda anotado quién la eligió; sin ella, la pone Tex después de responder.
  if (category) await recordChosenLabel(ctx, ins.movement.id);
  else labelSoon(ctx.orgId, [ins.movement.id], { userId: ctx.userId, name: ctx.actorName });
  for (const path of expensePaths(ins.account.id, v.billable_to)) revalidatePath(path);
  revalidateModule();
  return { ok: true, movementId: ins.movement.id, accountId: ins.account.id };
}

const metaSchema = z.object({
  movement_id: z.string().uuid(),
  category_id: z.string().uuid().nullable(),
  supplier_id: z.string().uuid().nullish(),
  supplier_name: z.string().trim().max(160).nullish(),
});

/**
 * Le pone rubro y proveedor a un gasto que ya está en Caja. La categoría de
 * Caja acompaña al rubro (Caja y Administración no pueden decir cosas
 * distintas); el importe, la fecha y la cuenta no se tocan desde acá.
 */
export async function setExpenseMeta(input: z.input<typeof metaSchema>): Promise<ActionResult> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  const { ctx } = r;
  const p = metaSchema.safeParse(input);
  if (!p.success) return { ok: false, error: "Datos inválidos." };
  const v = p.data;
  const { data: mv } = await ctx.admin.from("cash_movements").select("id, account_id, direction, category, ref_type, billable_to").eq("id", v.movement_id).eq("organization_id", ctx.orgId).maybeSingle();
  const movement = mv as { id: string; account_id: string; direction: string; category: string; ref_type: string | null; billable_to: string } | null;
  if (!movement || movement.direction !== "out") return { ok: false, error: "No encontramos ese gasto." };
  if (!(EXPENSE_CASH_CATEGORIES as readonly string[]).includes(movement.category)) return { ok: false, error: "Ese movimiento no es un gasto (es una transferencia o una liquidación)." };

  let category: AdminCategory | null = null;
  if (v.category_id) {
    category = (await loadCategories(ctx)).find((c) => c.id === v.category_id) ?? null;
    if (!category) return { ok: false, error: "Esa etiqueta ya no existe." };
    if (kindOf(category) !== "gasto") return { ok: false, error: "Ésa es una etiqueta de ingreso: elegí una de gasto." };
  }
  const patch: Record<string, unknown> = { admin_category_id: category?.id ?? null };
  if (v.supplier_id !== undefined || v.supplier_name !== undefined) {
    const sup = await resolveSupplier(ctx, { supplierId: v.supplier_id ?? null, name: v.supplier_name ?? null, categoryId: category?.id ?? null });
    if (!sup.ok) return sup;
    patch.supplier_id = sup.supplier?.id ?? null;
  }
  // Los gastos que maneja otro módulo conservan su categoría de Caja.
  if (category && !movement.ref_type) patch.category = category.cash_category;
  const { error } = await ctx.admin.from("cash_movements").update(patch).eq("id", movement.id).eq("organization_id", ctx.orgId);
  if (error) return dbFailure("setExpenseMeta", error, "No se pudo guardar la etiqueta.");
  // La persona manda: Tex no la vuelve a tocar (y aprende de ella).
  if (category) await recordChosenLabel(ctx, movement.id);
  else await ctx.admin.from("admin_movement_labels").delete().eq("movement_id", movement.id).eq("organization_id", ctx.orgId);
  for (const path of expensePaths(movement.account_id, movement.billable_to)) revalidatePath(path);
  revalidateModule();
  return { ok: true };
}

export type CategoryProposal = { movementId: string; description: string | null; amount: number; currency: string; ymd: string; categoryId: string; keyword: string; confidence: "alta" | "media" };

/** Propone un rubro para los gastos del mes que no tienen, mirando la descripción. No guarda nada. */
export async function proposeCategories(month: string): Promise<ActionResult<{ proposals: CategoryProposal[]; without: number }>> {
  const r = await adminContext("view");
  if (!r.ok) return r;
  const { ctx } = r;
  if (!isMonthKey(month)) return { ok: false, error: "Mes inválido." };
  const [categories, suppliers] = await Promise.all([loadCategories(ctx), loadSuppliers(ctx)]);
  const rows = (await loadExpenses(ctx, monthRangeIso(month, ctx.tz), { categories, suppliers })).filter((e) => !e.category_id);
  // Un gasto lleva etiqueta de gasto (las de ingreso son para lo que entra).
  const active = categories.filter((c) => c.active && kindOf(c) === "gasto");
  const proposals: CategoryProposal[] = [];
  for (const e of rows) {
    const s = suggestCategory(e.description, active);
    if (s) proposals.push({ movementId: e.id, description: e.description, amount: e.amount, currency: e.currency, ymd: e.ymd, categoryId: s.categoryId, keyword: s.keyword, confidence: s.confidence });
  }
  return { ok: true, proposals, without: rows.length };
}

const applySchema = z.array(z.object({ movementId: z.string().uuid(), categoryId: z.string().uuid() })).min(1).max(500);

/** Aplica los rubros que la persona aceptó. */
export async function applyCategories(input: z.input<typeof applySchema>): Promise<ActionResult<{ updated: number }>> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  const { ctx } = r;
  const p = applySchema.safeParse(input);
  if (!p.success) return { ok: false, error: "No hay nada para aplicar." };
  const byId = new Map((await loadCategories(ctx)).map((c) => [c.id, c]));
  let updated = 0;
  for (const item of p.data) {
    const category = byId.get(item.categoryId);
    if (!category || kindOf(category) !== "gasto") continue;
    const { data: mv } = await ctx.admin.from("cash_movements").select("id, ref_type, direction").eq("id", item.movementId).eq("organization_id", ctx.orgId).maybeSingle();
    const movement = mv as { id: string; ref_type: string | null; direction: string } | null;
    if (!movement || movement.direction !== "out") continue;
    const { error } = await ctx.admin
      .from("cash_movements")
      .update({ admin_category_id: category.id, ...(movement.ref_type ? {} : { category: category.cash_category }) })
      .eq("id", movement.id)
      .eq("organization_id", ctx.orgId);
    if (!error) {
      updated++;
      await recordChosenLabel(ctx, movement.id);
    }
  }
  revalidatePath("/dashboard/caja");
  revalidateModule();
  return { ok: true, updated };
}

/** Borra un gasto. Usa la misma acción que Caja (deja el rastro de quién y cuándo). */
export async function deleteExpense(movementId: string): Promise<ActionResult> {
  const r = await adminContext("delete");
  if (!r.ok) return r;
  if (!isUuid(movementId)) return { ok: false, error: "Gasto inválido." };
  try {
    await deleteMovement({ id: movementId });
  } catch (e) {
    // Mensajes en castellano de Caja (movimiento de Alquileres, liquidación cerrada…).
    return { ok: false, error: e instanceof Error && !/NEXT_/.test(e.message) ? e.message.slice(0, 300) : "No se pudo borrar el gasto." };
  }
  revalidateModule();
  return { ok: true };
}
