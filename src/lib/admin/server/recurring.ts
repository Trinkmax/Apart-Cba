import "server-only";
import { ymdInTz } from "@/lib/dates";
import { EXPENSE_CASH_CATEGORIES, kindOf } from "../categories";
import { addMonths, monthLabel } from "../periods";
import { periodStatus, type RecurringItem, type RecurringKind, type RecurringPayment, type RecurringPaymentKind } from "../finance/recurring";
import { num } from "../types";
import type { AdminCategory } from "../types";
import { dbFailure, isUuid, logAdminError, type ActionResult, type AdminCtx } from "./access";
import { insertExpenseMovement, resolveSupplier } from "./ledger";
import { loadLabels } from "./labels";

/**
 * Gastos fijos y sueldos (migración 088): leer, pagar, unir un pago que ya
 * estaba en Caja y marcar «este mes no corresponde». Lo pagado SIEMPRE es un
 * movimiento de Caja (mismas reglas que cualquier gasto); acá sólo se anota de
 * qué mes es. Todo filtra por organización: lo llaman actions que ya pasaron
 * por `financeContext`.
 */

type RecurringRow = Omit<RecurringItem, "amount" | "hourly_rate"> & { amount: number | string | null; hourly_rate: number | string | null };

const toItem = (r: RecurringRow): RecurringItem => ({
  ...r,
  amount: r.amount === null ? null : num(r.amount),
  hourly_rate: r.hourly_rate === null ? null : num(r.hourly_rate),
});

export async function loadRecurring(ctx: AdminCtx, opts: { kind?: RecurringKind } = {}): Promise<RecurringItem[]> {
  let q = ctx.admin.from("admin_recurring").select("*").eq("organization_id", ctx.orgId);
  if (opts.kind) q = q.eq("kind", opts.kind);
  const { data, error } = await q.order("kind").order("name");
  if (error) {
    logAdminError("loadRecurring", error);
    return [];
  }
  return ((data ?? []) as RecurringRow[]).map(toItem);
}

type PaymentRow = {
  id: string;
  recurring_id: string;
  period: string;
  kind: RecurringPaymentKind;
  movement_id: string | null;
  hours: number | string | null;
  note: string | null;
  movement: { amount: number | string; occurred_at: string; account: { name: string } | null } | null;
};

/** Los pagos de un rango de meses (YYYY-MM, inclusive), con lo que dice Caja de cada uno. */
export async function loadRecurringPayments(ctx: AdminCtx, fromMonth: string, toMonth: string): Promise<RecurringPayment[]> {
  const { data, error } = await ctx.admin
    .from("admin_recurring_payments")
    .select("id, recurring_id, period, kind, movement_id, hours, note, movement:cash_movements(amount, occurred_at, account:cash_accounts(name))")
    .eq("organization_id", ctx.orgId)
    .gte("period", `${fromMonth}-01`)
    .lte("period", `${toMonth}-01`)
    .limit(5000);
  if (error) {
    logAdminError("loadRecurringPayments", error);
    return [];
  }
  return ((data ?? []) as unknown as PaymentRow[]).map((p) => ({
    id: p.id,
    recurring_id: p.recurring_id,
    period: p.period.slice(0, 7),
    kind: p.kind,
    movement_id: p.movement_id,
    amount: p.movement ? num(p.movement.amount) : 0,
    paid_on: p.movement ? ymdInTz(new Date(p.movement.occurred_at), ctx.tz) : null,
    account_name: p.movement?.account?.name?.trim() ?? null,
    hours: p.hours === null ? null : num(p.hours),
    note: p.note,
  }));
}

const KIND_SUFFIX: Record<Exclude<RecurringPaymentKind, "omitido">, string> = {
  pago: "",
  adelanto: " (adelanto)",
  aguinaldo: " (aguinaldo)",
  extra: " (extra)",
};

