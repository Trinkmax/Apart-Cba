import "server-only";
import { zonedTimeToUtc } from "@/lib/dates";
import { pickChargeOwner, type UnitOwnerLite } from "@/lib/settlements/charge-owner";
import type { CashAccount, CashMovement } from "@/lib/types/database";
import { cleanCuit } from "../cuit";
import type { AdminCategory, AdminEntity, AdminSupplier, ExpenseCashCategory } from "../types";
import { dbFailure, isUuid, type ActionError, type AdminCtx } from "./access";
import { loadLabels } from "./labels";

/**
 * Lo que el módulo escribe en Caja. Caja sigue siendo el libro de la plata:
 * un gasto es un `cash_movements` de salida, igual que el del botón «Registrar
 * gasto», con dos datos más (rubro fino y proveedor). Nada del módulo guarda
 * importes por su cuenta.
 */

export type Lists = { entities: AdminEntity[]; categories: AdminCategory[]; suppliers: AdminSupplier[]; accounts: CashAccount[] };

export async function loadEntities(ctx: AdminCtx): Promise<AdminEntity[]> {
  const { data } = await ctx.admin
    .from("admin_entities")
    .select("*")
    .eq("organization_id", ctx.orgId)
    .order("is_primary", { ascending: false })
    .order("kind", { ascending: false })
    .order("name");
  return (data as AdminEntity[] | null) ?? [];
}

/** Las etiquetas (en la 084, «rubros»). Si la organización no tiene, se crean las del catálogo (ver labels.ts). */
export async function loadCategories(ctx: AdminCtx): Promise<AdminCategory[]> {
  return loadLabels(ctx);
}

