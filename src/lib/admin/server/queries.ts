import "server-only";
import { ymdInTz } from "@/lib/dates";
import type { CashAccount } from "@/lib/types/database";
import { EXPENSE_CASH_CATEGORIES } from "../categories";
import { isCreditNote, signedTotal } from "../comprobantes";
import type { AdminNavCounts } from "../nav";
import { addMonths, lastMonths, monthRangeIso } from "../periods";
import { balancesByHolder, currenciesOf, monthlyTrend, summarizeExpenses, type ExpenseRow, type ExpenseSummary, type HolderBalance, type MonthPoint } from "../summary";
import type { AdminArcaCredential, AdminCategory, AdminDocument, AdminEntity, AdminMpConnection, AdminSupplier, CategoryGroup, DocDirection, DocStatus } from "../types";
import { num } from "../types";
import type { AdminCtx } from "./access";
import { DOC_COLUMNS } from "./documents";
import { loadAccounts, loadBalances, loadCategories, loadEntities, loadSuppliers } from "./ledger";
import { periodStatus } from "../finance/recurring";
import { loadRecurring, loadRecurringPayments } from "./recurring";

/** Las fuentes que una persona sube (lo importado de ARCA va aparte: no es «bandeja»). */
export const UPLOADED_SOURCES = ["archivo", "camara", "qr", "manual", "tex"] as const;

type MovementRow = {
  id: string;
  occurred_at: string;
  amount: number | string;
  currency: string;
  category: string;
  admin_category_id: string | null;
  supplier_id: string | null;
  account_id: string;
  description: string | null;
  unit_id: string | null;
  billable_to: "apartcba" | "owner" | "guest";
  ref_type: string | null;
  account: { name: string; entity_id: string | null } | null;
  unit: { code: string } | null;
  owner: { full_name: string } | null;
};

const EXPENSE_SELECT =
  "id, occurred_at, amount, currency, category, admin_category_id, supplier_id, account_id, description, unit_id, billable_to, ref_type, account:cash_accounts(name, entity_id), unit:units(code), owner:owners(full_name)";

