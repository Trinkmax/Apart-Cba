// Pantalla de Administración. Recibe el contexto ya autorizado: el control de acceso vive en la página que la usa.
import { Receipt } from "lucide-react";
import { AskTex } from "@/components/admin/ask-tex";
import { ExpensesView } from "@/components/admin/expenses/expenses-view";
import { MonthPicker } from "@/components/admin/month-picker";
import { AdminHeader, Delta, money } from "@/components/admin/ui";
import { can } from "@/lib/permissions";
import { CATEGORY_GROUPS } from "@/lib/admin/categories";
import { plural } from "@/lib/admin/labels";
import { addMonths, monthLabel, monthName, monthRangeIso, percentChange, resolveMonth } from "@/lib/admin/periods";
import { currenciesOf, summarizeExpenses } from "@/lib/admin/summary";
import type { AdminCtx } from "@/lib/admin/server/access";
import { loadAccounts, loadCategories, loadSuppliers, loadUnitOptions } from "@/lib/admin/server/ledger";
import { loadExpenses } from "@/lib/admin/server/queries";

const VIEWS = ["todos", "sin_rubro", "sin_comprobante", "propietarios"] as const;

export async function ExpensesScreen({ ctx, sp }: { ctx: AdminCtx; sp: { mes?: string; ver?: string; grupo?: string } }) {
  const currentMonth = ctx.today.slice(0, 7);
  const month = resolveMonth(sp.mes, ctx.today);
  const prev = addMonths(month, -1);
  const [categories, suppliers, accounts, units] = await Promise.all([loadCategories(ctx), loadSuppliers(ctx), loadAccounts(ctx), loadUnitOptions(ctx)]);
  const all = await loadExpenses(ctx, { fromIso: monthRangeIso(prev, ctx.tz).fromIso, toIso: monthRangeIso(month, ctx.tz).toIso }, { categories, suppliers });
  const rows = all.filter((e) => e.ymd.startsWith(month));
  const currencies = currenciesOf(rows, ctx.currency);
  const cur = currencies[0] ?? ctx.currency;
  const summary = summarizeExpenses(rows, cur);
  const previous = summarizeExpenses(all.filter((e) => e.ymd.startsWith(prev)), cur);
  const view = (VIEWS as readonly string[]).includes(sp.ver ?? "") ? (sp.ver as (typeof VIEWS)[number]) : "todos";
  const group = sp.grupo === "sin_rubro" || (CATEGORY_GROUPS as readonly string[]).includes(sp.grupo ?? "") ? (sp.grupo as string) : null;

  return (
    <div className="page-x page-y mx-auto max-w-[1600px] space-y-4 sm:space-y-5">
      <AdminHeader
        icon={Receipt}
        title="Gastos"
        subtitle="Cada egreso de Caja que es un gasto, con su etiqueta y su comprobante. Las etiquetas las pone Tex; si duda, pregunta."
        actions={
          <>
            {ctx.organization.tex_enabled ? <AskTex prompt={`¿En qué gastamos más en ${monthLabel(month)} y qué subió contra el mes anterior?`}>Preguntale a Tex</AskTex> : null}
            <MonthPicker month={month} currentMonth={currentMonth} />
          </>
        }
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border bg-card p-4">
          <p className="text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">Gasto del negocio</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{money(summary.own, cur)}</p>
          <p className="mt-1">
            <Delta pct={percentChange(summary.own, previous.own)} suffix={`que en ${monthName(prev)}`} />
          </p>
        </div>
        <div className="rounded-2xl border bg-card p-4">
          <p className="text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">Por cuenta de propietarios</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{money(summary.recoverable, cur)}</p>
          <p className="mt-1 text-[12px] text-muted-foreground">{summary.recoverableCount ? `${plural(summary.recoverableCount, "gasto", "gastos")} que se descuentan en las liquidaciones` : "Nada este mes"}</p>
        </div>
        <div className="rounded-2xl border bg-card p-4">
          <p className="text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">Para ordenar</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{summary.withoutCategory + summary.withoutDocument === 0 ? "Todo en orden" : summary.withoutCategory}</p>
          <p className="mt-1 text-[12px] text-muted-foreground">
            {summary.withoutCategory + summary.withoutDocument === 0 ? "Todos con etiqueta y comprobante" : `sin etiqueta · ${plural(summary.withoutDocument, "sin comprobante", "sin comprobante")}`}
          </p>
        </div>
      </div>

      <ExpensesView
        key={month}
        rows={rows}
        month={month}
        today={ctx.today}
        categories={categories.filter((c) => (c.kind ?? "gasto") === "gasto").map((c) => ({ id: c.id, name: c.name, group_key: c.group_key, active: c.active }))}
        accounts={accounts.map((a) => ({ id: a.id, name: a.name, currency: a.currency, is_expense_default: a.is_expense_default }))}
        units={units.map((u) => ({ id: u.id, code: u.code, name: u.name }))}
        suppliers={suppliers.map((s) => s.name)}
        initialView={view}
        initialGroup={group}
        canWrite={can(ctx.role, "administracion", "create")}
        canDelete={can(ctx.role, "administracion", "delete")}
      />
    </div>
  );
}
