/**
 * Las cuentas del módulo: sumar gastos por rubro, por proveedor y por mes, y
 * repartir la plata por titular. Puro, con tests. Nunca mezcla monedas.
 */
import { CATEGORY_GROUPS, GROUP_META } from "./categories";
import type { CategoryGroup } from "./types";

export type ExpenseRow = {
  id: string;
  occurred_at: string;
  /** Día local de la organización. */
  ymd: string;
  amount: number;
  currency: string;
  cash_category: string;
  category_id: string | null;
  category_name: string | null;
  group_key: CategoryGroup | null;
  supplier_id: string | null;
  supplier_name: string | null;
  account_id: string;
  account_name: string;
  entity_id: string | null;
  description: string | null;
  unit_id: string | null;
  unit_code: string | null;
  billable_to: "apartcba" | "owner" | "guest";
  owner_name: string | null;
  document_id: string | null;
  /** Lo maneja otro módulo (Alquileres, un ticket): se edita desde ahí. */
  managed_by: "alquileres" | "ticket" | null;
  /** Quién puso la etiqueta (088): una persona, Tex (o su regla), el comprobante o el gasto fijo. */
  label_source?: "persona" | "tex" | "regla" | "comprobante" | "fijo" | null;
  /** Por qué la eligió Tex (cuando la eligió Tex). */
  label_reason?: string | null;
  /** Tex tiene una duda sobre este gasto. */
  label_doubt?: boolean;
};

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** A cargo del negocio (lo demás se recupera: se le descuenta al propietario o lo paga el huésped). */
export const isOwnExpense = (r: Pick<ExpenseRow, "billable_to">) => r.billable_to === "apartcba";

export type GroupTotal = {
  group: CategoryGroup | "sin_rubro";
  label: string;
  color: string;
  total: number;
  count: number;
  /** 0–100 sobre el total de la moneda. */
  share: number;
  categories: Array<{ id: string | null; name: string; total: number; count: number }>;
};

export type ExpenseSummary = {
  currency: string;
  /** Gasto propio del negocio. */
  own: number;
  ownCount: number;
  /** Pagado por cuenta de propietarios o huéspedes (se recupera). */
  recoverable: number;
  recoverableCount: number;
  groups: GroupTotal[];
  suppliers: Array<{ id: string | null; name: string; total: number; count: number }>;
  withoutCategory: number;
  withoutDocument: number;
};

const NO_GROUP = { label: "Sin rubro", color: "#d4d4d8" };

/**
 * Resume los gastos de UNA moneda. Los totales por rubro y por proveedor
 * cuentan sólo el gasto propio: lo que se paga por cuenta de un propietario no
 * es un costo del negocio.
 */
export function summarizeExpenses(rows: readonly ExpenseRow[], currency: string): ExpenseSummary {
  const inCurrency = rows.filter((r) => r.currency === currency);
  const own = inCurrency.filter(isOwnExpense);
  const recoverable = inCurrency.filter((r) => !isOwnExpense(r));
  const ownTotal = own.reduce((s, r) => s + r.amount, 0);

  const groupMap = new Map<string, { total: number; count: number; cats: Map<string, { id: string | null; name: string; total: number; count: number }> }>();
  const supplierMap = new Map<string, { id: string | null; name: string; total: number; count: number }>();
  for (const r of own) {
    const gKey = r.group_key ?? "sin_rubro";
    const g = groupMap.get(gKey) ?? { total: 0, count: 0, cats: new Map() };
    g.total += r.amount;
    g.count++;
    const cKey = r.category_id ?? "none";
    const c = g.cats.get(cKey) ?? { id: r.category_id, name: r.category_name ?? "Sin rubro", total: 0, count: 0 };
    c.total += r.amount;
    c.count++;
    g.cats.set(cKey, c);
    groupMap.set(gKey, g);

    if (r.supplier_id) {
      const s = supplierMap.get(r.supplier_id) ?? { id: r.supplier_id, name: r.supplier_name ?? "Proveedor", total: 0, count: 0 };
      s.total += r.amount;
      s.count++;
      supplierMap.set(r.supplier_id, s);
    }
  }

  const order = [...CATEGORY_GROUPS, "sin_rubro"] as const;
  const groups: GroupTotal[] = order
    .filter((k) => groupMap.has(k))
    .map((k) => {
      const g = groupMap.get(k)!;
      const meta = k === "sin_rubro" ? NO_GROUP : GROUP_META[k];
      return {
        group: k,
        label: meta.label,
        color: meta.color,
        total: r2(g.total),
        count: g.count,
        share: ownTotal > 0 ? Math.round((g.total / ownTotal) * 1000) / 10 : 0,
        categories: [...g.cats.values()].map((c) => ({ ...c, total: r2(c.total) })).sort((a, b) => b.total - a.total),
      };
    })
    .sort((a, b) => b.total - a.total);

  return {
    currency,
    own: r2(ownTotal),
    ownCount: own.length,
    recoverable: r2(recoverable.reduce((s, r) => s + r.amount, 0)),
    recoverableCount: recoverable.length,
    groups,
    suppliers: [...supplierMap.values()].map((s) => ({ ...s, total: r2(s.total) })).sort((a, b) => b.total - a.total),
    withoutCategory: own.filter((r) => !r.category_id).length,
    withoutDocument: own.filter((r) => !r.document_id).length,
  };
}

