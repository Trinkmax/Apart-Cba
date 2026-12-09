// Pantalla de Finanzas → Resultados (migración 088). Recibe el contexto ya autorizado (Finanzas): el control vive en la página.
import { Suspense } from "react";
import { AlertTriangle, ChevronDown, LineChart, Settings2 } from "lucide-react";
import { AskTex } from "@/components/admin/ask-tex";
import { MonthPicker } from "@/components/admin/month-picker";
import { AdminHeader, Panel, money } from "@/components/admin/ui";
import { BreakEvenPanel, ExpenseBreakdown, FinanceCascade, FinanceHero, OutsidePanel, PendingPanel } from "@/components/admin/finance/finance-panels";
import { FinanceAccessDialog, type TeamMember } from "@/components/admin/finance/finance-access";
import { FIN_VARS } from "@/components/admin/finance/fin-style";
import { TrendChart } from "@/components/admin/finance/trend-chart";
import { DoubtsCard } from "@/components/admin/labels/doubts-card";
import { LiveRefresh } from "@/components/realtime/live-refresh";
import { cn } from "@/lib/utils";
import { monthBounds, monthLabel, monthName, resolveMonth } from "@/lib/admin/periods";
import type { AdminCtx } from "@/lib/admin/server/access";
import { loadFinanceMembers } from "@/lib/admin/server/finance";
import { loadLabels, toPicker } from "@/lib/admin/server/labels";
import { loadDoubts, loadFinanceMonth, loadFinanceTrend } from "@/lib/admin/server/pnl-loader";

const HOW_IT_WORKS = [
  "Lo que dejan las reservas sale del mismo cálculo que Resultados: la comisión y la diferencia de tarifa de las reservas liquidadas, más la comisión estimada (≈) de las que todavía no se liquidaron. Una estadía corta cuenta en el mes de su salida; un mensual, por las noches del mes.",
  "Otros ingresos: lo que entra a Caja a nombre de la empresa y no es el cobro de una reserva (limpieza cobrada, cochera, honorarios de Tradicionales…), según su etiqueta.",
  "Gastos: los egresos de Caja a cargo de la empresa. Lo que se paga por cuenta de un propietario o un huésped se recupera: no es gasto.",
  "Fijo o variable lo dice la etiqueta. Un gasto fijo o un sueldo cuenta en el mes al que corresponde aunque se pague después.",
  "Retiros y aportes de socios, garantías, fondos a rendir y cambio de moneda mueven plata pero no son ganancia ni gasto: van aparte.",
  "Cada gasto lleva una etiqueta: la pone Tex sola cuando se carga, y si duda, pregunta. Lo que contesta una persona, Tex lo aprende.",
];

async function loadTeam(ctx: AdminCtx): Promise<TeamMember[]> {
  const [{ data: members }, access] = await Promise.all([
    ctx.admin.from("organization_members").select("user_id, role, active").eq("organization_id", ctx.orgId).eq("active", true).neq("role", "owner_view"),
    loadFinanceMembers(ctx.orgId),
  ]);
  const rows = (members ?? []) as Array<{ user_id: string; role: string }>;
  const ids = rows.map((m) => m.user_id);
  const { data: profiles } = ids.length ? await ctx.admin.from("user_profiles").select("user_id, full_name").in("user_id", ids) : { data: [] };
  const name = new Map(((profiles ?? []) as Array<{ user_id: string; full_name: string | null }>).map((p) => [p.user_id, p.full_name?.trim() || "Sin nombre"]));
  return rows
    .filter((m) => m.role === "admin" || m.role === "recepcion")
    .map((m) => ({ userId: m.user_id, name: name.get(m.user_id) ?? "Sin nombre", role: m.role, hasAccess: access.includes(m.user_id), isYou: m.user_id === ctx.userId }))
    .sort((a, b) => Number(b.hasAccess) - Number(a.hasAccess) || a.name.localeCompare(b.name, "es"));
}

async function TrendSection({ ctx, month, currentMonth }: { ctx: AdminCtx; month: string; currentMonth: string }) {
  const points = await loadFinanceTrend(ctx, month, 6);
  return <TrendChart points={points} currency={ctx.currency} currentMonth={currentMonth} selected={month} />;
}

