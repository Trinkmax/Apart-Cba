/**
 * Gastos fijos y sueldos (Finanzas, migración 088). Puro, con tests.
 *
 * Un compromiso (`admin_recurring`) dice cuánto se paga por mes; lo pagado son
 * movimientos de Caja atados a un mes (`admin_recurring_payments`). El estado
 * de cada mes se CALCULA: borrar el pago en Caja lo vuelve a dejar pendiente
 * sin que nadie tenga que acordarse.
 */
import { foldText } from "../categories";
import { addMonths, monthBounds } from "../periods";

export type RecurringKind = "fijo" | "sueldo";
export type PayMode = "fijo" | "variable" | "por_hora";
export type RecurringPaymentKind = "pago" | "adelanto" | "aguinaldo" | "extra" | "omitido";

export interface RecurringItem {
  id: string;
  kind: RecurringKind;
  name: string;
  category_id: string | null;
  pay_mode: PayMode;
  amount: number | null;
  hourly_rate: number | null;
  currency: string;
  due_day: number | null;
  account_id: string | null;
  supplier_id: string | null;
  member_user_id: string | null;
  role_label: string | null;
  aguinaldo: boolean;
  match_words: string | null;
  /** YYYY-MM-01 */
  starts_on: string;
  ends_on: string | null;
  active: boolean;
  notes: string | null;
}

export interface RecurringPayment {
  id: string;
  recurring_id: string;
  /** YYYY-MM */
  period: string;
  kind: RecurringPaymentKind;
  movement_id: string | null;
  /** Lo que dice el movimiento de Caja (0 en «omitido»). */
  amount: number;
  /** Día del pago, YYYY-MM-DD (null en «omitido»). */
  paid_on: string | null;
  account_name: string | null;
  hours: number | null;
  note: string | null;
}

export type PeriodState = "pagado" | "parcial" | "pendiente" | "vencido" | "omitido" | "no_aplica";

