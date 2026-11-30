/**
 * Meses: el módulo se mira «por mes» en casi todas sus pantallas. Puro.
 */
import { dayRangeInTz } from "@/lib/dates";

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const MONTHS_SHORT = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-11" válido. */
export function isMonthKey(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}$/.test(value)) return false;
  const m = Number(value.slice(5));
  return m >= 1 && m <= 12;
}

export function monthKeyOf(ymd: string): string {
  return ymd.slice(0, 7);
}

/** El mes pedido si es válido y no es futuro; si no, el de hoy. */
export function resolveMonth(param: string | string[] | undefined, todayYmd: string): string {
  const v = Array.isArray(param) ? param[0] : param;
  const current = monthKeyOf(todayYmd);
  return isMonthKey(v) && v <= current ? v : current;
}

export function addMonths(monthKey: string, delta: number): string {
  const y = Number(monthKey.slice(0, 4));
  const m = Number(monthKey.slice(5, 7)) - 1 + delta;
  const dt = new Date(Date.UTC(y, m, 1));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}`;
}

export function monthBounds(monthKey: string): { first: string; last: string; days: number } {
  const y = Number(monthKey.slice(0, 4));
  const m = Number(monthKey.slice(5, 7));
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { first: `${monthKey}-01`, last: `${monthKey}-${pad(days)}`, days };
}

/** El mes completo como rango de instantes en la zona de la organización (fin exclusivo). */
export function monthRangeIso(monthKey: string, tz: string): { fromIso: string; toIso: string } {
  const { first } = monthBounds(monthKey);
  const next = monthBounds(addMonths(monthKey, 1)).first;
  return { fromIso: dayRangeInTz(first, tz).startIso, toIso: dayRangeInTz(next, tz).startIso };
}

/** "noviembre 2026" / "Noviembre 2026". */
export function monthLabel(monthKey: string, opts: { capitalize?: boolean; short?: boolean } = {}): string {
  const m = Number(monthKey.slice(5, 7)) - 1;
  const name = (opts.short ? MONTHS_SHORT : MONTHS)[m] ?? monthKey;
  const text = `${name} ${monthKey.slice(0, 4)}`;
  return opts.capitalize ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

export function monthName(monthKey: string): string {
  return MONTHS[Number(monthKey.slice(5, 7)) - 1] ?? monthKey;
}

/** Los últimos `count` meses, del más viejo al más nuevo, terminando en `monthKey`. */
export function lastMonths(monthKey: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addMonths(monthKey, i - (count - 1)));
}

/** "14 nov" / "14 nov 2025" (con año si no es el de hoy). */
export function shortDay(ymd: string | null | undefined, todayYmd?: string): string {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}/.test(ymd)) return "—";
  const [y, m, d] = ymd.slice(0, 10).split("-").map(Number);
  const sameYear = !todayYmd || todayYmd.slice(0, 4) === String(y);
  return `${d} ${MONTHS_SHORT[m - 1]}${sameYear ? "" : ` ${y}`}`;
}

/** Días entre dos `YYYY-MM-DD` (positivo si `to` es posterior). */
export function daysBetween(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.round((b - a) / 86_400_000);
}

/** Variación porcentual contra el período anterior. null si no hay con qué comparar. */
export function percentChange(current: number, previous: number): number | null {
  if (!Number.isFinite(previous) || Math.abs(previous) < 0.005) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}
