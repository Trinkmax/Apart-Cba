// Pantalla de Administración. Recibe el contexto ya autorizado: el control de acceso vive en la página que la usa.
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { MonthPicker } from "@/components/admin/month-picker";
import { ReconcileWorkspace, type WsLine, type WsMovement } from "@/components/admin/reconcile/reconcile-workspace";
import { money } from "@/components/admin/ui";
import { ymdInTz } from "@/lib/dates";
import { can } from "@/lib/permissions";
import { adminHref } from "@/lib/admin/nav";
import { monthLabel, resolveMonth, shortDay } from "@/lib/admin/periods";
import type { AdminCtx } from "@/lib/admin/server/access";
import { loadAccounts, loadBalances, loadCategories } from "@/lib/admin/server/ledger";
import { loadReconciliation, type MovementLite } from "@/lib/admin/server/reconcile";
import { cn } from "@/lib/utils";

export async function ReconcileAccountScreen({ ctx, accountId, sp }: { ctx: AdminCtx; accountId: string; sp: { mes?: string } }) {
  const currentMonth = ctx.today.slice(0, 7);
  const month = resolveMonth(sp.mes, ctx.today);
  const balances = await loadBalances(ctx);
  const [view, categories, accounts] = await Promise.all([loadReconciliation(ctx, accountId, month, balances), loadCategories(ctx), loadAccounts(ctx)]);
  if (!view) notFound();

  const toMovement = (m: MovementLite): WsMovement => ({ id: m.id, ymd: ymdInTz(new Date(m.occurred_at), ctx.tz), direction: m.direction, amount: m.amount, description: m.description, party: m.party });
  const timeOf = (iso: string) => {
    const t = new Intl.DateTimeFormat("es-AR", { timeZone: ctx.tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
    // Un extracto sin hora se guarda al mediodía: no se muestra una hora inventada.
    return t === "12:00" ? null : t;
  };
  const lines: WsLine[] = view.lines.map((l) => ({
    id: l.id,
    ymd: ymdInTz(new Date(l.occurred_at), ctx.tz),
    time: timeOf(l.occurred_at),
    direction: l.direction,
    amount: l.amount,
    gross: l.gross_amount,
    fee: l.fee_amount,
    kind: l.kind,
    description: l.description,
    counterparty: l.counterparty,
    method: l.payment_method,
    status: l.match_status,
    matchKind: l.match_kind,
    note: l.note,
    feePending: l.fee_pending,
    opening: l.opening,
    doubled: l.doubled,
    movement: l.movement ? toMovement(l.movement) : null,
    suggestions: l.suggestions.map((s) => ({ movement: toMovement(s.movement), exact: s.exact, basis: s.basis, dayDiff: s.dayDiff, amountDiff: s.amountDiff })),
  }));
  const a = view.account;
  const diff = view.statementBalance ? Math.round((view.systemBalance - view.statementBalance.amount) * 100) / 100 : null;
  const t = view.totals;
  // «3/12 14:57»: cuándo arrancó el saldo de la cuenta (lo anterior ya está adentro).
  const openingLabel = a.opening_balance_at
    ? new Intl.DateTimeFormat("es-AR", { timeZone: ctx.tz, day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(a.opening_balance_at)).replace(",", "")
    : null;
  const beforeStart = view.startMonth !== null && month < view.startMonth;

  return (
    <div className="page-x page-y mx-auto max-w-[1100px] space-y-4 sm:space-y-5">
      <div className="space-y-2">
        <Link href={adminHref.reconcile()} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground">
          <ArrowLeft size={14} /> Todas las cuentas
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="truncate text-xl font-semibold tracking-tight sm:text-2xl">{a.name.trim()}</h1>
            <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
              {view.coverage.lines > 0 ? `Extracto cargado del ${shortDay(view.coverage.from, ctx.today)} al ${shortDay(view.coverage.to, ctx.today)}` : "Sin extracto cargado"} · {a.currency}
            </p>
          </div>
          <MonthPicker month={month} currentMonth={currentMonth} />
        </div>
      </div>

      {beforeStart ? (
        <p className="rounded-2xl border bg-muted/40 px-4 py-3 text-[13px] leading-relaxed text-muted-foreground">
          {`${monthLabel(month, { capitalize: true })} es de antes del saldo inicial de la cuenta (${openingLabel}): lo de este mes ya está contado en ese saldo, así que no hace falta conciliarlo y no suma en «sin conciliar». Se muestra como referencia.`}
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border bg-card p-4">
          <p className="text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">Explicado en {monthLabel(month)}</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{t.lines === 0 ? "—" : `${t.progress} %`}</p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
            <div className={cn("h-full rounded-full", t.progress === 100 ? "bg-emerald-500" : "bg-indigo-600")} style={{ width: `${t.lines === 0 ? 0 : t.progress}%` }} />
          </div>
          <p className="mt-1.5 text-[12px] text-muted-foreground">{t.lines === 0 ? "Sin movimientos del extracto este mes" : `${t.matched + t.ignored} de ${t.lines} movimientos del extracto`}</p>
        </div>
        <div className="rounded-2xl border bg-card p-4">
          <p className="text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">Falta cargar en el sistema</p>
          <p className="mt-1 text-[15px] font-semibold tabular-nums">
            <span className="text-emerald-700 dark:text-emerald-400">+ {money(t.pendingIn, a.currency)}</span>
            <span className="mx-1.5 text-muted-foreground">·</span>
            <span className="text-rose-600 dark:text-rose-400">− {money(t.pendingOut, a.currency)}</span>
          </p>
          <p className="mt-1.5 text-[12px] text-muted-foreground">
            {t.pending === 0 ? "Nada pendiente" : `${t.pending} ${t.pending === 1 ? "movimiento" : "movimientos"} de la cuenta sin su par`}
            {t.orphanMovements > 0 ? ` · ${t.orphanMovements} del sistema que la cuenta no muestra` : ""}
          </p>
        </div>
        <div className="rounded-2xl border bg-card p-4">
          <p className="text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">Saldo: sistema contra cuenta</p>
          <p className="mt-1 text-[15px] font-semibold tabular-nums">
            {money(view.systemBalance, a.currency)}
            {view.statementBalance ? <span className="font-normal text-muted-foreground"> / {money(view.statementBalance.amount, a.currency)}</span> : null}
          </p>
          <p className={cn("mt-1.5 text-[12px]", diff !== null && Math.abs(diff) > 0.99 ? "font-medium text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
            {diff === null
              ? "El extracto no informa saldo: se compara movimiento por movimiento."
              : Math.abs(diff) <= 0.99
                ? `Coinciden (saldo de la cuenta al ${shortDay(ymdInTz(new Date(view.statementBalance!.at), ctx.tz), ctx.today)}).`
                : `El sistema tiene ${money(Math.abs(diff), a.currency)} ${diff > 0 ? "de más" : "de menos"} (saldo de la cuenta al ${shortDay(ymdInTz(new Date(view.statementBalance!.at), ctx.tz), ctx.today)}).`}
          </p>
        </div>
      </div>

      <ReconcileWorkspace
        key={`${a.id}-${month}`}
        accountId={a.id}
        accountName={a.name.trim()}
        currency={a.currency}
        lines={lines}
        orphans={view.orphans.map(toMovement)}
        totals={t}
        feesPending={view.feesPending}
        doubled={view.doubled}
        connection={view.connection ? { id: view.connection.id, status: view.connection.status, last_sync_at: view.connection.last_sync_at } : null}
        openingLabel={openingLabel}
        categories={categories.filter((c) => c.active && (c.kind ?? "gasto") === "gasto").map((c) => ({ id: c.id, name: c.name, group_key: c.group_key }))}
        otherAccounts={accounts.filter((x) => x.id !== a.id && x.currency === a.currency).map((x) => ({ id: x.id, name: x.name.trim() }))}
        canWrite={can(ctx.role, "administracion", "create")}
      />
    </div>
  );
}