/** Los gastos (egresos de Caja que no son transferencias ni liquidaciones) de un rango, con rubro, proveedor y comprobante. */
export async function loadExpenses(
  ctx: AdminCtx,
  range: { fromIso: string; toIso: string },
  lists?: { categories: AdminCategory[]; suppliers: AdminSupplier[] },
): Promise<ExpenseRow[]> {
  const rows: MovementRow[] = [];
  for (let from = 0; from < 20_000; from += 1000) {
    const { data, error } = await ctx.admin
      .from("cash_movements")
      .select(EXPENSE_SELECT)
      .eq("organization_id", ctx.orgId)
      .eq("direction", "out")
      .in("category", [...EXPENSE_CASH_CATEGORIES])
      .gte("occurred_at", range.fromIso)
      .lt("occurred_at", range.toIso)
      .order("occurred_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as unknown as MovementRow[];
    rows.push(...page);
    if (page.length < 1000) break;
  }
  const [categories, suppliers] = lists ? [lists.categories, lists.suppliers] : await Promise.all([loadCategories(ctx), loadSuppliers(ctx)]);
  const catById = new Map(categories.map((c) => [c.id, c]));
  const supById = new Map(suppliers.map((s) => [s.id, s]));

  const docByMovement = new Map<string, string>();
  const labelBy = new Map<string, { status: string; source: string | null; reason: string | null }>();
  for (let i = 0; i < rows.length; i += 300) {
    const ids = rows.slice(i, i + 300).map((r) => r.id);
    const [{ data }, labels] = await Promise.all([
      ctx.admin.from("admin_documents").select("id, movement_id").eq("organization_id", ctx.orgId).neq("status", "descartado").in("movement_id", ids),
      ctx.admin.from("admin_movement_labels").select("movement_id, status, source, reason").eq("organization_id", ctx.orgId).in("movement_id", ids),
    ]);
    for (const d of (data ?? []) as Array<{ id: string; movement_id: string | null }>) if (d.movement_id) docByMovement.set(d.movement_id, d.id);
    for (const l of (labels.data ?? []) as Array<{ movement_id: string; status: string; source: string | null; reason: string | null }>) labelBy.set(l.movement_id, l);
  }

  return rows.map((r) => {
    const cat = r.admin_category_id ? catById.get(r.admin_category_id) : undefined;
    return {
      id: r.id,
      occurred_at: r.occurred_at,
      ymd: ymdInTz(new Date(r.occurred_at), ctx.tz),
      amount: num(r.amount),
      currency: r.currency,
      cash_category: r.category,
      category_id: cat?.id ?? null,
      category_name: cat?.name ?? null,
      group_key: (cat?.group_key as CategoryGroup | undefined) ?? null,
      supplier_id: r.supplier_id,
      supplier_name: r.supplier_id ? (supById.get(r.supplier_id)?.name ?? null) : null,
      account_id: r.account_id,
      account_name: r.account?.name ?? "—",
      entity_id: r.account?.entity_id ?? null,
      description: r.description,
      unit_id: r.unit_id,
      unit_code: r.unit?.code ?? null,
      billable_to: r.billable_to,
      owner_name: r.owner?.full_name ?? null,
      document_id: docByMovement.get(r.id) ?? null,
      managed_by: r.ref_type?.startsWith("rental_") ? "alquileres" : r.ref_type === "ticket" ? "ticket" : null,
      label_source: cat ? ((labelBy.get(r.id)?.source as ExpenseRow["label_source"]) ?? "persona") : null,
      label_reason: cat ? (labelBy.get(r.id)?.reason ?? null) : null,
      label_doubt: !cat && labelBy.get(r.id)?.status === "duda",
    };
  });
}

// ── Contadores de la barra de pestañas ───────────────────────────────────────

export async function loadNavCounts(ctx: AdminCtx, opts: { finance?: boolean } = {}): Promise<AdminNavCounts> {
  const { fromIso, toIso } = monthRangeIso(ctx.today.slice(0, 7), ctx.tz);
  const month = ctx.today.slice(0, 7);
  const [docs, lines, uncategorized, doubts, pendingFixed] = await Promise.all([
    ctx.admin
      .from("admin_documents")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", ctx.orgId)
      .in("status", ["revisar", "procesando"])
      .in("source", [...UPLOADED_SOURCES]),
    ctx.admin.from("admin_statement_lines").select("id", { count: "exact", head: true }).eq("organization_id", ctx.orgId).eq("match_status", "pendiente"),
    ctx.admin
      .from("cash_movements")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", ctx.orgId)
      .eq("direction", "out")
      .eq("billable_to", "apartcba")
      .in("category", [...EXPENSE_CASH_CATEGORIES])
      .is("admin_category_id", null)
      .gte("occurred_at", fromIso)
      .lt("occurred_at", toIso),
    ctx.admin.from("admin_movement_labels").select("movement_id", { count: "exact", head: true }).eq("organization_id", ctx.orgId).eq("status", "duda"),
    opts.finance
      ? Promise.all([loadRecurring(ctx), loadRecurringPayments(ctx, addMonths(month, -3), month)]).then(
          ([items, payments]) =>
            items.filter((r) => {
              const s = periodStatus(r, month, payments, ctx.today);
              return s.state === "pendiente" || s.state === "vencido" || s.state === "parcial";
            }).length,
        )
      : Promise.resolve(0),
  ]);
  return { comprobantes: docs.count ?? 0, conciliacion: lines.count ?? 0, gastos: uncategorized.count ?? 0, dudas: doubts.count ?? 0, fijos: pendingFixed };
}

// ── Comprobantes ─────────────────────────────────────────────────────────────

export type DocListItem = Pick<
  AdminDocument,
  | "id"
  | "direction"
  | "status"
  | "source"
  | "doc_kind"
  | "letter"
  | "cbte_tipo"
  | "point_of_sale"
  | "number"
  | "issue_date"
  | "due_date"
  | "issuer_name"
  | "issuer_cuit"
  | "receiver_name"
  | "receiver_doc"
  | "currency"
  | "total_amount"
  | "arca_status"
  | "file_mime"
  | "file_name"
  | "description"
  | "category_id"
  | "supplier_id"
  | "entity_id"
  | "movement_id"
  | "extraction_error"
  | "duplicate_of"
  | "created_at"
> & { has_file: boolean; confidence: "alta" | "media" | "baja" | null; warnings: number };

const LIST_COLUMNS =
  "id, direction, status, source, doc_kind, letter, cbte_tipo, point_of_sale, number, issue_date, due_date, issuer_name, issuer_cuit, receiver_name, receiver_doc, currency, total_amount, arca_status, file_path, file_mime, file_name, description, category_id, supplier_id, entity_id, movement_id, extraction_error, duplicate_of, created_at, extraction";

type ListRow = Omit<DocListItem, "has_file" | "confidence" | "warnings"> & { file_path: string | null; extraction: AdminDocument["extraction"] };

function toListItem(r: ListRow): DocListItem {
  const { file_path, extraction, ...rest } = r;
  return {
    ...rest,
    total_amount: r.total_amount === null ? null : num(r.total_amount),
    has_file: Boolean(file_path),
    confidence: extraction?.confianza ?? null,
    warnings: extraction?.avisos?.length ?? 0,
  };
}

export type DocFilter = {
  view: "bandeja" | "por_pagar" | "confirmados" | "arca" | "descartados";
  q?: string;
  limit?: number;
};

/** Los comprobantes de una vista. La bandeja trae lo subido sin confirmar, lo más nuevo primero. */
export async function listDocuments(ctx: AdminCtx, filter: DocFilter): Promise<{ rows: DocListItem[]; total: number }> {
  let q = ctx.admin.from("admin_documents").select(LIST_COLUMNS, { count: "exact" }).eq("organization_id", ctx.orgId).eq("direction", "recibido");
  if (filter.view === "bandeja") q = q.in("status", ["procesando", "revisar"]).in("source", [...UPLOADED_SOURCES]);
  else if (filter.view === "arca") q = q.eq("status", "revisar").in("source", ["arca_csv", "arca_ws"]);
  else if (filter.view === "por_pagar") q = q.eq("status", "confirmado").is("movement_id", null).neq("doc_kind", "nota_credito");
  else if (filter.view === "confirmados") q = q.eq("status", "confirmado");
  else q = q.eq("status", "descartado");

  const text = (filter.q ?? "").replace(/[%,()]/g, " ").trim().slice(0, 80);
  if (text) {
    const digits = text.replace(/\D/g, "");
    const parts = [`issuer_name.ilike.%${text}%`, `description.ilike.%${text}%`, `file_name.ilike.%${text}%`];
    if (digits.length >= 3 && digits.length <= 11) parts.push(`issuer_cuit.ilike.%${digits}%`);
    if (digits.length >= 1 && digits.length <= 8) parts.push(`number.eq.${Number(digits)}`);
    q = q.or(parts.join(","));
  }
  const order = filter.view === "por_pagar" ? "due_date" : filter.view === "confirmados" ? "issue_date" : "created_at";
  const { data, count, error } = await q
    .order(order, { ascending: filter.view === "por_pagar", nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(Math.min(filter.limit ?? 120, 300));
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as unknown as ListRow[]).map(toListItem);
  return { rows, total: count ?? rows.length };
}

export async function documentCounts(ctx: AdminCtx): Promise<Record<DocFilter["view"], number>> {
  const base = () => ctx.admin.from("admin_documents").select("id", { count: "exact", head: true }).eq("organization_id", ctx.orgId).eq("direction", "recibido");
  const [bandeja, arca, porPagar, confirmados, descartados] = await Promise.all([
    base().in("status", ["procesando", "revisar"]).in("source", [...UPLOADED_SOURCES]),
    base().eq("status", "revisar").in("source", ["arca_csv", "arca_ws"]),
    base().eq("status", "confirmado").is("movement_id", null).neq("doc_kind", "nota_credito"),
    base().eq("status", "confirmado"),
    base().eq("status", "descartado"),
  ]);
  return { bandeja: bandeja.count ?? 0, arca: arca.count ?? 0, por_pagar: porPagar.count ?? 0, confirmados: confirmados.count ?? 0, descartados: descartados.count ?? 0 };
}

export async function loadDocumentsByIds(ctx: AdminCtx, ids: string[]): Promise<DocListItem[]> {
  if (ids.length === 0) return [];
  const { data } = await ctx.admin.from("admin_documents").select(LIST_COLUMNS).eq("organization_id", ctx.orgId).in("id", ids.slice(0, 100));
  return ((data ?? []) as unknown as ListRow[]).map(toListItem);
}

// ── Resumen ──────────────────────────────────────────────────────────────────

export type Payable = { id: string; title: string; supplier: string | null; due_date: string | null; total: number; currency: string; overdue: boolean };

export type OverviewData = {
  month: string;
  currency: string;
  currencies: string[];
  current: ExpenseSummary;
  previous: ExpenseSummary;
  /** Gastos en otras monedas (USD…), resumidos aparte. */
  others: ExpenseSummary[];
  trend: MonthPoint[];
  holders: HolderBalance[];
  todo: {
    toReview: number;
    fromArca: number;
    pendingLines: number;
    withoutCategory: number;
    withoutDocument: number;
    payables: Payable[];
    unassignedAccounts: number;
  };
  invoicing: { total: number; count: number; hasData: boolean };
  setup: { entities: number; categories: number; accounts: number; mpConnections: number; arcaReady: boolean };
  connections: { mp: Array<Pick<AdminMpConnection, "id" | "nickname" | "status" | "last_sync_at" | "last_sync_error">>; arca: Array<Pick<AdminArcaCredential, "id" | "status" | "certificate_not_after" | "entity_id">> };
};

export async function loadOverview(ctx: AdminCtx, month: string): Promise<OverviewData> {
  const months = lastMonths(month, 6);
  const range = { fromIso: monthRangeIso(months[0], ctx.tz).fromIso, toIso: monthRangeIso(month, ctx.tz).toIso };
  const [entities, categories, suppliers, accounts, balances] = await Promise.all([
    loadEntities(ctx),
    loadCategories(ctx),
    loadSuppliers(ctx),
    loadAccounts(ctx),
    loadBalances(ctx),
  ]);
  const monthRange = monthRangeIso(month, ctx.tz);
  const [expenses, counts, docCounts, payablesRes, emitted, mp, arca] = await Promise.all([
    loadExpenses(ctx, range, { categories, suppliers }),
    loadNavCounts(ctx),
    documentCounts(ctx),
    ctx.admin
      .from("admin_documents")
      .select("id, doc_kind, letter, cbte_tipo, point_of_sale, number, issuer_name, due_date, total_amount, currency")
      .eq("organization_id", ctx.orgId)
      .eq("direction", "recibido")
      .eq("status", "confirmado")
      .is("movement_id", null)
      .neq("doc_kind", "nota_credito")
      .order("due_date", { ascending: true, nullsFirst: false })
      .limit(8),
    ctx.admin
      .from("admin_documents")
      .select("cbte_tipo, doc_kind, total_amount, currency")
      .eq("organization_id", ctx.orgId)
      .eq("direction", "emitido")
      .eq("status", "confirmado")
      .gte("issue_date", `${month}-01`)
      .lt("issue_date", `${addMonths(month, 1)}-01`)
      .limit(5000),
    ctx.admin.from("admin_mp_connections").select("id, nickname, status, last_sync_at, last_sync_error").eq("organization_id", ctx.orgId).neq("status", "desconectada"),
    ctx.admin.from("admin_arca_credentials").select("id, status, certificate_not_after, entity_id").eq("organization_id", ctx.orgId),
  ]);

  const thisMonth = expenses.filter((e) => e.ymd.startsWith(month));
  const prevMonth = expenses.filter((e) => e.ymd.startsWith(addMonths(month, -1)));
  const currencies = currenciesOf(thisMonth.length ? thisMonth : expenses, ctx.currency);
  const main = currencies.includes(ctx.currency) ? ctx.currency : (currencies[0] ?? ctx.currency);
  const current = summarizeExpenses(thisMonth, main);
  const emittedRows = (emitted.data ?? []) as Array<{ cbte_tipo: number | null; doc_kind: AdminDocument["doc_kind"]; total_amount: number | string | null; currency: string }>;
  const payables = ((payablesRes.data ?? []) as Array<Pick<AdminDocument, "id" | "doc_kind" | "issuer_name" | "due_date" | "total_amount" | "currency">>).map((d) => ({
    id: d.id,
    title: d.issuer_name ?? "Comprobante",
    supplier: d.issuer_name,
    due_date: d.due_date,
    total: num(d.total_amount),
    currency: d.currency,
    overdue: Boolean(d.due_date && d.due_date < ctx.today),
  }));
  void monthRange;

  return {
    month,
    currency: main,
    currencies,
    current,
    previous: summarizeExpenses(prevMonth, main),
    others: currencies.filter((c) => c !== main).map((c) => summarizeExpenses(thisMonth, c)),
    trend: monthlyTrend(expenses, months, main),
    holders: balancesByHolder(accounts as CashAccount[], balances, entities),
    todo: {
      toReview: docCounts.bandeja,
      fromArca: docCounts.arca,
      pendingLines: counts.conciliacion,
      withoutCategory: current.withoutCategory,
      withoutDocument: current.withoutDocument,
      payables,
      unassignedAccounts: (accounts as CashAccount[]).filter((a) => !a.entity_id).length,
    },
    invoicing: {
      total: emittedRows.filter((d) => d.currency === main).reduce((s, d) => s + signedTotal(d), 0),
      count: emittedRows.filter((d) => !isCreditNote(d)).length,
      hasData: emittedRows.length > 0,
    },
    setup: {
      entities: entities.length,
      categories: categories.length,
      accounts: accounts.length,
      mpConnections: (mp.data ?? []).length,
      arcaReady: ((arca.data ?? []) as Array<{ status: string }>).some((c) => c.status === "lista"),
    },
    connections: {
      mp: (mp.data ?? []) as OverviewData["connections"]["mp"],
      arca: (arca.data ?? []) as OverviewData["connections"]["arca"],
    },
  };
}

export type DocView = AdminDocument & { doc_status_label?: never };
export type { AdminEntity, DocDirection, DocStatus };
export { DOC_COLUMNS };
