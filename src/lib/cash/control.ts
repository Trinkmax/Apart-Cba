/**
 * Control de Caja: punto de partida, arqueos y deudas (migración 085). Puro:
 * sin base ni zona horaria, así se prueba y lo usa el navegador.
 */

const DAY = 86_400_000;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * ¿Un movimiento suma al saldo de una cuenta que arrancó en `anchor`? Espejo
 * de `apartcba.cash_movement_counts`: lo fechado desde el arranque, y lo
 * CARGADO después del arranque con fecha de ese mismo día (las fechas sin
 * hora caen al mediodía). Lo cargado después con fecha de días anteriores ya
 * estaba en el saldo de arranque.
 */
export function countsInBalance(occurredAt: string, createdAt: string, anchor: string | null): boolean {
  if (!anchor) return true;
  const a = Date.parse(anchor);
  const o = Date.parse(occurredAt);
  return o >= a || (Date.parse(createdAt) >= a && o >= a - DAY);
}

// ── Billetes ─────────────────────────────────────────────────────────────────

/** Billetes en circulación, de mayor a menor. Las monedas no se cuentan: se escriben sueltas. */
export const DENOMINATIONS: Record<string, readonly number[]> = {
  ARS: [20_000, 10_000, 2_000, 1_000, 500, 200, 100],
  USD: [100, 50, 20, 10, 5, 2, 1],
  EUR: [500, 200, 100, 50, 20, 10, 5],
};

export type DenominationCount = Record<string, number>;

/** Total de lo contado: billetes por cantidad + `suelto` (monedas y lo que no es billete). */
export function sumDenominations(counts: DenominationCount, loose = 0): number {
  let total = 0;
  for (const [face, qty] of Object.entries(counts)) {
    const f = Number(face);
    const q = Math.floor(Number(qty));
    if (Number.isFinite(f) && Number.isFinite(q) && q > 0) total += f * q;
  }
  return r2(total + (Number.isFinite(loose) ? loose : 0));
}

/** Deja sólo los billetes con cantidad, para guardar. */
export function compactDenominations(counts: DenominationCount): DenominationCount | null {
  const out: DenominationCount = {};
  for (const [face, qty] of Object.entries(counts)) {
    const q = Math.floor(Number(qty));
    if (q > 0) out[face] = q;
  }
  return Object.keys(out).length ? out : null;
}

// ── Diferencias ──────────────────────────────────────────────────────────────

export type CountTone = "coincide" | "sobra" | "falta";

/** Menos de medio peso (o centavo) es coincidir: nadie ajusta por redondeo. */
export function countTone(counted: number, system: number): { tone: CountTone; difference: number } {
  const difference = r2(counted - system);
  if (Math.abs(difference) < 0.5) return { tone: "coincide", difference: 0 };
  return { tone: difference > 0 ? "sobra" : "falta", difference };
}

export type Freshness = "al_dia" | "esta_semana" | "hace_tiempo" | "nunca";

/**
 * Qué tan fresco es el último control de una cuenta. «al día» hasta 2 días,
 * «esta semana» hasta 7, después «hace tiempo». Sin control: «nunca».
 */
export function countFreshness(lastAt: string | null, nowMs: number): { freshness: Freshness; days: number | null } {
  if (!lastAt) return { freshness: "nunca", days: null };
  const days = Math.max(0, Math.floor((nowMs - Date.parse(lastAt)) / DAY));
  if (days <= 2) return { freshness: "al_dia", days };
  if (days <= 7) return { freshness: "esta_semana", days };
  return { freshness: "hace_tiempo", days };
}

/** «hoy», «ayer», «hace 3 días», «hace 2 semanas», «hace 3 meses». */
export function daysAgoLabel(days: number | null): string {
  if (days === null) return "nunca";
  if (days === 0) return "hoy";
  if (days === 1) return "ayer";
  if (days < 14) return `hace ${days} días`;
  if (days < 60) return `hace ${Math.floor(days / 7)} semanas`;
  return `hace ${Math.floor(days / 30)} meses`;
}

// ── Deudas ───────────────────────────────────────────────────────────────────

export type DebtDirection = "cobrar" | "pagar";
export type DebtPartyKind = "propietario" | "huesped" | "proveedor" | "socio" | "empleado" | "otro";
export type DebtStatus = "abierta" | "vencida" | "saldada" | "anulada";

export const PARTY_LABEL: Record<DebtPartyKind, string> = {
  propietario: "Propietario",
  huesped: "Huésped",
  proveedor: "Proveedor",
  socio: "Socio",
  empleado: "Empleado",
  otro: "Otro",
};

/**
 * Lo que falta y en qué está. Lo pagado sale de Caja (movimientos con
 * ref_type='debt'): si se borra un pago, la deuda vuelve sola.
 */
export function debtState(
  d: { amount: number; due_on: string | null; cancelled_at: string | null },
  paid: number,
  todayYmd: string,
): { remaining: number; status: DebtStatus; overdueDays: number } {
  const remaining = r2(Math.max(0, d.amount - paid));
  if (d.cancelled_at) return { remaining, status: "anulada", overdueDays: 0 };
  if (remaining < 0.01) return { remaining: 0, status: "saldada", overdueDays: 0 };
  if (d.due_on && d.due_on < todayYmd) {
    const overdueDays = Math.round((Date.parse(`${todayYmd}T00:00:00Z`) - Date.parse(`${d.due_on}T00:00:00Z`)) / DAY);
    return { remaining, status: "vencida", overdueDays };
  }
  return { remaining, status: "abierta", overdueDays: 0 };
}

/** Suma por moneda, para los totales de arriba («Te deben $ … · US$ …»). */
export function totalsByCurrency(items: ReadonlyArray<{ amount: number; currency: string }>): Array<{ currency: string; amount: number }> {
  const map = new Map<string, number>();
  for (const it of items) map.set(it.currency, r2((map.get(it.currency) ?? 0) + it.amount));
  return [...map.entries()]
    .filter(([, amount]) => Math.abs(amount) >= 0.01)
    .sort(([a], [b]) => (a === "ARS" ? -1 : b === "ARS" ? 1 : a.localeCompare(b)))
    .map(([currency, amount]) => ({ currency, amount }));
}
