// Finanzas → Gastos fijos / Sueldos (migración 088). Recibe el contexto ya autorizado (Finanzas): el control vive en la página.
import { CalendarClock, Users } from "lucide-react";
import { AskTex } from "@/components/admin/ask-tex";
import { MonthPicker } from "@/components/admin/month-picker";
import { AdminHeader } from "@/components/admin/ui";
import { RecurringBoard, type RecurringView } from "@/components/admin/finance/recurring-board";
import { LiveRefresh } from "@/components/realtime/live-refresh";
import { ymdInTz } from "@/lib/dates";
import { EXPENSE_CASH_CATEGORIES } from "@/lib/admin/categories";
import { aguinaldoFor, monthTotals, paymentCandidates, periodStatus, suggestRecurring, type CandidateMovement, type RecurringKind } from "@/lib/admin/finance/recurring";
import { addMonths, monthLabel, monthName, monthRangeIso, resolveMonth } from "@/lib/admin/periods";
import { num } from "@/lib/admin/types";
import type { AdminCtx } from "@/lib/admin/server/access";
import { loadLabels, toPicker } from "@/lib/admin/server/labels";
import { loadAccounts } from "@/lib/admin/server/ledger";
import { loadRecurring, loadRecurringPayments } from "@/lib/admin/server/recurring";

type MovRow = { id: string; occurred_at: string; amount: number | string; currency: string; description: string | null; admin_category_id: string | null; account: { name: string } | null };

/** Los gastos de la empresa de un rango, para encontrar pagos ya cargados y lo que se repite. */
async function loadCandidates(ctx: AdminCtx, fromMonth: string, toMonth: string): Promise<CandidateMovement[]> {
  const fromIso = monthRangeIso(fromMonth, ctx.tz).fromIso;
  const toIso = new Date(Date.parse(monthRangeIso(toMonth, ctx.tz).toIso) + 12 * 86_400_000).toISOString();
  const out: CandidateMovement[] = [];
  for (let from = 0; from < 5000; from += 1000) {
    const { data } = await ctx.admin
      .from("cash_movements")
      .select("id, occurred_at, amount, currency, description, admin_category_id, account:cash_accounts(name)")
      .eq("organization_id", ctx.orgId)
      .eq("direction", "out")
      .eq("billable_to", "apartcba")
      .in("category", [...EXPENSE_CASH_CATEGORIES])
      .gte("occurred_at", fromIso)
      .lt("occurred_at", toIso)
      .order("occurred_at", { ascending: false })
      .range(from, from + 999);
    const rows = (data ?? []) as unknown as MovRow[];
    for (const r of rows) {
      out.push({ id: r.id, ymd: ymdInTz(new Date(r.occurred_at), ctx.tz), amount: num(r.amount), currency: r.currency, description: r.description, label_id: r.admin_category_id, account_name: r.account?.name?.trim() ?? "—" });
    }
    if (rows.length < 1000) break;
  }
  return out;
}