export async function FinanceResultsScreen({ ctx, sp }: { ctx: AdminCtx; sp: { mes?: string } }) {
  const currentMonth = ctx.today.slice(0, 7);
  const month = resolveMonth(sp.mes, ctx.today);
  const monthParam = month === currentMonth ? undefined : month;
  const isCurrent = month === currentMonth;
  const [data, doubts, labels, team] = await Promise.all([loadFinanceMonth(ctx, month), loadDoubts(ctx, 20), loadLabels(ctx), loadTeam(ctx)]);
  const { pnl } = data;
  const texOn = Boolean(ctx.organization.tex_enabled);

  return (
    <div className={cn("page-x page-y mx-auto max-w-[1600px] space-y-4 sm:space-y-5", FIN_VARS)}>
      <LiveRefresh tables={["cash_movements", "bookings"]} label="movimiento" labelPlural="movimientos" throttleMs={8_000} />
      <AdminHeader
        icon={LineChart}
        title={`Resultados de ${monthName(month)}`}
        subtitle="Lo que gana la empresa: lo que dejan las reservas y lo que entra aparte, menos lo que se gasta."
        actions={
          <>
            {texOn ? <AskTex prompt={`Contame cómo viene ${monthLabel(month)}: cuánto ganamos, en qué se fue la plata, qué subió y si cubrimos los fijos.`}>Que lo cuente Tex</AskTex> : null}
            <FinanceAccessDialog team={team} canEdit={ctx.isOwner} />
            <MonthPicker month={month} currentMonth={currentMonth} />
          </>
        }
      />

      {data.incomeError ? (
        <p className="flex items-start gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-900 dark:text-amber-200">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" /> No se pudo calcular lo que dejaron las reservas: la ganancia de abajo no incluye la comisión. Probá de nuevo en un rato.
        </p>
      ) : null}

      <FinanceHero
        pnl={pnl}
        previous={data.previous}
        projected={data.projected}
        pendingTotal={data.pending.total}
        isCurrent={isCurrent}
        dayOfMonth={Number(ctx.today.slice(8, 10))}
        daysInMonth={monthBounds(month).days}
      />

      {data.others.length ? (
        <section className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-2xl border bg-card px-4 py-3 text-[13px] sm:px-5">
          <span className="font-semibold">En otras monedas</span>
          {data.others.map((o) => (
            <span key={o.currency} className="text-muted-foreground">
              <strong className="font-semibold text-foreground">{o.currency}</strong>: entró <span className="whitespace-nowrap text-foreground">{money(o.income.total, o.currency)}</span>, salió{" "}
              <span className="whitespace-nowrap text-foreground">{money(o.expenses.total, o.currency)}</span>, ganancia{" "}
              <strong className={cn("whitespace-nowrap font-semibold", o.result < 0 ? "text-rose-600 dark:text-rose-400" : "text-foreground")}>{money(o.result, o.currency)}</strong>
              {o.income.bookings?.bookings ? ` (${o.income.bookings.bookings} ${o.income.bookings.bookings === 1 ? "reserva" : "reservas"})` : ""}
            </span>
          ))}
          <span className="text-[11.5px] text-muted-foreground">No se suma a la ganancia de arriba: cada moneda va por separado.</span>
        </section>
      ) : null}

      {doubts.items.length ? <DoubtsCard doubts={doubts.items} total={doubts.total} labels={toPicker(labels)} today={ctx.today} compact /> : null}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <FinanceCascade pnl={pnl} monthParam={monthParam} />
        <div className="space-y-4">
          <PendingPanel items={data.pending.items} total={data.pending.total} currency={pnl.currency} today={ctx.today} recurringCount={data.recurringCount} monthParam={monthParam} />
          <BreakEvenPanel be={data.breakEven} currency={pnl.currency} />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
        <ExpenseBreakdown pnl={pnl} changes={data.changes} monthParam={monthParam} />
        <div className="space-y-4">
          <Panel title="Los últimos seis meses" hint={`Lo que entró al lado de lo que salió, y la ganancia de cada mes (en ${ctx.currency}).`}>
            <Suspense fallback={<div className="h-[260px] animate-pulse rounded-xl bg-muted/50" />}>
              <TrendSection ctx={ctx} month={month} currentMonth={currentMonth} />
            </Suspense>
          </Panel>
          <OutsidePanel pnl={pnl} />
        </div>
      </div>

      <details className="group rounded-xl border bg-muted/30">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 sm:px-5 [&::-webkit-details-marker]:hidden">
          <span className="flex items-center gap-1.5 text-sm font-semibold">
            <Settings2 size={14} className="text-muted-foreground" aria-hidden /> Cómo se calcula
          </span>
          <ChevronDown size={16} className="text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <ul className="max-w-3xl list-disc space-y-1.5 px-4 pb-4 pl-8 text-[12px] leading-snug text-muted-foreground sm:px-5 sm:pl-9">
          {HOW_IT_WORKS.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}