/** Las monedas que aparecen, la principal primero y después por cantidad de gastos. */
export function currenciesOf(rows: ReadonlyArray<{ currency: string }>, main: string): string[] {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.currency, (counts.get(r.currency) ?? 0) + 1);
  return [...counts.keys()].sort((a, b) => (a === main ? -1 : b === main ? 1 : (counts.get(b) ?? 0) - (counts.get(a) ?? 0)));
}

export type MonthPoint = { month: string; own: number; recoverable: number };

/** Gasto propio y recuperable por mes, para una moneda (meses sin gastos = 0). */
export function monthlyTrend(rows: ReadonlyArray<Pick<ExpenseRow, "ymd" | "amount" | "currency" | "billable_to">>, months: readonly string[], currency: string): MonthPoint[] {
  const map = new Map(months.map((m) => [m, { month: m, own: 0, recoverable: 0 }]));
  for (const r of rows) {
    if (r.currency !== currency) continue;
    const p = map.get(r.ymd.slice(0, 7));
    if (!p) continue;
    if (isOwnExpense(r)) p.own += r.amount;
    else p.recoverable += r.amount;
  }
  return months.map((m) => {
    const p = map.get(m)!;
    return { month: m, own: r2(p.own), recoverable: r2(p.recoverable) };
  });
}

export type HolderBalance = {
  entityId: string | null;
  name: string;
  color: string;
  kind: "sociedad" | "persona" | "sin_titular";
  accounts: number;
  /** Saldo por moneda. */
  balances: Record<string, number>;
};

/** Cuánta plata tiene cada titular (por moneda), la sociedad primero y «sin titular» al final. */
export function balancesByHolder(
  accounts: ReadonlyArray<{ id: string; currency: string; entity_id?: string | null }>,
  balances: Readonly<Record<string, number>>,
  entities: ReadonlyArray<{ id: string; name: string; kind: "sociedad" | "persona"; color: string | null; is_primary: boolean }>,
): HolderBalance[] {
  const byId = new Map(entities.map((e) => [e.id, e]));
  const out = new Map<string, HolderBalance>();
  for (const a of accounts) {
    const e = a.entity_id ? byId.get(a.entity_id) : undefined;
    const key = e?.id ?? "none";
    const h = out.get(key) ?? {
      entityId: e?.id ?? null,
      name: e?.name ?? "Sin titular",
      color: e?.color ?? "#a1a1aa",
      kind: e?.kind ?? ("sin_titular" as const),
      accounts: 0,
      balances: {},
    };
    h.accounts++;
    h.balances[a.currency] = r2((h.balances[a.currency] ?? 0) + (balances[a.id] ?? 0));
    out.set(key, h);
  }
  const rank = (h: HolderBalance) => (h.kind === "sin_titular" ? 3 : h.kind === "sociedad" ? 0 : 1);
  const primary = entities.find((e) => e.is_primary)?.id;
  return [...out.values()].sort((a, b) => {
    if (a.entityId === primary) return -1;
    if (b.entityId === primary) return 1;
    return rank(a) - rank(b) || a.name.localeCompare(b.name, "es");
  });
}
