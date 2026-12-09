"use server";

/**
 * Finanzas (migración 088): gastos fijos, sueldos y quién tiene acceso.
 *
 * Todo pasa por `financeContext()`: Administración (sesión + organización +
 * módulo + permiso del rol) MÁS estar anotado en `admin_finance_members`. Lo
 * pagado es un movimiento de Caja como cualquier gasto. Los errores se
 * devuelven, nunca se lanzan.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isMonthKey } from "@/lib/admin/periods";
import { canRemoveFinanceMember } from "@/lib/admin/finance/access";
import { ADMIN_BASE, FINANCE_BASE } from "@/lib/admin/nav";
import { dbFailure, isUuid, type ActionResult } from "@/lib/admin/server/access";
import { financeContext, loadFinanceMembers } from "@/lib/admin/server/finance";
import { expensePaths } from "@/lib/admin/server/ledger";
import { endRecurring, linkRecurring, payRecurring, saveRecurring, setSkipped, unlinkPayment } from "@/lib/admin/server/recurring";

const revalidateFinance = () => {
  revalidatePath(FINANCE_BASE, "layout");
  revalidatePath(ADMIN_BASE, "layout");
};

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida.");
const month = z.string().refine(isMonthKey, "Mes inválido.");

const recurringSchema = z
  .object({
    id: z.string().uuid().optional(),
    kind: z.enum(["fijo", "sueldo"]),
    name: z.string().trim().min(1, "Falta el nombre.").max(80, "Hasta 80 letras."),
    category_id: z.string().uuid().nullish(),
    pay_mode: z.enum(["fijo", "variable", "por_hora"]),
    amount: z.coerce.number().min(0).max(1e11).nullish(),
    hourly_rate: z.coerce.number().positive("El valor de la hora tiene que ser mayor a 0.").max(1e9).nullish(),
    currency: z.string().min(3).max(5).default("ARS"),
    due_day: z.coerce.number().int().min(1).max(31).nullish(),
    account_id: z.string().uuid().nullish(),
    supplier_name: z.string().trim().max(160).nullish(),
    member_user_id: z.string().uuid().nullish(),
    role_label: z.string().trim().max(60).nullish(),
    aguinaldo: z.boolean().default(false),
    match_words: z.string().trim().max(200).nullish(),
    starts_on: month,
    notes: z.string().trim().max(500).nullish(),
  })
  .superRefine((v, c) => {
    if (v.pay_mode === "por_hora" && !v.hourly_rate) c.addIssue({ code: "custom", message: "Falta el valor de la hora.", path: ["hourly_rate"] });
    if (v.pay_mode !== "por_hora" && !(v.amount && v.amount > 0)) c.addIssue({ code: "custom", message: v.pay_mode === "variable" ? "Poné un importe aproximado." : "Falta el importe.", path: ["amount"] });
  });

export async function saveRecurringItem(input: z.input<typeof recurringSchema>): Promise<ActionResult<{ id: string }>> {
  const r = await financeContext(input?.id ? "update" : "create");
  if (!r.ok) return r;
  const p = recurringSchema.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Revisá los datos.", field: String(p.error.issues[0]?.path[0] ?? "") };
  const v = p.data;
  const res = await saveRecurring(r.ctx, {
    id: v.id,
    kind: v.kind,
    name: v.name,
    categoryId: v.category_id ?? null,
    payMode: v.pay_mode,
    amount: v.amount ?? null,
    hourlyRate: v.hourly_rate ?? null,
    currency: v.currency,
    dueDay: v.due_day ?? null,
    accountId: v.account_id ?? null,
    supplierName: v.supplier_name ?? null,
    memberUserId: v.member_user_id ?? null,
    roleLabel: v.role_label ?? null,
    aguinaldo: v.aguinaldo,
    matchWords: v.match_words ?? null,
    startsOn: v.starts_on,
    notes: v.notes ?? null,
  });
  if (res.ok) revalidateFinance();
  return res;
}

const paySchema = z.object({
  recurring_id: z.string().uuid(),
  period: month,
  kind: z.enum(["pago", "adelanto", "aguinaldo", "extra"]).default("pago"),
  amount: z.coerce.number().positive("El importe tiene que ser mayor a 0.").max(1e11),
  account_id: z.string().uuid("Elegí de qué cuenta sale."),
  paid_on: ymd,
  hours: z.coerce.number().positive().max(744).nullish(),
  note: z.string().trim().max(200).nullish(),
});

/** Pagar un mes de un gasto fijo o de un sueldo: queda en Caja con su etiqueta, atado a ese mes. */
export async function payRecurringItem(input: z.input<typeof paySchema>): Promise<ActionResult<{ movementId: string }>> {
  const r = await financeContext("create");
  if (!r.ok) return r;
  const p = paySchema.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Revisá los datos.", field: String(p.error.issues[0]?.path[0] ?? "") };
  const v = p.data;
  const res = await payRecurring(r.ctx, { recurringId: v.recurring_id, period: v.period, kind: v.kind, amount: v.amount, accountId: v.account_id, paidOn: v.paid_on, hours: v.hours ?? null, note: v.note ?? null });
  if (!res.ok) return res;
  for (const path of expensePaths(res.accountId, "apartcba")) revalidatePath(path);
  revalidateFinance();
  return { ok: true, movementId: res.movementId };
}