export async function loadSuppliers(ctx: AdminCtx): Promise<AdminSupplier[]> {
  const out: AdminSupplier[] = [];
  for (let from = 0; from < 5000; from += 1000) {
    const { data } = await ctx.admin.from("admin_suppliers").select("*").eq("organization_id", ctx.orgId).order("name").range(from, from + 999);
    const rows = (data as AdminSupplier[] | null) ?? [];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

export async function loadAccounts(ctx: AdminCtx, opts: { includeInactive?: boolean } = {}): Promise<CashAccount[]> {
  let q = ctx.admin.from("cash_accounts").select("*").eq("organization_id", ctx.orgId);
  if (!opts.includeInactive) q = q.eq("active", true);
  const { data } = await q.order("display_order").order("name");
  return (data as CashAccount[] | null) ?? [];
}

/** Las unidades activas, para elegir a qué depto corresponde un gasto. */
export async function loadUnitOptions(ctx: AdminCtx): Promise<Array<{ id: string; code: string; name: string }>> {
  const { data } = await ctx.admin.from("units").select("id, code, name").eq("organization_id", ctx.orgId).eq("active", true).order("code");
  return (data as Array<{ id: string; code: string; name: string }> | null) ?? [];
}

export async function loadBalances(ctx: AdminCtx): Promise<Record<string, number>> {
  const { data } = await ctx.admin.rpc("get_account_balances", { p_org_id: ctx.orgId });
  const map: Record<string, number> = {};
  for (const r of (data ?? []) as Array<{ account_id: string; balance: number | string }>) map[r.account_id] = Number(r.balance);
  return map;
}

const fold = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9ñ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** El proveedor que ya existe para ese CUIT o ese nombre (o alguno de sus alias). */
export function matchSupplier(suppliers: readonly AdminSupplier[], cuit: string | null | undefined, name: string | null | undefined): AdminSupplier | null {
  const c = cleanCuit(cuit);
  if (c) {
    const byCuit = suppliers.find((s) => s.cuit === c);
    if (byCuit) return byCuit;
  }
  const n = fold(name);
  if (!n) return null;
  return suppliers.find((s) => fold(s.name) === n || (s.aliases ?? []).some((a) => fold(a) === n)) ?? null;
}

/**
 * Encuentra o crea el proveedor. Con CUIT, el CUIT manda (dos comercios pueden
 * llamarse igual); sin CUIT, el nombre. Si el proveedor no tenía rubro por
 * defecto, aprende el de este gasto.
 */
export async function resolveSupplier(
  ctx: AdminCtx,
  input: { supplierId?: string | null; name?: string | null; cuit?: string | null; categoryId?: string | null },
): Promise<{ ok: true; supplier: AdminSupplier | null } | ActionError> {
  if (input.supplierId) {
    if (!isUuid(input.supplierId)) return { ok: false, error: "Proveedor inválido." };
    const { data } = await ctx.admin.from("admin_suppliers").select("*").eq("id", input.supplierId).eq("organization_id", ctx.orgId).maybeSingle();
    if (!data) return { ok: false, error: "Ese proveedor ya no existe." };
    const supplier = data as AdminSupplier;
    if (!supplier.default_category_id && input.categoryId) {
      await ctx.admin.from("admin_suppliers").update({ default_category_id: input.categoryId }).eq("id", supplier.id).eq("organization_id", ctx.orgId);
    }
    return { ok: true, supplier };
  }
  const name = (input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  const cuit = cleanCuit(input.cuit);
  if (!name && !cuit) return { ok: true, supplier: null };

  const existing = matchSupplier(await loadSuppliers(ctx), cuit, name);
  if (existing) {
    const patch: Record<string, unknown> = {};
    if (!existing.cuit && cuit) patch.cuit = cuit;
    if (!existing.default_category_id && input.categoryId) patch.default_category_id = input.categoryId;
    if (Object.keys(patch).length) await ctx.admin.from("admin_suppliers").update(patch).eq("id", existing.id).eq("organization_id", ctx.orgId);
    return { ok: true, supplier: { ...existing, ...patch } as AdminSupplier };
  }
  const { data, error } = await ctx.admin
    .from("admin_suppliers")
    .insert({ organization_id: ctx.orgId, name: name || `CUIT ${cuit}`, cuit, default_category_id: input.categoryId ?? null })
    .select()
    .single();
  if (error) {
    // Otra pestaña lo creó recién: se lee el que quedó.
    if (cuit && /admin_suppliers_org_cuit_key/.test(error.message)) {
      const { data: again } = await ctx.admin.from("admin_suppliers").select("*").eq("organization_id", ctx.orgId).eq("cuit", cuit).maybeSingle();
      if (again) return { ok: true, supplier: again as AdminSupplier };
    }
    return dbFailure("resolveSupplier", error, "No se pudo guardar el proveedor.");
  }
  return { ok: true, supplier: data as AdminSupplier };
}

/** Mediodía local del día: una fecha sin hora nunca cambia de día al pasar a UTC. */
export function noonIso(ymd: string, tz: string): string {
  return zonedTimeToUtc(ymd, "12:00", tz).toISOString();
}

export type ExpenseInput = {
  accountId: string;
  amount: number;
  /** Día del pago (YYYY-MM-DD) o un instante exacto. */
  paidOn?: string | null;
  occurredAtIso?: string | null;
  category: AdminCategory | null;
  /** Si no hay rubro fino, la categoría de Caja a usar. */
  cashCategory?: ExpenseCashCategory;
  supplierId?: string | null;
  description: string | null;
  unitId?: string | null;
  billableTo?: "apartcba" | "owner";
};

/**
 * Inserta el egreso en Caja. Mismas reglas que `registerExpense`: la cuenta
 * tiene que ser de la organización y estar activa, la moneda sale de la
 * cuenta, y «a cargo del propietario» exige depto y resuelve a quién se le
 * descuenta en la liquidación.
 */
export async function insertExpenseMovement(ctx: AdminCtx, input: ExpenseInput): Promise<{ ok: true; movement: CashMovement; account: CashAccount } | ActionError> {
  if (!isUuid(input.accountId)) return { ok: false, error: "Elegí de qué cuenta salió la plata.", field: "account_id" };
  const amount = Math.round(Number(input.amount) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: "El importe tiene que ser mayor a 0.", field: "amount" };

  const { data: accountRow } = await ctx.admin.from("cash_accounts").select("*").eq("id", input.accountId).eq("organization_id", ctx.orgId).maybeSingle();
  const account = accountRow as CashAccount | null;
  if (!account) return { ok: false, error: "No encontramos esa cuenta de Caja.", field: "account_id" };
  if (!account.active) return { ok: false, error: "Esa cuenta de Caja está inactiva.", field: "account_id" };

  const unitId = input.unitId ?? null;
  const billableTo = input.billableTo ?? "apartcba";
  let ownerId: string | null = null;
  if (unitId) {
    if (!isUuid(unitId)) return { ok: false, error: "Depto inválido.", field: "unit_id" };
    const { data: unit } = await ctx.admin.from("units").select("id").eq("id", unitId).eq("organization_id", ctx.orgId).maybeSingle();
    if (!unit) return { ok: false, error: "No encontramos ese depto.", field: "unit_id" };
  }
  if (billableTo === "owner") {
    if (!unitId) return { ok: false, error: "Para descontárselo al propietario, elegí de qué depto es el gasto.", field: "unit_id" };
    const { data: owners } = await ctx.admin.from("unit_owners").select("owner_id, is_primary, ownership_pct").eq("unit_id", unitId);
    ownerId = pickChargeOwner((owners ?? []) as UnitOwnerLite[]);
    if (!ownerId) return { ok: false, error: "Ese depto no tiene propietario cargado: no hay a quién descontárselo.", field: "unit_id" };
  }

  const occurredAt = input.occurredAtIso ?? (input.paidOn ? noonIso(input.paidOn, ctx.tz) : new Date().toISOString());
  const { data, error } = await ctx.admin
    .from("cash_movements")
    .insert({
      organization_id: ctx.orgId,
      account_id: account.id,
      direction: "out",
      amount,
      currency: account.currency,
      category: input.category?.cash_category ?? input.cashCategory ?? "other",
      admin_category_id: input.category?.id ?? null,
      supplier_id: input.supplierId ?? null,
      unit_id: unitId,
      owner_id: ownerId,
      billable_to: billableTo,
      description: (input.description ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || input.category?.name || "Gasto",
      occurred_at: occurredAt,
      created_by: ctx.userId,
    })
    .select()
    .single();
  if (error) return dbFailure("insertExpenseMovement", error, "No se pudo registrar el gasto en Caja.");
  return { ok: true, movement: data as CashMovement, account };
}

/** Las pantallas que muestran un gasto: Caja, el inicio, Resultados y el módulo. */
export function expensePaths(accountId: string, billableTo?: string | null): string[] {
  const paths = [
    "/dashboard/caja",
    `/dashboard/caja/${accountId}`,
    "/dashboard",
    "/dashboard/resultados",
    "/dashboard/administracion",
    "/dashboard/administracion/gastos",
    "/dashboard/administracion/etiquetas",
    "/dashboard/administracion/finanzas",
  ];
  if (billableTo === "owner") paths.push("/dashboard/liquidaciones");
  return paths;
}