/** La etiqueta con la que se paga: la del fijo o, si no tiene, la de siempre para su tipo. */
async function labelFor(ctx: AdminCtx, r: RecurringItem, kind: RecurringPaymentKind): Promise<AdminCategory | null> {
  const labels = (await loadLabels(ctx)).filter((l) => l.active);
  if (kind === "aguinaldo" || kind === "extra") {
    const bonus = labels.find((l) => l.name === "Bonos y premios");
    if (r.kind === "sueldo" && bonus) return bonus;
  }
  return labels.find((l) => l.id === r.category_id) ?? labels.find((l) => l.name === (r.kind === "sueldo" ? "Sueldos" : "Varios")) ?? null;
}

async function getItem(ctx: AdminCtx, id: string): Promise<RecurringItem | null> {
  if (!isUuid(id)) return null;
  const { data } = await ctx.admin.from("admin_recurring").select("*").eq("id", id).eq("organization_id", ctx.orgId).maybeSingle();
  return data ? toItem(data as RecurringRow) : null;
}

export type PayInput = {
  recurringId: string;
  period: string;
  kind: Exclude<RecurringPaymentKind, "omitido">;
  amount: number;
  accountId: string;
  paidOn: string;
  hours?: number | null;
  note?: string | null;
};

/** Paga un mes: crea el gasto en Caja con su etiqueta y lo ata al mes. Si atarlo falla, el gasto se borra. */
export async function payRecurring(ctx: AdminCtx, input: PayInput): Promise<ActionResult<{ movementId: string; accountId: string }>> {
  const r = await getItem(ctx, input.recurringId);
  if (!r) return { ok: false, error: "Ese gasto fijo ya no existe." };
  if (input.paidOn > ctx.today) return { ok: false, error: "La fecha del pago no puede ser futura.", field: "paid_on" };
  // El estado del mes se vuelve a leer acá (otra persona, u otra pestaña, o una
  // tarjeta de Tex de hace un rato, pudo haberlo pagado): un mes pagado no se paga dos veces.
  if (input.kind === "pago") {
    const { data: rows, error: readErr } = await ctx.admin
      .from("admin_recurring_payments")
      .select("id, recurring_id, period, kind, movement_id, hours, note, movement:cash_movements(amount, occurred_at)")
      .eq("organization_id", ctx.orgId)
      .eq("recurring_id", r.id)
      .gte("period", `${addMonths(input.period, -3)}-01`)
      .lte("period", `${input.period}-01`);
    if (readErr) return dbFailure("payRecurring.read", readErr, "No se pudo revisar si ese mes ya estaba pagado. Probá de nuevo.");
    const current: RecurringPayment[] = ((rows ?? []) as unknown as Array<PaymentRow>).map((p) => ({
      id: p.id,
      recurring_id: p.recurring_id,
      period: p.period.slice(0, 7),
      kind: p.kind,
      movement_id: p.movement_id,
      amount: p.movement ? num(p.movement.amount) : 0,
      paid_on: null,
      account_name: null,
      hours: p.hours === null ? null : num(p.hours),
      note: p.note,
    }));
    const st = periodStatus(r, input.period, current, ctx.today);
    if (st.state === "pagado") return { ok: false, error: `${r.name} de ${monthLabel(input.period)} ya figura pagado.` };
    if (st.state === "omitido") return { ok: false, error: `${r.name} de ${monthLabel(input.period)} está marcado como «no corresponde». Volvé a contarlo antes de pagarlo.` };
  }
  const { data: acc } = await ctx.admin.from("cash_accounts").select("currency").eq("id", input.accountId).eq("organization_id", ctx.orgId).maybeSingle();
  const accountCurrency = (acc as { currency: string } | null)?.currency;
  if (accountCurrency && accountCurrency !== r.currency) {
    return { ok: false, error: `Este pago es en ${r.currency} y esa cuenta es en ${accountCurrency}. Elegí una cuenta en ${r.currency}.`, field: "account_id" };
  }
  const label = await labelFor(ctx, r, input.kind);
  const hoursText = input.hours ? ` · ${input.hours.toLocaleString("es-AR")} h` : "";
  const description = `${r.name} · ${monthLabel(input.period)}${KIND_SUFFIX[input.kind]}${hoursText}`;
  const ins = await insertExpenseMovement(ctx, {
    accountId: input.accountId,
    amount: input.amount,
    paidOn: input.paidOn,
    category: label,
    supplierId: r.supplier_id,
    description: input.note?.trim() ? `${description} · ${input.note.trim()}` : description,
    billableTo: "apartcba",
  });
  if (!ins.ok) return ins;
  const { error } = await ctx.admin.from("admin_recurring_payments").insert({
    organization_id: ctx.orgId,
    recurring_id: r.id,
    period: `${input.period}-01`,
    kind: input.kind,
    movement_id: ins.movement.id,
    hours: input.hours ?? null,
    note: input.note?.trim() || null,
    created_by: ctx.userId,
  });
  if (error) {
    await ctx.admin.from("cash_movements").delete().eq("id", ins.movement.id).eq("organization_id", ctx.orgId);
    return dbFailure("payRecurring.link", error, "No se pudo registrar el pago. No quedó nada cargado: probá de nuevo.");
  }
  if (label) {
    await ctx.admin
      .from("admin_movement_labels")
      .upsert({ movement_id: ins.movement.id, organization_id: ctx.orgId, status: "etiquetado", source: "fijo", confidence: "alta", reason: `Pago de «${r.name}».`, options: [] }, { onConflict: "movement_id" });
  }
  return { ok: true, movementId: ins.movement.id, accountId: ins.account.id };
}

