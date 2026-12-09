import "server-only";
import { cache } from "react";
import { ymdInTz } from "@/lib/dates";
import { DEFAULT_COMMISSION_BASE } from "@/lib/finance/booking-economics";
import { loadReconcileInput } from "@/lib/finance/results-loader";
import { reconcileMonth, type ReconcileOrgInput } from "@/lib/finance/results-reconciliation";
import { createAdminClient } from "@/lib/supabase/server";
import { EXPENSE_CASH_CATEGORIES, INCOME_CASH_CATEGORIES, kindOf, natureOf } from "../categories";
import { biggestChanges, breakEven, buildPnl, trendPoint, type BookingIncome, type BreakEven, type LabelChange, type Pnl, type PnlLabel, type PnlMovement, type TrendPoint } from "../finance/pnl";
import { monthTotals, periodStatus, type MonthTotals, type PeriodStatus, type RecurringItem, type RecurringPayment } from "../finance/recurring";
import { addMonths, lastMonths, monthRangeIso } from "../periods";
import type { AdminCategory } from "../types";
import { num } from "../types";
import { logAdminError, type AdminCtx } from "./access";
import { loadLabels } from "./labels";
import { loadRecurring, loadRecurringPayments } from "./recurring";

/**
 * Lee lo que necesita el resultado del mes (Finanzas). Lo que gana la empresa
 * con las reservas sale del MISMO motor que Resultados (`reconcileMonth`):
 * las dos pantallas no pueden decir números distintos.
 */

function orgInput(ctx: AdminCtx): ReconcileOrgInput {
  const o = ctx.organization;
  return {
    base_currency: o.default_currency || "ARS",
    commission_base: o.commission_base ?? DEFAULT_COMMISSION_BASE,
    channel_commissions: o.channel_commissions ?? {},
    commission_by_source: o.commission_by_source ?? {},
    default_commission_pct: o.default_commission_pct,
    timezone: o.timezone,
  };
}

/** Una conciliación por mes y por request (la comparten el resultado, la tendencia y Tex). */
const reconcileCached = cache(async (orgId: string, month: string, orgJson: string) => {
  const org = JSON.parse(orgJson) as ReconcileOrgInput;
  const input = await loadReconcileInput(createAdminClient(), { orgId, org, year: Number(month.slice(0, 4)), month: Number(month.slice(5, 7)), mode: "todos" });
  return reconcileMonth(input);
});

function toBookingIncome(t: { currency: string; bookings: number; unreconciled_bookings: number; settled: { commission: number; rate_diff: number; bookings: number }; estimated: { commission: number; bookings: number } }): BookingIncome {
  return {
    currency: t.currency,
    commission: t.settled.commission,
    commissionEstimated: t.estimated.commission,
    rateDiff: t.settled.rate_diff,
    bookings: t.bookings,
    settledBookings: t.settled.bookings,
    estimatedBookings: t.estimated.bookings,
    unreconciledBookings: t.unreconciled_bookings,
  };
}

/** Lo que dejaron las reservas del mes, por moneda (nunca se mezclan). null si no se pudo calcular. */
export async function loadBookingIncomes(ctx: AdminCtx, month: string): Promise<BookingIncome[] | null> {
  try {
    const rec = await reconcileCached(ctx.orgId, month, JSON.stringify(orgInput(ctx)));
    return rec.totals.map(toBookingIncome);
  } catch (e) {
    logAdminError("loadBookingIncomes", e);
    return null;
  }
}

/** Lo que dejaron las reservas del mes, en la moneda principal. null si no se pudo calcular. */
export async function loadBookingIncome(ctx: AdminCtx, month: string): Promise<BookingIncome | null> {
  const all = await loadBookingIncomes(ctx, month);
  if (!all) return null;
  return all.find((x) => x.currency === ctx.currency) ?? { currency: ctx.currency, commission: 0, commissionEstimated: 0, rateDiff: 0, bookings: 0, settledBookings: 0, estimatedBookings: 0, unreconciledBookings: 0 };
}

type MovementRow = {
  id: string;
  occurred_at: string;
  amount: number | string;
  currency: string;
  direction: "in" | "out";
  billable_to: "apartcba" | "owner" | "guest";
  category: string;
  description: string | null;
  admin_category_id: string | null;
};

const SELECT = "id, occurred_at, amount, currency, direction, billable_to, category, description, admin_category_id";

