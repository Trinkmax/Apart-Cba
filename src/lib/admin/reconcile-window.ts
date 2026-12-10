/**
 * Desde cuándo una cuenta tiene algo «para conciliar». Puro.
 *
 * Una cuenta con saldo inicial (`cash_accounts.opening_balance_at`) ya tiene
 * explicado todo lo anterior: ese saldo se tomó mirando la cuenta real. Pedir
 * que se concilie octubre en una cuenta que arrancó en diciembre era ruido
 * (Apart CBA, 10/12/2026: «99+ para conciliar» con 145 renglones, 127 de
 * octubre y noviembre). La conciliación se mira por mes, así que arranca el
 * primer día del mes del saldo inicial: lo que pasó ese mes antes del arranque
 * se sigue viendo, pero se resuelve con un toque («ya está en el saldo inicial»).
 */
import { countsInBalance } from "@/lib/cash/control";
import { ymdInTz } from "@/lib/dates";
import { monthRangeIso } from "./periods";

/** El primer instante (en la zona de la organización) del mes en que arrancó el saldo de la cuenta. null = sin saldo inicial: cuenta todo. */
export function reconcileStartIso(openingAtIso: string | null | undefined, tz: string): string | null {
  if (!openingAtIso) return null;
  const t = Date.parse(openingAtIso);
  if (!Number.isFinite(t)) return null;
  return monthRangeIso(ymdInTz(new Date(t), tz).slice(0, 7), tz).fromIso;
}

/** El mes (YYYY-MM) desde el que se concilia la cuenta, o null. */
export function reconcileStartMonth(openingAtIso: string | null | undefined, tz: string): string | null {
  if (!openingAtIso) return null;
  const t = Date.parse(openingAtIso);
  return Number.isFinite(t) ? ymdInTz(new Date(t), tz).slice(0, 7) : null;
}

/**
 * Filtro de PostgREST para `.or(...)` que deja sólo los renglones de estas
 * cuentas desde su arranque (las que no tienen saldo inicial, todos). Las que
 * arrancan el mismo mes comparten una condición. null = no hay cuentas.
 */
export function reconcileLinesFilter(accounts: ReadonlyArray<{ id: string; opening_balance_at?: string | null }>, tz: string): string | null {
  const byStart = new Map<string, string[]>();
  const always: string[] = [];
  for (const a of accounts) {
    const start = reconcileStartIso(a.opening_balance_at, tz);
    if (!start) always.push(a.id);
    else byStart.set(start, [...(byStart.get(start) ?? []), a.id]);
  }
  const parts = [...byStart.entries()].map(([start, ids]) => `and(account_id.in.(${ids.join(",")}),occurred_at.gte.${start})`);
  if (always.length > 0) parts.push(`account_id.in.(${always.join(",")})`);
  return parts.length > 0 ? parts.join(",") : null;
}

/** ¿El renglón cuenta para «sin conciliar»? (la misma regla que el filtro, para lo que ya se trajo). */
export function countsForReconcile(occurredAtIso: string, startIso: string | null): boolean {
  return !startIso || Date.parse(occurredAtIso) >= Date.parse(startIso);
}

/**
 * Dónde cae un renglón respecto del saldo inicial de su cuenta:
 *   - null: después del arranque (lo normal);
 *   - "historia": antes, y cargarlo hoy en Caja no cambia el saldo;
 *   - "arranque": antes, pero cargarlo ahora SÍ sumaría al saldo
 *     (`countsInBalance`: lo cargado después del arranque con fecha de las 24 h
 *     anteriores cuenta, porque una fecha sin hora no dice si fue antes o
 *     después). Esa plata ya está en el saldo inicial: quedaría dos veces.
 */
export function openingPosition(occurredAtIso: string, openingAtIso: string | null | undefined): null | "historia" | "arranque" {
  if (!openingAtIso) return null;
  const at = Date.parse(occurredAtIso);
  const anchor = Date.parse(openingAtIso);
  if (!Number.isFinite(at) || !Number.isFinite(anchor) || at >= anchor) return null;
  // Lo que se cargue hoy se carga después del arranque: ¿sumaría?
  return countsInBalance(occurredAtIso, openingAtIso, openingAtIso) ? "arranque" : "historia";
}