/** «Ya está en Caja»: ata un gasto que alguien cargó a mano al mes del fijo. */
export async function linkRecurring(ctx: AdminCtx, input: { recurringId: string; period: string; movementId: string; kind: Exclude<RecurringPaymentKind, "omitido"> }): Promise<ActionResult> {
  const r = await getItem(ctx, input.recurringId);
  if (!r) return { ok: false, error: "Ese gasto fijo ya no existe." };
  if (!isUuid(input.movementId)) return { ok: false, error: "Movimiento inválido." };
  const { data: mv } = await ctx.admin.from("cash_movements").select("id, direction, currency, admin_category_id, ref_type, category, billable_to").eq("id", input.movementId).eq("organization_id", ctx.orgId).maybeSingle();
  const m = mv as { id: string; direction: string; currency: string; admin_category_id: string | null; ref_type: string | null; category: string; billable_to: string } | null;
  if (!m || m.direction !== "out" || !(EXPENSE_CASH_CATEGORIES as readonly string[]).includes(m.category)) return { ok: false, error: "No encontramos ese gasto en Caja." };
  if (m.currency !== r.currency) return { ok: false, error: `Ese gasto es en ${m.currency} y el fijo en ${r.currency}.` };
  const { error } = await ctx.admin.from("admin_recurring_payments").insert({
    organization_id: ctx.orgId,
    recurring_id: r.id,
    period: `${input.period}-01`,
    kind: input.kind,
    movement_id: m.id,
    created_by: ctx.userId,
  });
  if (error) {
    if (/admin_recurring_payments_movement_key|duplicate key/.test(error.message)) return { ok: false, error: "Ese gasto ya es el pago de otro mes o de otro fijo." };
    return dbFailure("linkRecurring", error, "No se pudo unir el pago.");
  }
  // Si nadie le eligió etiqueta a mano, toma la del fijo.
  const { data: lab } = await ctx.admin.from("admin_movement_labels").select("source").eq("movement_id", m.id).maybeSingle();
  const byPerson = (lab as { source: string | null } | null)?.source === "persona";
  const label = await labelFor(ctx, r, input.kind);
  if (label && !byPerson) {
    const patch: Record<string, unknown> = { admin_category_id: label.id };
    // La categoría de Caja acompaña sólo en un gasto propio común (nunca una transferencia ni una liquidación).
    if (!m.ref_type && m.billable_to === "apartcba" && (EXPENSE_CASH_CATEGORIES as readonly string[]).includes(m.category)) patch.category = label.cash_category;
    await ctx.admin.from("cash_movements").update(patch).eq("id", m.id).eq("organization_id", ctx.orgId);
    await ctx.admin
      .from("admin_movement_labels")
      .upsert({ movement_id: m.id, organization_id: ctx.orgId, status: "etiquetado", source: "fijo", confidence: "alta", reason: `Pago de «${r.name}».`, question: null, options: [] }, { onConflict: "movement_id" });
  }
  return { ok: true };
}