const linkSchema = z.object({ recurring_id: z.string().uuid(), period: month, movement_id: z.string().uuid(), kind: z.enum(["pago", "adelanto", "aguinaldo", "extra"]).default("pago") });

/** «Ya está en Caja»: el pago lo cargó alguien a mano; se ata al mes. */
export async function linkRecurringPayment(input: z.input<typeof linkSchema>): Promise<ActionResult> {
  const r = await financeContext("update");
  if (!r.ok) return r;
  const p = linkSchema.safeParse(input);
  if (!p.success) return { ok: false, error: "Datos inválidos." };
  const res = await linkRecurring(r.ctx, { recurringId: p.data.recurring_id, period: p.data.period, movementId: p.data.movement_id, kind: p.data.kind });
  if (res.ok) {
    revalidateFinance();
    revalidatePath("/dashboard/caja");
  }
  return res;
}

export async function skipRecurringMonth(recurringId: string, period: string, skipped: boolean): Promise<ActionResult> {
  const r = await financeContext("update");
  if (!r.ok) return r;
  if (!isUuid(recurringId) || !isMonthKey(period)) return { ok: false, error: "Datos inválidos." };
  const res = await setSkipped(r.ctx, recurringId, period, skipped);
  if (res.ok) revalidateFinance();
  return res;
}

export async function unlinkRecurringPayment(paymentId: string): Promise<ActionResult> {
  const r = await financeContext("update");
  if (!r.ok) return r;
  const res = await unlinkPayment(r.ctx, paymentId);
  if (res.ok) revalidateFinance();
  return res;
}

/** Dar de baja DESDE un mes (ese mes ya no corre) o, si nunca se pagó, borrar. */
export async function endRecurringItem(id: string, fromMonth: string): Promise<ActionResult<{ deleted: boolean }>> {
  const r = await financeContext("delete");
  if (!r.ok) return r;
  if (!isUuid(id) || !isMonthKey(fromMonth)) return { ok: false, error: "Datos inválidos." };
  const res = await endRecurring(r.ctx, id, fromMonth);
  if (res.ok) revalidateFinance();
  return res;
}

const suggestionSchema = z.object({
  kind: z.enum(["fijo", "sueldo"]),
  name: z.string().trim().min(1).max(80),
  category_id: z.string().uuid().nullish(),
  amount: z.coerce.number().positive().max(1e11),
  currency: z.string().min(3).max(5),
  movements: z.array(z.object({ id: z.string().uuid(), period: month })).max(60),
});

/**
 * «Agregar como fijo» desde lo que Tex vio repetirse: crea el fijo desde el
 * primer mes en que apareció y ata esos pagos a sus meses, así la historia
 * queda bien sin cargar nada de nuevo.
 */
