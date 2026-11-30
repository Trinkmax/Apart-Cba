import "server-only";
import { cbteInfo, isCreditNote, signedTotal } from "../comprobantes";
import { addMonths, lastMonths, monthRangeIso } from "../periods";
import type { AdminDocument, DocKind } from "../types";
import { num } from "../types";
import type { AdminCtx } from "./access";

/**
 * Facturación: lo emitido (que viene de ARCA, por web service o importando
 * «Mis Comprobantes») contra lo cobrado en Caja. Facturado = facturas + notas
 * de débito − notas de crédito.
 */

type EmittedRow = Pick<AdminDocument, "id" | "entity_id" | "cbte_tipo" | "doc_kind" | "letter" | "point_of_sale" | "number" | "issue_date" | "receiver_name" | "receiver_doc" | "currency" | "total_amount" | "cae" | "source" | "arca_status">;

const EMITTED = "id, entity_id, cbte_tipo, doc_kind, letter, point_of_sale, number, issue_date, receiver_name, receiver_doc, currency, total_amount, cae, source, arca_status";

/** Lo que cuenta como cobro del negocio en Caja (no transferencias, ajustes ni devoluciones de depósito). */
const INCOME_CATEGORIES = ["booking_payment", "extra_charge", "rent_collection", "agency_fee", "other", "cleaning", "utilities"];

export type PosTotal = { pointOfSale: number; total: number; count: number; credits: number };

export type InvoicingView = {
  month: string;
  currency: string;
  rows: Array<EmittedRow & { total: number; signed: number; label: string }>;
  total: number;
  count: number;
  creditNotes: number;
  byPointOfSale: PosTotal[];
  /** Facturado por mes, los últimos 12 (del más viejo al más nuevo). */
  trend: Array<{ month: string; total: number }>;
  last12: number;
  /** Cobrado en Caja ese mes (en las cuentas del titular elegido, o en todas). */
  collected: number;
  hasAny: boolean;
  otherCurrencies: Array<{ currency: string; total: number }>;
};

export async function loadInvoicing(ctx: AdminCtx, month: string, entityId: string | null): Promise<InvoicingView> {
  const months = lastMonths(month, 12);
  const from = `${months[0]}-01`;
  const to = `${addMonths(month, 1)}-01`;
  const all: EmittedRow[] = [];
  for (let offset = 0; offset < 60_000; offset += 1000) {
    let q = ctx.admin
      .from("admin_documents")
      .select(EMITTED)
      .eq("organization_id", ctx.orgId)
      .eq("direction", "emitido")
      .eq("status", "confirmado")
      .gte("issue_date", from)
      .lt("issue_date", to);
    if (entityId) q = q.eq("entity_id", entityId);
    const { data, error } = await q.order("issue_date", { ascending: false }).order("number", { ascending: false }).range(offset, offset + 999);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as unknown as EmittedRow[];
    all.push(...page);
    if (page.length < 1000) break;
  }
  const cur = ctx.currency;
  const inCur = all.filter((d) => d.currency === cur);
  const monthRows = all.filter((d) => (d.issue_date ?? "").startsWith(month));
  const monthCur = monthRows.filter((d) => d.currency === cur);

  const byPos = new Map<number, PosTotal>();
  for (const d of monthCur) {
    const key = d.point_of_sale ?? 0;
    const p = byPos.get(key) ?? { pointOfSale: key, total: 0, count: 0, credits: 0 };
    p.total += signedTotal(d);
    if (isCreditNote(d)) p.credits++;
    else p.count++;
    byPos.set(key, p);
  }
  const trendMap = new Map(months.map((m) => [m, 0]));
  for (const d of inCur) {
    const m = (d.issue_date ?? "").slice(0, 7);
    if (trendMap.has(m)) trendMap.set(m, (trendMap.get(m) ?? 0) + signedTotal(d));
  }
  const others = new Map<string, number>();
  for (const d of monthRows) if (d.currency !== cur) others.set(d.currency, (others.get(d.currency) ?? 0) + signedTotal(d));

  // Cobrado: ingresos de Caja del mes, en las cuentas del titular si se eligió uno.
  const range = monthRangeIso(month, ctx.tz);
  let accountIds: string[] | null = null;
  if (entityId) {
    const { data } = await ctx.admin.from("cash_accounts").select("id").eq("organization_id", ctx.orgId).eq("entity_id", entityId);
    accountIds = ((data ?? []) as Array<{ id: string }>).map((a) => a.id);
  }
  let collected = 0;
  if (!accountIds || accountIds.length > 0) {
    for (let offset = 0; offset < 30_000; offset += 1000) {
      let q = ctx.admin
        .from("cash_movements")
        .select("amount")
        .eq("organization_id", ctx.orgId)
        .eq("direction", "in")
        .eq("currency", cur)
        .in("category", INCOME_CATEGORIES)
        .gte("occurred_at", range.fromIso)
        .lt("occurred_at", range.toIso);
      if (accountIds) q = q.in("account_id", accountIds);
      const { data, error } = await q.order("id").range(offset, offset + 999);
      if (error) break;
      const page = (data ?? []) as Array<{ amount: number | string }>;
      for (const r of page) collected += num(r.amount);
      if (page.length < 1000) break;
    }
  }
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const trend = months.map((m) => ({ month: m, total: r2(trendMap.get(m) ?? 0) }));
  return {
    month,
    currency: cur,
    rows: monthRows.map((d) => ({
      ...d,
      total: num(d.total_amount),
      signed: signedTotal(d),
      label: cbteInfo(d.cbte_tipo)?.label ?? kindLabel(d.doc_kind),
    })),
    total: r2(monthCur.reduce((s, d) => s + signedTotal(d), 0)),
    count: monthCur.filter((d) => !isCreditNote(d)).length,
    creditNotes: monthCur.filter((d) => isCreditNote(d)).length,
    byPointOfSale: [...byPos.values()].map((p) => ({ ...p, total: r2(p.total) })).sort((a, b) => b.total - a.total),
    trend,
    last12: r2(trend.reduce((s, t) => s + t.total, 0)),
    collected: r2(collected),
    hasAny: all.length > 0,
    otherCurrencies: [...others.entries()].map(([currency, total]) => ({ currency, total: r2(total) })),
  };
}

function kindLabel(kind: DocKind | null): string {
  return kind === "nota_credito" ? "Nota de crédito" : kind === "nota_debito" ? "Nota de débito" : kind === "recibo" ? "Recibo" : "Factura";
}