export interface PeriodStatus {
  state: PeriodState;
  /** Lo que se espera pagar en el mes (null = no se sabe: por hora sin horas ni historia). */
  expected: number | null;
  /** El esperado es aproximado (variable, o por hora sin las horas del mes). */
  approx: boolean;
  /** Pagos y adelantos del mes. */
  paid: number;
  /** Aguinaldo y extras del mes (aparte del sueldo). */
  extras: number;
  /** Lo que falta (null si no se sabe). */
  remaining: number | null;
  dueDate: string | null;
  overdue: boolean;
  payments: RecurringPayment[];
  hours: number | null;
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export const monthOf = (ymd: string) => ymd.slice(0, 7);

/** ¿El compromiso corre en ese mes? (pausado = tiene `ends_on`; dado de baja = inactive, salvo que tenga pagos ahí). */
export function appliesIn(r: Pick<RecurringItem, "starts_on" | "ends_on" | "active">, month: string, hasPayments = false): boolean {
  if (monthOf(r.starts_on) > month) return false;
  if (r.ends_on && monthOf(r.ends_on) < month) return hasPayments;
  return r.active || hasPayments;
}

/** El día que vence en ese mes (el 31 en febrero es el 28/29). */
export function dueDateFor(r: Pick<RecurringItem, "due_day">, month: string): string | null {
  if (!r.due_day) return null;
  const { days } = monthBounds(month);
  return `${month}-${String(Math.min(days, r.due_day)).padStart(2, "0")}`;
}

/** Lo que se pagó «de sueldo» en un mes (pagos + adelantos). */
function payTotal(payments: readonly RecurringPayment[]): number {
  return payments.filter((p) => p.kind === "pago" || p.kind === "adelanto").reduce((s, p) => s + p.amount, 0);
}

/** Lo típico de los últimos meses con pagos (para estimar un variable o un por hora sin horas). */
export function typicalAmount(r: Pick<RecurringItem, "id" | "amount">, all: readonly RecurringPayment[], month: string): number | null {
  const totals: number[] = [];
  for (let i = 1; i <= 3; i++) {
    const m = addMonths(month, -i);
    const t = payTotal(all.filter((p) => p.recurring_id === r.id && p.period === m));
    if (t > 0) totals.push(t);
  }
  if (totals.length) return r2(totals.reduce((s, t) => s + t, 0) / totals.length);
  return r.amount && r.amount > 0 ? r.amount : null;
}

/** El estado de un compromiso en un mes. */
export function periodStatus(r: RecurringItem, month: string, all: readonly RecurringPayment[], today: string): PeriodStatus {
  const mine = all.filter((p) => p.recurring_id === r.id && p.period === month);
  const dueDate = dueDateFor(r, month);
  const base = { dueDate, payments: mine };
  if (!appliesIn(r, month, mine.length > 0)) {
    return { ...base, state: "no_aplica", expected: null, approx: false, paid: 0, extras: 0, remaining: null, overdue: false, hours: null };
  }
  if (mine.some((p) => p.kind === "omitido")) {
    return { ...base, state: "omitido", expected: 0, approx: false, paid: 0, extras: 0, remaining: 0, overdue: false, hours: null };
  }
  const paid = r2(payTotal(mine));
  const extras = r2(mine.filter((p) => p.kind === "aguinaldo" || p.kind === "extra").reduce((s, p) => s + p.amount, 0));
  const hoursList = mine.map((p) => p.hours).filter((h): h is number => typeof h === "number" && h > 0);
  const hours = hoursList.length ? r2(hoursList.reduce((s, h) => s + h, 0)) : null;
  const hasFinal = mine.some((p) => p.kind === "pago");

  let expected: number | null;
  let approx = false;
  if (r.pay_mode === "por_hora") {
    if (hours !== null && r.hourly_rate) expected = r2(hours * r.hourly_rate);
    else {
      expected = typicalAmount(r, all, month);
      approx = true;
    }
  } else if (r.pay_mode === "variable") {
    expected = typicalAmount(r, all, month) ?? r.amount;
    approx = true;
  } else {
    expected = r.amount ?? 0;
  }

  // Un variable o un por hora no tiene «saldo»: lo que se pagó con un pago final ES lo del mes.
  const settled = r.pay_mode === "fijo" ? expected !== null && paid >= expected - Math.max(1, (expected ?? 0) * 0.01) : hasFinal;
  const remaining = settled ? 0 : expected === null ? null : r2(Math.max(0, expected - paid));
  const overdue = !settled && Boolean(dueDate && dueDate < today) && month <= monthOf(today);
  const state: PeriodState = settled ? "pagado" : paid > 0 ? "parcial" : overdue ? "vencido" : "pendiente";
  return { ...base, state, expected, approx, paid, extras, remaining, overdue: overdue && !settled, hours };
}

export interface MonthTotals {
  expected: number;
  paid: number;
  remaining: number;
  /** Lo que falta de los que no tienen importe conocido (por hora sin horas): cuántos son. */
  unknown: number;
  count: number;
  settled: number;
  overdue: number;
}

/** Totales de un mes para un grupo de compromisos (en una moneda). */
export function monthTotals(items: readonly RecurringItem[], month: string, all: readonly RecurringPayment[], today: string, currency?: string): MonthTotals {
  const out: MonthTotals = { expected: 0, paid: 0, remaining: 0, unknown: 0, count: 0, settled: 0, overdue: 0 };
  for (const r of items) {
    if (currency && r.currency !== currency) continue;
    const s = periodStatus(r, month, all, today);
    if (s.state === "no_aplica") continue;
    out.count++;
    if (s.state === "omitido") {
      out.settled++;
      continue;
    }
    out.paid += s.paid + s.extras;
    if (s.expected === null) out.unknown++;
    else out.expected += Math.max(s.expected, s.paid);
    if (s.state === "pagado") out.settled++;
    else if (s.remaining !== null) out.remaining += s.remaining;
    if (s.overdue) out.overdue++;
  }
  return { ...out, expected: r2(out.expected), paid: r2(out.paid), remaining: r2(out.remaining) };
}

// ── Aguinaldo ────────────────────────────────────────────────────────────────

export interface AguinaldoInfo {
  /** Mitad del mejor mes del semestre, proporcional a los meses trabajados en el semestre. */
  suggested: number;
  /** Meses del semestre que trabajó (6 = el semestre entero). */
  monthsWorked: number;
  paid: number;
  /** Hasta cuándo se paga: 30/6 y 18/12. */
  dueDate: string;
  /** Meses del semestre con sueldo (para decir de dónde sale el número). */
  bestMonth: string | null;
}

/**
 * Junio y diciembre: lo que corresponde de aguinaldo. La mitad del mejor
 * sueldo del semestre, proporcional a los meses trabajados en el semestre
 * (alguien que entró en octubre cobra 3/6). Es una sugerencia: la persona
 * puede cambiar el importe al pagar.
 */
export function aguinaldoFor(r: RecurringItem, month: string, all: readonly RecurringPayment[], today: string): AguinaldoInfo | null {
  if (r.kind !== "sueldo" || !r.aguinaldo) return null;
  const m = Number(month.slice(5, 7));
  if (m !== 6 && m !== 12) return null;
  const year = month.slice(0, 4);
  const first = m === 6 ? 1 : 7;
  let best = 0;
  let bestMonth: string | null = null;
  for (let i = first; i <= m; i++) {
    const key = `${year}-${String(i).padStart(2, "0")}`;
    if (monthOf(r.starts_on) > key) continue;
    const s = periodStatus(r, key, all, today);
    const value = Math.max(s.paid, key === month ? (s.expected ?? 0) : 0);
    if (value > best) {
      best = value;
      bestMonth = key;
    }
  }
  if (best <= 0) return null;
  const startMonth = monthOf(r.starts_on);
  const semesterStart = `${year}-${String(first).padStart(2, "0")}`;
  const fromKey = startMonth > semesterStart ? startMonth : semesterStart;
  const monthsWorked = Math.max(1, Math.min(6, m - Number(fromKey.slice(5, 7)) + 1));
  const paid = r2(all.filter((p) => p.recurring_id === r.id && p.period === month && p.kind === "aguinaldo").reduce((s, p) => s + p.amount, 0));
  return { suggested: r2((best / 2) * (monthsWorked / 6)), monthsWorked, paid, dueDate: m === 6 ? `${year}-06-30` : `${year}-12-18`, bestMonth };
}

// ── Encontrar el pago en Caja ────────────────────────────────────────────────

export type CandidateMovement = {
  id: string;
  ymd: string;
  amount: number;
  currency: string;
  description: string | null;
  label_id: string | null;
  account_name: string;
};

function words(r: Pick<RecurringItem, "name" | "match_words">): string[] {
  const own = (r.match_words ?? "")
    .split(/[,;\n]/)
    .map(foldText)
    .filter((w) => w.length >= 3);
  const name = foldText(r.name)
    .split(" ")
    .filter((w) => w.length >= 4 && !["pago", "sueldo", "gasto", "mensual", "fijo", "alquiler", "de", "del", "las", "los"].includes(w));
  return [...new Set([...own, ...name])];
}

/**
 * Movimientos de Caja que podrían ser el pago de ese mes (para «ya está en
 * Caja»): misma etiqueta o una palabra suya en la descripción, y un importe
 * parecido. El mejor primero. Nunca une solo: lo elige una persona.
 */
export function paymentCandidates(r: RecurringItem, month: string, movements: readonly CandidateMovement[], expected: number | null, linked: ReadonlySet<string>): CandidateMovement[] {
  const ws = words(r);
  const scored = movements
    .filter((m) => !linked.has(m.id) && m.currency === r.currency)
    .map((m) => {
      const text = ` ${foldText(m.description)} `;
      const byWord = ws.some((w) => text.includes(` ${w} `));
      const byLabel = Boolean(r.category_id && m.label_id === r.category_id);
      if (!byWord && !byLabel) return null;
      const diff = expected && expected > 0 ? Math.abs(m.amount - expected) / expected : 0.5;
      if (expected && expected > 0 && diff > 0.35 && !byWord) return null;
      const inMonth = m.ymd.startsWith(month);
      const score = (byWord ? 2 : 0) + (byLabel ? 1 : 0) + (inMonth ? 1 : 0) - Math.min(1, diff);
      return { m, score };
    })
    .filter((x): x is { m: CandidateMovement; score: number } => Boolean(x))
    .sort((a, b) => b.score - a.score || b.m.ymd.localeCompare(a.m.ymd));
  return scored.slice(0, 5).map((x) => x.m);
}

// ── Lo que se repite todos los meses ─────────────────────────────────────────

export type RecurringSuggestion = {
  key: string;
  name: string;
  label_id: string | null;
  amount: number;
  currency: string;
  months: string[];
  movementIds: string[];
  /** Cada pago con su mes (para atarlos al crear el fijo). */
  payments: Array<{ id: string; period: string }>;
  kind: RecurringKind;
};

const MONTH_WORDS = /\b(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|ene|feb|mar|abr|may|jun|jul|ago|sep|sept|oct|nov|dic|mes|pdo|periodo)\b/g;

/** La «firma» de una descripción para ver si se repite: sin números, sin meses, sin palabras vacías. */
export function descriptionKey(description: string | null | undefined): string {
  return foldText(description)
    .replace(MONTH_WORDS, " ")
    .replace(/\d+/g, " ")
    .split(" ")
    .filter((w) => w.length >= 3 && !["pago", "del", "las", "los", "para", "con", "por"].includes(w))
    .slice(0, 4)
    .join(" ");
}

/**
 * Gastos que aparecen todos los meses y todavía no son un gasto fijo: misma
 * firma (o misma etiqueta fija) en 2 de los últimos 3 meses, con importes
 * parecidos (±35 % de la mediana).
 */
export function suggestRecurring(
  movements: ReadonlyArray<CandidateMovement & { label_nature?: string | null; label_group?: string | null }>,
  month: string,
  existing: readonly RecurringItem[],
  linked: ReadonlySet<string>,
): RecurringSuggestion[] {
  const months = [addMonths(month, -2), addMonths(month, -1), month];
  // Ya es un fijo si TODOS sus movimientos serían pagos de un fijo que existe
  // (su palabra o su etiqueta, con un importe parecido): «wifi oficina» no es
  // el alquiler de la oficina aunque compartan una palabra.
  const coveredBy = (arr: ReadonlyArray<CandidateMovement>) =>
    existing.some((r) => {
      const ws = words(r);
      const key = descriptionKey(r.name);
      return arr.every((m) => {
        const amountOk = !r.amount || Math.abs(m.amount - r.amount) <= r.amount * 0.35;
        const text = ` ${foldText(m.description)} `;
        const byWord = ws.some((w) => text.includes(` ${w} `)) || (key !== "" && descriptionKey(m.description) === key);
        const byLabel = Boolean(r.category_id && m.label_id === r.category_id);
        return amountOk && (byWord || byLabel);
      });
    });
  const groups = new Map<string, Array<CandidateMovement & { label_nature?: string | null; label_group?: string | null }>>();
  for (const m of movements) {
    if (linked.has(m.id) || !months.includes(m.ymd.slice(0, 7))) continue;
    const key = descriptionKey(m.description);
    if (!key) continue;
    const arr = groups.get(key) ?? [];
    arr.push(m);
    groups.set(key, arr);
  }
  const out: RecurringSuggestion[] = [];
  for (const [key, arr] of groups) {
    const ms = [...new Set(arr.map((m) => m.ymd.slice(0, 7)))].sort();
    if (ms.length < 2 || coveredBy(arr)) continue;
    const label = arr.find((m) => m.label_id)?.label_id ?? null;
    const amounts = arr.map((m) => m.amount).sort((a, b) => a - b);
    const median = amounts[Math.floor(amounts.length / 2)];
    if (!amounts.every((a) => Math.abs(a - median) <= median * 0.35)) continue;
    const latest = [...arr].sort((a, b) => b.ymd.localeCompare(a.ymd))[0];
    const isSalary = arr.some((m) => m.label_group === "personal") || /\b(sueldo|salario|quincena)\b/.test(foldText(latest.description));
    out.push({
      key,
      name: (latest.description ?? key).replace(/\s+/g, " ").trim().slice(0, 80),
      label_id: label,
      amount: latest.amount,
      currency: latest.currency,
      months: ms,
      movementIds: arr.map((m) => m.id),
      payments: arr.map((m) => ({ id: m.id, period: m.ymd.slice(0, 7) })),
      kind: isSalary ? "sueldo" : "fijo",
    });
  }
  return out.sort((a, b) => b.amount - a.amount).slice(0, 6);
}