export async function createRecurringFromSuggestion(input: z.input<typeof suggestionSchema>): Promise<ActionResult<{ id: string; linked: number }>> {
  const r = await financeContext("create");
  if (!r.ok) return r;
  const p = suggestionSchema.safeParse(input);
  if (!p.success) return { ok: false, error: "Datos inválidos." };
  const v = p.data;
  const first = [...v.movements].sort((a, b) => a.period.localeCompare(b.period))[0]?.period ?? r.ctx.today.slice(0, 7);
  const created = await saveRecurring(r.ctx, {
    kind: v.kind,
    name: v.name,
    categoryId: v.category_id ?? null,
    payMode: "fijo",
    amount: v.amount,
    hourlyRate: null,
    currency: v.currency,
    dueDay: null,
    accountId: null,
    supplierName: null,
    memberUserId: null,
    roleLabel: null,
    aguinaldo: false,
    matchWords: null,
    startsOn: first,
    notes: null,
  });
  if (!created.ok) return created;
  let linked = 0;
  const seen = new Set<string>();
  for (const m of v.movements) {
    if (seen.has(m.period)) continue;
    const res = await linkRecurring(r.ctx, { recurringId: created.id, period: m.period, movementId: m.id, kind: "pago" });
    if (res.ok) {
      linked++;
      seen.add(m.period);
    }
  }
  revalidateFinance();
  return { ok: true, id: created.id, linked };
}

// ── Quién ve Finanzas ────────────────────────────────────────────────────────

/** Darle acceso a Finanzas a alguien del equipo. Lo hace sólo quien ya tiene acceso y es administrador. */
export async function grantFinanceAccess(userId: string): Promise<ActionResult> {
  const r = await financeContext("update");
  if (!r.ok) return r;
  const { ctx } = r;
  if (!ctx.isOwner) return { ok: false, error: "El acceso a Finanzas lo da un administrador con acceso." };
  if (!isUuid(userId)) return { ok: false, error: "Persona inválida." };
  const { data: member } = await ctx.admin.from("organization_members").select("user_id, role, active").eq("organization_id", ctx.orgId).eq("user_id", userId).maybeSingle();
  const m = member as { role: string; active: boolean } | null;
  if (!m || !m.active) return { ok: false, error: "Esa persona no es del equipo." };
  if (m.role === "owner_view") return { ok: false, error: "Un propietario no puede ver Finanzas." };
  const { error } = await ctx.admin.from("admin_finance_members").upsert({ organization_id: ctx.orgId, user_id: userId, granted_by: ctx.userId }, { onConflict: "organization_id,user_id" });
  if (error) return dbFailure("grantFinanceAccess", error, "No se pudo dar el acceso.");
  console.log(JSON.stringify({ tag: "finance_access", org: ctx.orgId, user: userId, by: ctx.userId, granted: true }));
  revalidatePath("/dashboard", "layout");
  return { ok: true };
}

export async function revokeFinanceAccess(userId: string): Promise<ActionResult> {
  const r = await financeContext("update");
  if (!r.ok) return r;
  const { ctx } = r;
  if (!ctx.isOwner) return { ok: false, error: "El acceso a Finanzas lo saca un administrador con acceso." };
  if (!isUuid(userId)) return { ok: false, error: "Persona inválida." };
  const members = await loadFinanceMembers(ctx.orgId);
  const can = canRemoveFinanceMember(members, userId);
  if (!can.ok) return can;
  const { error } = await ctx.admin.from("admin_finance_members").delete().eq("organization_id", ctx.orgId).eq("user_id", userId);
  if (error) return dbFailure("revokeFinanceAccess", error, "No se pudo sacar el acceso.");
  // Dos personas sacando accesos a la vez: la lista nunca queda vacía (vacía la vería cualquier admin).
  const { count } = await ctx.admin.from("admin_finance_members").select("user_id", { count: "exact", head: true }).eq("organization_id", ctx.orgId);
  if (!count) {
    await ctx.admin.from("admin_finance_members").upsert({ organization_id: ctx.orgId, user_id: userId, granted_by: ctx.userId }, { onConflict: "organization_id,user_id" });
    return { ok: false, error: "Tiene que quedar al menos una persona con acceso a Finanzas." };
  }
  console.log(JSON.stringify({ tag: "finance_access", org: ctx.orgId, user: userId, by: ctx.userId, granted: false }));
  revalidatePath("/dashboard", "layout");
  return { ok: true };
}