export async function RecurringScreen({ ctx, kind, sp }: { ctx: AdminCtx; kind: RecurringKind; sp: { mes?: string } }) {
  const currentMonth = ctx.today.slice(0, 7);
  const month = resolveMonth(sp.mes, ctx.today);
  const [all, payments, labels, accounts, movements, linkedRows, members] = await Promise.all([
    loadRecurring(ctx),
    loadRecurringPayments(ctx, addMonths(month, -6), addMonths(month, 1)),
    loadLabels(ctx),
    loadAccounts(ctx),
    loadCandidates(ctx, addMonths(month, -2), month),
    ctx.admin.from("admin_recurring_payments").select("movement_id").eq("organization_id", ctx.orgId).not("movement_id", "is", null).limit(5000),
    kind === "sueldo"
      ? ctx.admin.from("organization_members").select("user_id, role").eq("organization_id", ctx.orgId).eq("active", true).neq("role", "owner_view")
      : Promise.resolve({ data: [] as Array<{ user_id: string; role: string }> }),
  ]);
  const linked = new Set(((linkedRows.data ?? []) as Array<{ movement_id: string }>).map((r) => r.movement_id));
  const items = all.filter((r) => r.kind === kind);
  const labelById = new Map(labels.map((l) => [l.id, l]));
  const accountName = new Map(accounts.map((a) => [a.id, a.name.trim()]));
  const inMonth = movements.filter((m) => m.ymd >= `${month}-01`);

  const views: RecurringView[] = items
    .map((item) => {
      const status = periodStatus(item, month, payments, ctx.today);
      const label = item.category_id ? labelById.get(item.category_id) : undefined;
      return {
        item,
        status,
        aguinaldo: aguinaldoFor(item, month, payments, ctx.today),
        label: label ? { id: label.id, name: label.name, group: label.group_key } : null,
        accountName: item.account_id ? (accountName.get(item.account_id) ?? null) : null,
        candidates: status.state === "pagado" || status.state === "omitido" || status.state === "no_aplica" ? [] : paymentCandidates(item, month, inMonth, status.remaining ?? status.expected, linked),
      };
    })
    .filter((v) => v.status.state !== "no_aplica" || (v.item.active && !v.item.ends_on));

  const totals = monthTotals(items, month, payments, ctx.today, ctx.currency);
  const groupOf = new Map(labels.map((l) => [l.id, l.group_key]));
  const suggestions = suggestRecurring(
    movements.map((m) => ({ ...m, label_group: m.label_id ? (groupOf.get(m.label_id) ?? null) : null })),
    month,
    all,
    linked,
  ).filter((s) => s.kind === kind);

  let team: Array<{ userId: string; name: string }> = [];
  const memberRows = (members.data ?? []) as Array<{ user_id: string; role: string }>;
  if (memberRows.length) {
    const { data: profiles } = await ctx.admin.from("user_profiles").select("user_id, full_name").in("user_id", memberRows.map((m) => m.user_id));
    team = ((profiles ?? []) as Array<{ user_id: string; full_name: string | null }>).map((p) => ({ userId: p.user_id, name: p.full_name?.trim() || "Sin nombre" })).sort((a, b) => a.name.localeCompare(b.name, "es"));
  }

  const isFixed = kind === "fijo";
  return (
    <div className="page-x page-y mx-auto max-w-[1400px] space-y-4 sm:space-y-5">
      <LiveRefresh tables={["cash_movements"]} label="movimiento" labelPlural="movimientos" throttleMs={8_000} />
      <AdminHeader
        icon={isFixed ? CalendarClock : Users}
        title={isFixed ? "Gastos fijos" : "Sueldos"}
        subtitle={
          isFixed
            ? "Lo que se paga todos los meses. Lo marcás pagado y queda en Caja con su etiqueta, en el mes que corresponde."
            : "El equipo, lo que cobra cada uno y si ya se le pagó. Por mes, por hora, con adelantos y aguinaldo."
        }
        actions={
          <>
            {ctx.organization.tex_enabled ? (
              <AskTex prompt={isFixed ? `¿Qué gastos fijos faltan pagar en ${monthLabel(month)}?` : `¿A quién del equipo le falta cobrar ${monthName(month)}? ¿Y el aguinaldo?`}>Preguntale a Tex</AskTex>
            ) : null}
            <MonthPicker month={month} currentMonth={currentMonth} />
          </>
        }
      />
      <RecurringBoard
        kind={kind}
        month={month}
        today={ctx.today}
        currency={ctx.currency}
        views={views}
        totals={totals}
        suggestions={suggestions}
        labels={toPicker(labels)}
        accounts={accounts.map((a) => ({ id: a.id, name: a.name.trim(), currency: a.currency, isDefault: Boolean(a.is_expense_default) }))}
        team={team}
      />
    </div>
  );
}
