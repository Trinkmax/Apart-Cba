/**
 * El resultado del mes (Finanzas, migración 088). Puro, con tests.
 *
 * Ganancia = lo que gana la empresa − lo que gasta la empresa.
 *
 * Lo que gana:
 *   • las reservas: comisión + diferencia de tarifa (lo mismo que Resultados:
 *     sale del calendario y de las liquidaciones; lo que falta liquidar se
 *     estima, ≈), y
 *   • lo que entra a Caja a nombre de la empresa con una etiqueta de ingreso
 *     (limpieza cobrada, cochera, honorarios de Tradicionales…).
 * Lo que gasta: los egresos de Caja «a cargo de la empresa». Lo pagado por un
 * propietario o un huésped se recupera: no es gasto.
 *
 * Las etiquetas «no cuenta» (retiros y aportes de socios, garantías, cambio de
 * moneda, fondos a rendir) mueven plata pero no son ganancia ni gasto: se
 * muestran aparte. Un gasto fijo o un sueldo cuenta en el mes AL QUE
 * CORRESPONDE aunque se pague después (el alquiler de diciembre pagado el 5 de
 * enero es de diciembre); lo demás, en el mes en que se pagó.
 *
 * Nunca mezcla monedas: se arma en la moneda principal de la organización.
 */
import { CATEGORY_GROUPS, EXPENSE_CASH_CATEGORIES, GROUP_META, INCOME_CASH_CATEGORIES } from "../categories";
import type { CategoryGroup, LabelKind, LabelNature } from "../types";

export type PnlLabel = { id: string; name: string; group: CategoryGroup; nature: LabelNature; kind: LabelKind };

export type PnlMovement = {
  id: string;
  /** Día del pago (local de la organización). */
  ymd: string;
  amount: number;
  currency: string;
  direction: "in" | "out";
  billable_to: "apartcba" | "owner" | "guest";
  cash_category: string;
  description: string | null;
  label: PnlLabel | null;
  /** Tex tiene una duda sobre este movimiento (está sin etiqueta esperando una respuesta). */
  doubt: boolean;
  /** Si paga un gasto fijo o un sueldo. */
  recurringKind: "fijo" | "sueldo" | null;
  /** YYYY-MM al que se imputa: el del pago o, si paga un fijo, el mes de ese fijo. */
  period: string;
};

/** Lo que dejan las reservas del mes (de Resultados), en una moneda. */
export type BookingIncome = {
  currency: string;
  /** Comisión de lo ya liquidado y conciliado. */
  commission: number;
  /** Comisión estimada de lo que falta liquidar (≈). */
  commissionEstimated: number;
  /** Diferencia de tarifa de lo liquidado. */
  rateDiff: number;
  bookings: number;
  settledBookings: number;
  estimatedBookings: number;
  /** Reservas con un dato roto: no entran en ningún número. */
  unreconciledBookings: number;
};

export type LineItem = {
  key: string;
  label: string;
  amount: number;
  count: number;
  color: string;
  labelId: string | null;
  group: CategoryGroup | null;
  nature: LabelNature | null;
};

export type GroupLine = {
  group: CategoryGroup | "sin_etiqueta";
  label: string;
  color: string;
  total: number;
  /** 0–100 sobre el gasto total. */
  share: number;
  labels: LineItem[];
};

export type Pnl = {
  month: string;
  currency: string;
  income: {
    total: number;
    /** Comisión de reservas (liquidada + estimada). */
    commission: number;
    commissionEstimated: number;
    rateDiff: number;
    /** Lo que entró a Caja con etiqueta de ingreso (o sin etiqueta todavía). */
    other: number;
    otherByLabel: LineItem[];
    otherUnlabeled: number;
    bookings: BookingIncome | null;
  };
  expenses: {
    total: number;
    fixed: number;
    variable: number;
    /** Sin etiqueta (cuenta como variable hasta que la tenga). */
    unlabeled: number;
    unlabeledCount: number;
    doubts: number;
    count: number;
    byGroup: GroupLine[];
    byLabel: LineItem[];
    fixedByLabel: LineItem[];
    variableByLabel: LineItem[];
  };
  /** Lo que se movió pero no cuenta (retiros, aportes, garantías…). */
  outside: { inTotal: number; outTotal: number; in: LineItem[]; out: LineItem[] };
  result: number;
  /** Ganancia sobre ingresos (0–1). null si no entró nada. */
  margin: number | null;
};

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

const NO_LABEL_COLOR = "#a1a1aa";

/** Un egreso que es gasto de la empresa (no transferencias, liquidaciones ni lo que paga otro). */
export function isOwnExpense(m: Pick<PnlMovement, "direction" | "billable_to" | "cash_category">): boolean {
  return m.direction === "out" && m.billable_to === "apartcba" && (EXPENSE_CASH_CATEGORIES as readonly string[]).includes(m.cash_category);
}