/** «Este mes no corresponde» (y deshacerlo). */
export async function setSkipped(ctx: AdminCtx, recurringId: string, period: string, skipped: boolean): Promise<ActionResult> {
  const r = await getItem(ctx, recurringId);
  if (!r) return { ok: false, error: "Ese gasto fijo ya no existe." };
  if (skipped) {
    const { error } = await ctx.admin.from("admin_recurring_payments").insert({ organization_id: ctx.orgId, recurring_id: r.id, period: `${period}-01`, kind: "omitido", movement_id: null, created_by: ctx.userId });
    if (error && !/duplicate key|admin_recurring_payments_skip_key/.test(error.message)) return dbFailure("setSkipped", error, "No se pudo guardar.");
  } else {
    const { error } = await ctx.admin.from("admin_recurring_payments").delete().eq("organization_id", ctx.orgId).eq("recurring_id", r.id).eq("period", `${period}-01`).eq("kind", "omitido");
    if (error) return dbFailure("setSkipped.undo", error, "No se pudo guardar.");
  }
  return { ok: true };
}

/** Desata un pago (el gasto queda en Caja; el mes vuelve a quedar por pagar). */
export async function unlinkPayment(ctx: AdminCtx, paymentId: string): Promise<ActionResult> {
  if (!isUuid(paymentId)) return { ok: false, error: "Pago inválido." };
  const { error } = await ctx.admin.from("admin_recurring_payments").delete().eq("id", paymentId).eq("organization_id", ctx.orgId);
  if (error) return dbFailure("unlinkPayment", error, "No se pudo desatar el pago.");
  return { ok: true };
}

export type RecurringInput = {
  id?: string;
  kind: RecurringKind;
  name: string;
  categoryId: string | null;
  payMode: "fijo" | "variable" | "por_hora";
  amount: number | null;
  hourlyRate: number | null;
  currency: string;
  dueDay: number | null;
  accountId: string | null;
  supplierName: string | null;
  memberUserId: string | null;
  roleLabel: string | null;
  aguinaldo: boolean;
  matchWords: string | null;
  startsOn: string;
  notes: string | null;
};