async function pageAll(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<MovementRow[]> {
  const out: MovementRow[] = [];
  for (let from = 0; from < 30_000; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as MovementRow[];
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}

export type PnlData = { movements: PnlMovement[]; labels: AdminCategory[] };

/**
 * Los movimientos que cuentan para los meses pedidos: gastos e ingresos de la
 * empresa pagados en esos meses, más los pagos de gastos fijos de esos meses
 * que se hicieron antes o después (cuentan en el mes al que corresponden).
 */
export async function loadPnlMovements(ctx: AdminCtx, months: readonly string[]): Promise<PnlData> {
  const sorted = [...months].sort();
  const fromIso = monthRangeIso(sorted[0], ctx.tz).fromIso;
  const toIso = monthRangeIso(sorted[sorted.length - 1], ctx.tz).toIso;
  const labels = await loadLabels(ctx);
  const [outRows, inRows, links, doubts] = await Promise.all([
    pageAll((a, b) =>
      ctx.admin
        .from("cash_movements")
        .select(SELECT)
        .eq("organization_id", ctx.orgId)
        .eq("direction", "out")
        .eq("billable_to", "apartcba")
        .in("category", [...EXPENSE_CASH_CATEGORIES])
        .gte("occurred_at", fromIso)
        .lt("occurred_at", toIso)
        .order("occurred_at")
        .order("id")
        .range(a, b),
    ),
    pageAll((a, b) =>
      ctx.admin
        .from("cash_movements")
        .select(SELECT)
        .eq("organization_id", ctx.orgId)
        .eq("direction", "in")
        .eq("billable_to", "apartcba")
        .in("category", INCOME_CASH_CATEGORIES as string[])
        .gte("occurred_at", fromIso)
        .lt("occurred_at", toIso)
        .order("occurred_at")
        .order("id")
        .range(a, b),
    ),
    // Los pagos de fijos DE estos meses, se hayan pagado cuando se hayan pagado.
    ctx.admin
      .from("admin_recurring_payments")
      .select("movement_id, period, recurring:admin_recurring(kind)")
      .eq("organization_id", ctx.orgId)
      .not("movement_id", "is", null)
      .in("period", sorted.map((m) => `${m}-01`))
      .limit(5000),
    ctx.admin.from("admin_movement_labels").select("movement_id").eq("organization_id", ctx.orgId).eq("status", "duda").limit(2000),
  ]);

  type Link = { movement_id: string; period: string; recurring: { kind: "fijo" | "sueldo" } | null };
  const linkBy = new Map<string, { period: string; kind: "fijo" | "sueldo" }>();
  const addLinks = (rows: readonly Link[]) => {
    for (const l of rows) linkBy.set(l.movement_id, { period: l.period.slice(0, 7), kind: l.recurring?.kind ?? "fijo" });
  };
  addLinks((links.data ?? []) as unknown as Link[]);
  // Y el mes al que corresponde CADA pago cargado en estos meses (aunque sea de julio): sin ventana.
  const inRange = [...outRows, ...inRows].filter((r) => r.direction === "out").map((r) => r.id);
  for (let i = 0; i < inRange.length; i += 300) {
    const { data } = await ctx.admin
      .from("admin_recurring_payments")
      .select("movement_id, period, recurring:admin_recurring(kind)")
      .eq("organization_id", ctx.orgId)
      .in("movement_id", inRange.slice(i, i + 300));
    addLinks((data ?? []) as unknown as Link[]);
  }
  // Pagos de estos meses que se hicieron fuera del rango (antes o después).
  const have = new Set([...outRows, ...inRows].map((r) => r.id));
  const missing = [...linkBy.entries()].filter(([id, l]) => !have.has(id) && months.includes(l.period)).map(([id]) => id);
  const extra: MovementRow[] = [];
  for (let i = 0; i < missing.length; i += 200) {
    const { data } = await ctx.admin.from("cash_movements").select(SELECT).eq("organization_id", ctx.orgId).in("id", missing.slice(i, i + 200));
    extra.push(...((data ?? []) as MovementRow[]));
  }

  const doubtIds = new Set(((doubts.data ?? []) as Array<{ movement_id: string }>).map((d) => d.movement_id));
  const labelById = new Map<string, PnlLabel>(
    labels.map((l) => [l.id, { id: l.id, name: l.name, group: l.group_key, nature: natureOf(l), kind: kindOf(l) }]),
  );
  const movements: PnlMovement[] = [...outRows, ...inRows, ...extra].map((r) => {
    const ymd = ymdInTz(new Date(r.occurred_at), ctx.tz);
    const link = linkBy.get(r.id);
    return {
      id: r.id,
      ymd,
      amount: num(r.amount),
      currency: r.currency,
      direction: r.direction,
      billable_to: r.billable_to,
      cash_category: r.category,
      description: r.description,
      label: r.admin_category_id ? (labelById.get(r.admin_category_id) ?? null) : null,
      doubt: doubtIds.has(r.id),
      recurringKind: link?.kind ?? null,
      period: link?.period ?? ymd.slice(0, 7),
    };
  });
  return { movements, labels };
}

export type PendingItem = {
  id: string;
  name: string;
  kind: "fijo" | "sueldo";
  remaining: number | null;
  expected: number | null;
  dueDate: string | null;
  overdue: boolean;
  approx: boolean;
  /** En Caja hay un gasto con su etiqueta y un importe parecido, sin unir: probablemente ya se pagó. No suma a «falta». */
  maybePaid: { amount: number; ymd: string } | null;
};

export type FinanceMonth = {
  month: string;
  pnl: Pnl;
  previous: Pnl | null;
  changes: LabelChange[];
  pending: { total: number; items: PendingItem[]; totals: MonthTotals };
  breakEven: BreakEven | null;
  /** El resultado si se paga lo que falta (sólo para el mes en curso). */
  projected: number | null;
  recurringCount: number;
  incomeError: boolean;
  /** El mismo resultado en las otras monedas que tuvieron movimiento (dólares…): aparte, nunca sumado. */
  others: Pnl[];
};

export async function loadFinanceMonth(ctx: AdminCtx, month: string): Promise<FinanceMonth> {
  const prev = addMonths(month, -1);
  const [data, incomes, prevIncome, items, payments] = await Promise.all([
    loadPnlMovements(ctx, [prev, month]),
    loadBookingIncomes(ctx, month),
    loadBookingIncome(ctx, prev),
    loadRecurring(ctx),
    loadRecurringPayments(ctx, addMonths(month, -6), month),
  ]);
  const income = incomes ? (incomes.find((x) => x.currency === ctx.currency) ?? null) : null;
  const pnl = buildPnl({ month, currency: ctx.currency, booking: incomes ? (income ?? { currency: ctx.currency, commission: 0, commissionEstimated: 0, rateDiff: 0, bookings: 0, settledBookings: 0, estimatedBookings: 0, unreconciledBookings: 0 }) : null, movements: data.movements });
  // Las otras monedas: las que tuvieron reservas o movimientos de la empresa este mes.
  const otherCurrencies = new Set<string>();
  for (const b of incomes ?? []) if (b.currency !== ctx.currency && b.bookings > 0) otherCurrencies.add(b.currency);
  for (const m of data.movements) if (m.period === month && m.currency !== ctx.currency && m.billable_to === "apartcba") otherCurrencies.add(m.currency);
  const others = [...otherCurrencies]
    .map((cur) => buildPnl({ month, currency: cur, booking: incomes?.find((x) => x.currency === cur) ?? null, movements: data.movements }))
    .filter((p) => Math.abs(p.income.total) + Math.abs(p.expenses.total) > 0.5);
  const previous = buildPnl({ month: prev, currency: ctx.currency, booking: prevIncome, movements: data.movements });
  const current = items.filter((r) => r.currency === ctx.currency);
  // Gastos del mes con etiqueta que no pagan ningún fijo: si uno tiene la etiqueta de un fijo pendiente y un
  // importe parecido, seguramente es su pago cargado a mano en Caja (ya está en «salió»: no se resta dos veces).
  const loose = data.movements.filter((m) => m.period === month && m.direction === "out" && m.billable_to === "apartcba" && !m.recurringKind && m.label && m.currency === ctx.currency);
  const used = new Set<string>();
  const pendingItems: PendingItem[] = [];
  for (const r of current) {
    const s: PeriodStatus = periodStatus(r, month, payments, ctx.today);
    if (s.state === "pendiente" || s.state === "vencido" || s.state === "parcial") {
      const target = s.remaining ?? s.expected;
      const twin = target && r.category_id ? loose.find((m) => !used.has(m.id) && m.label?.id === r.category_id && Math.abs(m.amount - target) <= target * 0.05) : undefined;
      if (twin) used.add(twin.id);
      pendingItems.push({ id: r.id, name: r.name, kind: r.kind, remaining: s.remaining, expected: s.expected, dueDate: s.dueDate, overdue: s.overdue && !twin, approx: s.approx, maybePaid: twin ? { amount: twin.amount, ymd: twin.ymd } : null });
    }
  }
  pendingItems.sort((a, b) => Number(Boolean(a.maybePaid)) - Number(Boolean(b.maybePaid)) || Number(b.overdue) - Number(a.overdue) || (a.dueDate ?? "9").localeCompare(b.dueDate ?? "9"));
  const totals = monthTotals(current, month, payments, ctx.today, ctx.currency);
  const remaining = Math.round(pendingItems.filter((i) => !i.maybePaid).reduce((sum, i) => sum + (i.remaining ?? 0), 0) * 100) / 100;
  const isCurrent = month >= ctx.today.slice(0, 7);
  return {
    month,
    pnl,
    previous: prevIncome || data.movements.some((m) => m.period === prev) ? previous : null,
    changes: biggestChanges(pnl, previous),
    pending: { total: remaining, items: pendingItems, totals },
    breakEven: breakEven(pnl, remaining),
    projected: isCurrent && remaining > 0 ? Math.round((pnl.result - remaining) * 100) / 100 : null,
    recurringCount: current.length,
    incomeError: incomes === null,
    others,
  };
}

/** Los últimos meses, para la tendencia (las conciliaciones corren en paralelo). */
export async function loadFinanceTrend(ctx: AdminCtx, month: string, count = 6): Promise<TrendPoint[]> {
  const months = lastMonths(month, count);
  const [data, incomes] = await Promise.all([loadPnlMovements(ctx, months), Promise.all(months.map((m) => loadBookingIncome(ctx, m)))]);
  return months.map((m, i) => trendPoint(buildPnl({ month: m, currency: ctx.currency, booking: incomes[i], movements: data.movements })));
}

// ── Las dudas de Tex ─────────────────────────────────────────────────────────

export type Doubt = {
  movementId: string;
  direction: "in" | "out";
  ymd: string;
  amount: number;
  currency: string;
  description: string | null;
  accountName: string | null;
  question: string;
  reason: string | null;
  options: Array<{ id: string; name: string }>;
};

/** Lo que Tex no supo etiquetar y le pregunta a una persona (lo más nuevo primero). */
export async function loadDoubts(ctx: AdminCtx, limit = 30): Promise<{ items: Doubt[]; total: number }> {
  const { data, count } = await ctx.admin
    .from("admin_movement_labels")
    .select("movement_id, question, reason, options", { count: "exact" })
    .eq("organization_id", ctx.orgId)
    .eq("status", "duda")
    .order("updated_at", { ascending: false })
    .limit(limit);
  const rows = (data ?? []) as Array<{ movement_id: string; question: string | null; reason: string | null; options: string[] | null }>;
  if (!rows.length) return { items: [], total: count ?? 0 };
  const [labels, movs] = await Promise.all([
    loadLabels(ctx),
    ctx.admin.from("cash_movements").select("id, direction, occurred_at, amount, currency, description, admin_category_id, account:cash_accounts(name)").eq("organization_id", ctx.orgId).in("id", rows.map((r) => r.movement_id)),
  ]);
  const name = new Map(labels.map((l) => [l.id, l.name]));
  const byId = new Map(((movs.data ?? []) as unknown as Array<{ id: string; direction: "in" | "out"; occurred_at: string; amount: number | string; currency: string; description: string | null; admin_category_id: string | null; account: { name: string } | null }>).map((m) => [m.id, m]));
  const items: Doubt[] = [];
  for (const r of rows) {
    const m = byId.get(r.movement_id);
    if (!m || m.admin_category_id) continue;
    items.push({
      movementId: m.id,
      direction: m.direction,
      ymd: ymdInTz(new Date(m.occurred_at), ctx.tz),
      amount: num(m.amount),
      currency: m.currency,
      description: m.description,
      accountName: m.account?.name?.trim() ?? null,
      question: r.question ?? "¿Qué etiqueta lleva?",
      reason: r.reason,
      options: (r.options ?? []).map((id) => ({ id, name: name.get(id) ?? "" })).filter((o) => o.name),
    });
  }
  return { items, total: count ?? items.length };
}

export type RecurringBoard = { items: RecurringItem[]; payments: RecurringPayment[] };