/** Un ingreso a nombre de la empresa que no es un cobro de reserva, una transferencia ni un ajuste. */
export function isOwnIncome(m: Pick<PnlMovement, "direction" | "billable_to" | "cash_category">): boolean {
  return m.direction === "in" && m.billable_to === "apartcba" && INCOME_CASH_CATEGORIES.includes(m.cash_category);
}

function lineFor(map: Map<string, LineItem>, key: string, base: Omit<LineItem, "amount" | "count">, amount: number) {
  const cur = map.get(key) ?? { ...base, amount: 0, count: 0 };
  cur.amount += amount;
  cur.count++;
  map.set(key, cur);
}

const sortLines = (m: Map<string, LineItem>) =>
  [...m.values()].map((l) => ({ ...l, amount: r2(l.amount) })).sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label, "es"));

/**
 * Arma el resultado de un mes. `movements` puede traer de más (otras monedas,
 * otros meses, lo que no es de la empresa): se filtra acá.
 */
export function buildPnl(input: { month: string; currency: string; booking: BookingIncome | null; movements: readonly PnlMovement[] }): Pnl {
  const { month, currency } = input;
  const mine = input.movements.filter((m) => m.currency === currency && m.period === month);

  const otherIncome = new Map<string, LineItem>();
  const outsideIn = new Map<string, LineItem>();
  const outsideOut = new Map<string, LineItem>();
  const byLabel = new Map<string, LineItem>();
  let otherUnlabeled = 0;
  let fixed = 0;
  let variable = 0;
  let unlabeled = 0;
  let unlabeledCount = 0;
  let doubts = 0;
  let count = 0;

  for (const m of mine) {
    const amount = m.amount;
    if (!(amount > 0)) continue;
    if (isOwnIncome(m)) {
      const label = m.label && m.label.kind === "ingreso" ? m.label : null;
      if (label?.nature === "fuera") {
        lineFor(outsideIn, label.id, { key: label.id, label: label.name, color: "#94a3b8", labelId: label.id, group: label.group, nature: "fuera" }, amount);
        continue;
      }
      if (label) lineFor(otherIncome, label.id, { key: label.id, label: label.name, color: GROUP_META.ingresos.color, labelId: label.id, group: label.group, nature: label.nature }, amount);
      else {
        otherUnlabeled += amount;
        lineFor(otherIncome, "sin_etiqueta", { key: "sin_etiqueta", label: "Sin etiqueta", color: NO_LABEL_COLOR, labelId: null, group: null, nature: null }, amount);
      }
      continue;
    }
    if (!isOwnExpense(m)) continue;
    const label = m.label && m.label.kind !== "ingreso" ? m.label : null;
    if (label?.nature === "fuera") {
      lineFor(outsideOut, label.id, { key: label.id, label: label.name, color: "#94a3b8", labelId: label.id, group: label.group, nature: "fuera" }, amount);
      continue;
    }
    count++;
    if (m.doubt) doubts++;
    if (!label) {
      unlabeled += amount;
      unlabeledCount++;
      variable += amount;
      lineFor(byLabel, "sin_etiqueta", { key: "sin_etiqueta", label: "Sin etiqueta", color: NO_LABEL_COLOR, labelId: null, group: null, nature: null }, amount);
      continue;
    }
    const nature: LabelNature = m.recurringKind ? "fijo" : label.nature;
    if (nature === "fijo") fixed += amount;
    else variable += amount;
    const key = `${label.id}:${nature}`;
    lineFor(byLabel, key, { key, label: label.name, color: GROUP_META[label.group]?.color ?? NO_LABEL_COLOR, labelId: label.id, group: label.group, nature }, amount);
  }

  const labels = sortLines(byLabel);
  const expensesTotal = r2(fixed + variable);

  // Por grupo, en el orden del catálogo de mayor a menor.
  const groupMap = new Map<string, { total: number; labels: LineItem[] }>();
  for (const l of labels) {
    const g = l.group ?? "sin_etiqueta";
    const cur = groupMap.get(g) ?? { total: 0, labels: [] };
    cur.total += l.amount;
    cur.labels.push(l);
    groupMap.set(g, cur);
  }
  const byGroup: GroupLine[] = [...CATEGORY_GROUPS, "sin_etiqueta" as const]
    .filter((g) => groupMap.has(g))
    .map((g) => {
      const v = groupMap.get(g)!;
      const meta = g === "sin_etiqueta" ? { label: "Sin etiqueta", color: NO_LABEL_COLOR } : GROUP_META[g];
      return { group: g, label: meta.label, color: meta.color, total: r2(v.total), share: expensesTotal > 0 ? Math.round((v.total / expensesTotal) * 1000) / 10 : 0, labels: v.labels };
    })
    .sort((a, b) => b.total - a.total);

  const b = input.booking && input.booking.currency === currency ? input.booking : null;
  const commission = r2((b?.commission ?? 0) + (b?.commissionEstimated ?? 0));
  const rateDiff = r2(b?.rateDiff ?? 0);
  const otherByLabel = sortLines(otherIncome);
  const other = r2(otherByLabel.reduce((s, l) => s + l.amount, 0));
  const incomeTotal = r2(commission + rateDiff + other);
  const result = r2(incomeTotal - expensesTotal);

  const outIn = sortLines(outsideIn);
  const outOut = sortLines(outsideOut);
  return {
    month,
    currency,
    income: {
      total: incomeTotal,
      commission,
      commissionEstimated: r2(b?.commissionEstimated ?? 0),
      rateDiff,
      other,
      otherByLabel,
      otherUnlabeled: r2(otherUnlabeled),
      bookings: b,
    },
    expenses: {
      total: expensesTotal,
      fixed: r2(fixed),
      variable: r2(variable),
      unlabeled: r2(unlabeled),
      unlabeledCount,
      doubts,
      count,
      byGroup,
      byLabel: labels,
      fixedByLabel: labels.filter((l) => l.nature === "fijo"),
      variableByLabel: labels.filter((l) => l.nature !== "fijo"),
    },
    outside: { inTotal: r2(outIn.reduce((s, l) => s + l.amount, 0)), outTotal: r2(outOut.reduce((s, l) => s + l.amount, 0)), in: outIn, out: outOut },
    result,
    margin: incomeTotal > 0 ? result / incomeTotal : null,
  };
}