export async function saveRecurring(ctx: AdminCtx, v: RecurringInput): Promise<ActionResult<{ id: string }>> {
  if (v.categoryId) {
    const label = (await loadLabels(ctx)).find((l) => l.id === v.categoryId);
    if (!label) return { ok: false, error: "Esa etiqueta ya no existe.", field: "category_id" };
    if (kindOf(label) !== "gasto") return { ok: false, error: "Un gasto fijo lleva una etiqueta de gasto.", field: "category_id" };
  }
  if (v.accountId) {
    const { data } = await ctx.admin.from("cash_accounts").select("currency").eq("id", v.accountId).eq("organization_id", ctx.orgId).maybeSingle();
    if (!data) return { ok: false, error: "Esa cuenta ya no existe.", field: "account_id" };
    if ((data as { currency: string }).currency !== v.currency) return { ok: false, error: "La cuenta tiene que ser de la misma moneda.", field: "account_id" };
  }
  if (v.memberUserId) {
    const { data } = await ctx.admin.from("organization_members").select("user_id").eq("organization_id", ctx.orgId).eq("user_id", v.memberUserId).maybeSingle();
    if (!data) return { ok: false, error: "Esa persona no es del equipo.", field: "member_user_id" };
  }
  let supplierId: string | null = null;
  if (v.kind === "fijo" && v.supplierName?.trim()) {
    const sup = await resolveSupplier(ctx, { name: v.supplierName, categoryId: v.categoryId });
    if (!sup.ok) return sup;
    supplierId = sup.supplier?.id ?? null;
  }
  const row = {
    kind: v.kind,
    name: v.name,
    category_id: v.categoryId,
    pay_mode: v.payMode,
    amount: v.payMode === "por_hora" ? null : v.amount,
    hourly_rate: v.payMode === "por_hora" ? v.hourlyRate : null,
    currency: v.currency,
    due_day: v.dueDay,
    account_id: v.accountId,
    ...(v.kind === "fijo" ? { supplier_id: supplierId } : {}),
    member_user_id: v.kind === "sueldo" ? v.memberUserId : null,
    role_label: v.kind === "sueldo" ? v.roleLabel : null,
    aguinaldo: v.kind === "sueldo" ? v.aguinaldo : false,
    match_words: v.matchWords,
    starts_on: `${v.startsOn}-01`,
    notes: v.notes,
  };
  if (v.id) {
    const { data, error } = await ctx.admin.from("admin_recurring").update(row).eq("id", v.id).eq("organization_id", ctx.orgId).select("id").maybeSingle();
    if (error || !data) return dbFailure("saveRecurring.update", error, "No se pudo guardar.");
    return { ok: true, id: (data as { id: string }).id };
  }
  const { data, error } = await ctx.admin.from("admin_recurring").insert({ ...row, organization_id: ctx.orgId, created_by: ctx.userId, active: true }).select("id").single();
  if (error || !data) return dbFailure("saveRecurring.insert", error, "No se pudo guardar.");
  return { ok: true, id: (data as { id: string }).id };
}

/**
 * Dar de baja DESDE un mes: ese mes y los siguientes ya no corren (los
 * anteriores quedan como estaban). Si nunca se pagó nada, se borra.
 */
export async function endRecurring(ctx: AdminCtx, id: string, fromMonth: string): Promise<ActionResult<{ deleted: boolean }>> {
  const r = await getItem(ctx, id);
  if (!r) return { ok: false, error: "Ese gasto fijo ya no existe." };
  const { count, error: countErr } = await ctx.admin.from("admin_recurring_payments").select("id", { count: "exact", head: true }).eq("organization_id", ctx.orgId).eq("recurring_id", r.id);
  // Si no se pudo contar, no se borra nada (borrar se lleva todos los meses atados).
  if (countErr || count === null) return dbFailure("endRecurring.count", countErr, "No se pudo dar de baja. Probá de nuevo.");
  if (count === 0) {
    const { error } = await ctx.admin.from("admin_recurring").delete().eq("id", r.id).eq("organization_id", ctx.orgId);
    if (error) return dbFailure("endRecurring.delete", error, "No se pudo borrar.");
    return { ok: true, deleted: true };
  }
  const lastMonth = addMonths(fromMonth, -1);
  // Arrancó ese mismo mes: queda apagado (sólo se ve donde tiene pagos).
  const patch = lastMonth < r.starts_on.slice(0, 7) ? { active: false, ends_on: r.starts_on } : { ends_on: `${lastMonth}-01` };
  const { error } = await ctx.admin.from("admin_recurring").update(patch).eq("id", r.id).eq("organization_id", ctx.orgId);
  if (error) return dbFailure("endRecurring", error, "No se pudo dar de baja.");
  return { ok: true, deleted: false };
}