// ── Punto de equilibrio ──────────────────────────────────────────────────────

export type BreakEven = {
  /** Los fijos del mes completos: lo pagado más lo que falta pagar. */
  fixedCosts: number;
  /** Lo que deja cada reserva (comisión + diferencia, con lo estimado). */
  perBooking: number;
  /** Lo que cuesta cada reserva en gastos variables (lavandería, insumos, limpieza…). */
  variablePerBooking: number;
  /** Lo que queda de cada reserva para pagar los fijos. */
  contribution: number;
  /** Cuántas reservas hacen falta para cubrir los fijos (null si cada reserva no deja nada). */
  needed: number | null;
  bookings: number;
};

/** Con las reservas del mes, cuántas hacen falta para cubrir los fijos. null si no hay reservas para calcularlo. */
export function breakEven(pnl: Pnl, pendingFixed: number): BreakEven | null {
  const n = pnl.income.bookings?.bookings ?? 0;
  if (n < 3) return null;
  const perBooking = (pnl.income.commission + pnl.income.rateDiff) / n;
  const variablePerBooking = pnl.expenses.variable / n;
  const contribution = perBooking - variablePerBooking;
  const fixedCosts = r2(pnl.expenses.fixed + Math.max(0, pendingFixed));
  return {
    fixedCosts,
    perBooking: r2(perBooking),
    variablePerBooking: r2(variablePerBooking),
    contribution: r2(contribution),
    needed: contribution > 0 ? Math.ceil(fixedCosts / contribution) : null,
    bookings: n,
  };
}

// ── Lo que cambió contra el mes anterior ─────────────────────────────────────

export type LabelChange = { labelId: string | null; label: string; now: number; before: number; delta: number; pct: number | null };

/** Las etiquetas que más subieron (o aparecieron) contra el mes anterior. */
export function biggestChanges(now: Pnl, before: Pnl | null, limit = 3): LabelChange[] {
  if (!before) return [];
  const prev = new Map(before.expenses.byLabel.map((l) => [l.labelId ?? l.key, l.amount]));
  return now.expenses.byLabel
    .filter((l) => l.labelId)
    .map((l) => {
      const b = prev.get(l.labelId ?? l.key) ?? 0;
      return { labelId: l.labelId, label: l.label, now: l.amount, before: b, delta: r2(l.amount - b), pct: b > 0 ? Math.round(((l.amount - b) / b) * 1000) / 10 : null };
    })
    .filter((c) => c.delta > Math.max(1000, now.expenses.total * 0.03))
    .sort((a, b) => b.delta - a.delta)
    .slice(0, limit);
}

export type TrendPoint = { month: string; income: number; expenses: number; fixed: number; variable: number; result: number };

export function trendPoint(p: Pnl): TrendPoint {
  return { month: p.month, income: p.income.total, expenses: p.expenses.total, fixed: p.expenses.fixed, variable: p.expenses.variable, result: p.result };
}
