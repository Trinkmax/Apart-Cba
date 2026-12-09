// Pantalla de Administración. Recibe el contexto ya autorizado: el control de acceso vive en la página que la usa.
import { Suspense } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeftRight, Building2, CheckCircle2, CircleDollarSign, FileStack, Landmark, Receipt, ScrollText, Tags, UserRound, Wallet } from "lucide-react";
import { AskTex } from "@/components/admin/ask-tex";
import { MonthPicker } from "@/components/admin/month-picker";
import { SetupWizard } from "@/components/admin/setup-wizard";
import { AdminHeader, BarRow, Delta, EmptyNote, MetaBadge, MoreLink, Panel, money } from "@/components/admin/ui";
import { Button } from "@/components/ui/button";
import { DEFAULT_CATEGORIES } from "@/lib/admin/categories";
import { guessHolders } from "@/lib/admin/holders";
import { ARCA_CREDENTIAL_META, MP_STATUS_META, agoLabel, plural } from "@/lib/admin/labels";
import { adminHref } from "@/lib/admin/nav";
import { addMonths, monthLabel, monthName, percentChange, resolveMonth, shortDay } from "@/lib/admin/periods";
import type { AdminCtx } from "@/lib/admin/server/access";
import { loadAccounts } from "@/lib/admin/server/ledger";
import { hasFinanceAccess } from "@/lib/admin/server/finance";
import { FinanceTeaser } from "@/components/admin/finance/finance-teaser";
import { loadOverview, type OverviewData } from "@/lib/admin/server/queries";
import { cn } from "@/lib/utils";

export async function OverviewScreen({ ctx, sp }: { ctx: AdminCtx; sp: { mes?: string } }) {
  const { mes } = sp;
  const currentMonth = ctx.today.slice(0, 7);
  const month = resolveMonth(mes, ctx.today);
  const data = await loadOverview(ctx, month);

  // Primer uso: todavía no hay titulares ni etiquetas. Se arma la propuesta de titulares y se confirma.
  if (data.setup.categories === 0) {
    const accounts = await loadAccounts(ctx);
    const guess = guessHolders(accounts.map((a) => ({ id: a.id, name: a.name })), { orgName: ctx.organization.name });
    const assignment: Record<string, string> = {};
    for (const h of guess.holders) for (const id of h.accountIds) assignment[id] = h.key;
    const legal = ctx.organization.legal_name?.trim();
    const holders = guess.holders.map((h) => ({ key: h.key, name: h.kind === "sociedad" && legal ? legal : h.name, kind: h.kind }));
    if (!holders.some((h) => h.kind === "sociedad")) holders.unshift({ key: "sociedad", name: legal || ctx.organization.name, kind: "sociedad" });
    return (
      <div className="page-x page-y mx-auto max-w-[1100px] space-y-5">
        <AdminHeader
          icon={Landmark}
          title="Administración"
          subtitle={
            ctx.isOwner
              ? "Los gastos reales del negocio, con su comprobante, y la plata de cada cuenta conciliada contra lo que pasó de verdad. Arranquemos por lo básico."
              : "Falta que un administrador deje listo el módulo."
          }
        />
        {ctx.isOwner ? (
          <SetupWizard
            accounts={accounts.map((a) => ({ id: a.id, name: a.name, type: a.type, currency: a.currency }))}
            initialHolders={holders}
            initialAssignment={assignment}
            categoryCount={DEFAULT_CATEGORIES.length}
          />
        ) : (
          <EmptyNote icon={Landmark} title="Todavía no está configurado">
            Pedile a un administrador de la organización que entre a Administración y complete el primer paso (titulares y etiquetas).
          </EmptyNote>
        )}
      </div>
    );
  }

  // Finanzas (088): un adelanto del resultado, sólo para las personas con acceso. Llega por streaming.
  const finance = await hasFinanceAccess(ctx);
  return (
    <OverviewBody
      data={data}
      month={month}
      currentMonth={currentMonth}
      today={ctx.today}
      texEnabled={Boolean(ctx.organization.tex_enabled)}
      financeSlot={
        finance ? (
          <Suspense fallback={<div className="h-[76px] animate-pulse rounded-2xl border bg-card" />}>
            <FinanceTeaser ctx={ctx} month={month} />
          </Suspense>
        ) : null
      }
    />
  );
}

/** El tablero del Resumen: sólo dibuja lo que recibe. */
export function OverviewBody({ data, month, currentMonth, today, texEnabled, financeSlot }: { data: OverviewData; month: string; currentMonth: string; today: string; texEnabled: boolean; financeSlot?: React.ReactNode }) {
  const { current, previous, todo, holders, trend } = data;
  const cur = data.currency;
  const change = percentChange(current.own, previous.own);
  const isCurrent = month === currentMonth;
  const maxTrend = Math.max(1, ...trend.map((t) => t.own));
  const tasks = [
    { n: todo.toReview, label: plural(todo.toReview, "comprobante para revisar", "comprobantes para revisar"), hint: "Tex ya los leyó: falta confirmarlos", href: adminHref.documents(), icon: FileStack, tone: "amber" },
    { n: todo.pendingLines, label: plural(todo.pendingLines, "movimiento sin conciliar", "movimientos sin conciliar"), hint: "Están en la cuenta y no en el sistema, o al revés", href: adminHref.reconcile(), icon: ArrowLeftRight, tone: "amber" },
    { n: todo.withoutCategory, label: plural(todo.withoutCategory, "gasto sin etiqueta", "gastos sin etiqueta"), hint: `De ${monthName(month)}: sin etiqueta no se sabe en qué se fue la plata`, href: adminHref.expenses({ mes: isCurrent ? undefined : month, ver: "sin_rubro" }), icon: Tags, tone: "slate" },
    { n: todo.withoutDocument, label: plural(todo.withoutDocument, "gasto sin comprobante", "gastos sin comprobante"), hint: `De ${monthName(month)}`, href: adminHref.expenses({ mes: isCurrent ? undefined : month, ver: "sin_comprobante" }), icon: Receipt, tone: "slate" },
    { n: todo.fromArca, label: plural(todo.fromArca, "factura de ARCA sin gasto", "facturas de ARCA sin gasto"), hint: "Figuran a tu nombre en ARCA y no están cargadas", href: adminHref.documents({ vista: "arca" }), icon: ScrollText, tone: "slate" },
    data.setup.entities === 0
      ? { n: todo.unassignedAccounts, label: "Faltan los titulares", hint: "La sociedad y los socios: de quién es cada cuenta", href: adminHref.settings("titulares"), icon: Wallet, tone: "slate" }
      : { n: todo.unassignedAccounts, label: plural(todo.unassignedAccounts, "cuenta sin titular", "cuentas sin titular"), hint: "¿Es de la sociedad o de una persona?", href: adminHref.accounts(), icon: Wallet, tone: "slate" },
  ].filter((t) => t.n > 0);
  const mainHolders = holders.filter((h) => Math.abs(h.balances[cur] ?? 0) > 0.004 || h.accounts > 0);
  const totalPositive = mainHolders.reduce((s, h) => s + Math.max(0, h.balances[cur] ?? 0), 0);

  return (
    <div className="page-x page-y mx-auto max-w-[1600px] space-y-4 sm:space-y-5">
      <AdminHeader
        icon={Landmark}
        title="Administración"
        subtitle="En qué se va la plata, con qué comprobante, y si las cuentas coinciden con la realidad."
        actions={
          <>
            {texEnabled ? <AskTex prompt={`Contame cómo vienen los gastos de ${monthLabel(month)}: en qué se fue la plata, qué subió y qué me falta ordenar.`}>Que lo cuente Tex</AskTex> : null}
            <MonthPicker month={month} currentMonth={currentMonth} />
          </>
        }
      />

      {financeSlot}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        {/* Lo gastado */}
        <Panel bodyClassName="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
            <div>
              <p className="text-[12px] font-medium uppercase tracking-wider text-muted-foreground">Gastos del negocio · {monthLabel(month)}</p>
              <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums sm:text-4xl">{money(current.own, cur)}</p>
              <p className="mt-1.5">
                <Delta pct={change} suffix={`que en ${monthName(addMonths(month, -1))}`} />
              </p>
            </div>
            {/* Seis meses de un vistazo */}
            <div className="flex h-20 items-end gap-1.5" role="img" aria-label={`Gastos de los últimos seis meses: ${trend.map((t) => `${monthLabel(t.month, { short: true })} ${money(t.own, cur)}`).join(", ")}`}>
              {trend.map((t) => (
                <Link key={t.month} href={adminHref.home(t.month === currentMonth ? undefined : t.month)} className="group flex w-7 flex-col items-center gap-1" title={`${monthLabel(t.month, { capitalize: true })}: ${money(t.own, cur)}`} scroll={false}>
                  <span
                    className={cn("w-full rounded-t-md transition-colors", t.month === month ? "bg-indigo-600" : "bg-indigo-600/20 group-hover:bg-indigo-600/40")}
                    style={{ height: `${Math.max(3, Math.round((t.own / maxTrend) * 56))}px` }}
                  />
                  <span className={cn("text-[10px] uppercase tabular-nums", t.month === month ? "font-semibold text-foreground" : "text-muted-foreground")}>{monthLabel(t.month, { short: true }).slice(0, 3)}</span>
                </Link>
              ))}
            </div>
          </div>

          {current.recoverable > 0 ? (
            <p className="rounded-xl bg-muted/60 px-3 py-2 text-[12.5px] leading-relaxed text-muted-foreground">
              Además pagaste <strong className="font-semibold text-foreground">{money(current.recoverable, cur)}</strong> por cuenta de propietarios ({plural(current.recoverableCount, "gasto", "gastos")}): no es costo tuyo, se descuenta en sus liquidaciones.
            </p>
          ) : null}

          {current.groups.length > 0 ? (
            <div className="space-y-1">
              {current.groups.map((g) => (
                <BarRow
                  key={g.group}
                  label={g.label}
                  hint={g.categories.slice(0, 2).map((c) => c.name).join(" · ")}
                  value={
                    <>
                      {money(g.total, cur)} <span className="text-[11.5px] text-muted-foreground">{g.share.toLocaleString("es-AR", { maximumFractionDigits: 0 })} %</span>
                    </>
                  }
                  share={g.share}
                  color={g.color}
                  href={adminHref.expenses({ mes: isCurrent ? undefined : month, grupo: g.group })}
                />
              ))}
            </div>
          ) : (
            <EmptyNote icon={Receipt} title={`Sin gastos en ${monthLabel(month)}`} className="py-8">
              Cuando cargues un gasto o confirmes un comprobante, aparece acá por etiqueta.
            </EmptyNote>
          )}
          {data.others.filter((o) => o.own > 0).map((o) => (
            <p key={o.currency} className="text-[12.5px] text-muted-foreground">
              En {o.currency}: <strong className="font-semibold text-foreground tabular-nums">{money(o.own, o.currency)}</strong> ({plural(o.ownCount, "gasto", "gastos")}).
            </p>
          ))}
          <div className="flex justify-end">
            <MoreLink href={adminHref.expenses({ mes: isCurrent ? undefined : month })}>Ver los gastos uno por uno</MoreLink>
          </div>
        </Panel>

        <div className="space-y-4">
          {/* Para dejar al día */}
          <Panel title="Para dejar al día" hint={tasks.length ? "Lo que falta para que los números sean confiables." : undefined}>
            {tasks.length === 0 ? (
              <div className="flex items-center gap-3 rounded-xl bg-emerald-500/10 px-3 py-3 text-[13.5px] font-medium text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 size={18} /> Todo al día: nada para revisar ni conciliar.
              </div>
            ) : (
              <ul className="space-y-1.5">
                {tasks.map((t) => (
                  <li key={t.label}>
                    <Link href={t.href} className="flex items-center gap-3 rounded-xl border px-3 py-2.5 transition-colors hover:bg-muted/50">
                      <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-full", t.tone === "amber" ? "bg-amber-500/15 text-amber-700 dark:text-amber-300" : "bg-muted text-muted-foreground")}>
                        <t.icon size={16} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13.5px] font-semibold">{t.label}</span>
                        <span className="block truncate text-[11.5px] text-muted-foreground">{t.hint}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {/* Por pagar */}
          {todo.payables.length > 0 ? (
            <Panel title="Por pagar" hint="Comprobantes confirmados que todavía no tienen un pago." action={<MoreLink href={adminHref.documents({ vista: "por_pagar" })}>Ver todos</MoreLink>}>
              <ul className="divide-y">
                {todo.payables.slice(0, 5).map((p) => (
                  <li key={p.id}>
                    <Link href={adminHref.document(p.id)} className="flex items-center justify-between gap-3 py-2 text-[13px] transition-colors hover:text-indigo-700 dark:hover:text-indigo-300">
                      <span className="min-w-0 truncate font-medium">{p.title}</span>
                      <span className="flex shrink-0 items-center gap-2">
                        {p.due_date ? <span className={cn("text-[11.5px]", p.overdue ? "font-semibold text-rose-600 dark:text-rose-400" : "text-muted-foreground")}>{p.overdue ? "venció el" : "vence el"} {shortDay(p.due_date, today)}</span> : null}
                        <span className="tabular-nums">{money(p.total, p.currency)}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Quién tiene la plata */}
        <Panel title="Dónde está la plata" hint="El saldo de las cuentas de Caja, por titular." action={<MoreLink href={adminHref.accounts()}>Cuentas</MoreLink>}>
          {totalPositive > 0 ? (
            <div className="mb-3 flex h-2.5 gap-[2px] overflow-hidden rounded-full bg-muted" role="img" aria-label="Reparto del saldo por titular">
              {mainHolders
                .filter((h) => (h.balances[cur] ?? 0) > 0)
                .map((h) => (
                  <span key={h.entityId ?? "none"} style={{ flex: `${h.balances[cur]} 1 0%`, backgroundColor: h.color }} className="min-w-[3px]" />
                ))}
            </div>
          ) : null}
          <ul className="space-y-1">
            {mainHolders.map((h) => {
              const others = Object.entries(h.balances).filter(([c, v]) => c !== cur && Math.abs(v) > 0.004);
              const share = totalPositive > 0 ? (Math.max(0, h.balances[cur] ?? 0) / totalPositive) * 100 : 0;
              return (
                <li key={h.entityId ?? "none"} className="flex items-center justify-between gap-3 rounded-lg px-1 py-1.5 text-[13px]">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-full text-white" style={{ backgroundColor: h.color }}>
                      {h.kind === "sociedad" ? <Building2 size={13} /> : h.kind === "persona" ? <UserRound size={13} /> : <Wallet size={13} />}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{h.name}</span>
                      <span className="block text-[11.5px] text-muted-foreground">
                        {plural(h.accounts, "cuenta", "cuentas")}
                        {share >= 1 ? ` · ${Math.round(share)} %` : ""}
                      </span>
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className={cn("block font-semibold tabular-nums", (h.balances[cur] ?? 0) < -0.004 && "text-rose-600 dark:text-rose-400")}>{money(h.balances[cur] ?? 0, cur)}</span>
                    {others.map(([c, v]) => (
                      <span key={c} className="block text-[11.5px] text-muted-foreground tabular-nums">
                        {money(v, c)}
                      </span>
                    ))}
                  </span>
                </li>
              );
            })}
          </ul>
        </Panel>

        <div className="space-y-4">
          {/* Facturación */}
          <Panel title={`Facturado en ${monthLabel(month)}`} action={<MoreLink href={adminHref.invoicing({ mes: isCurrent ? undefined : month })}>Facturación</MoreLink>}>
            {data.invoicing.hasData ? (
              <div className="flex items-end justify-between gap-4">
                <p className="text-2xl font-semibold tracking-tight tabular-nums">{money(data.invoicing.total, cur)}</p>
                <p className="text-[12.5px] text-muted-foreground">{plural(data.invoicing.count, "comprobante emitido", "comprobantes emitidos")}</p>
              </div>
            ) : (
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                Todavía no hay comprobantes emitidos de este mes. Se traen conectando ARCA o importando «Mis Comprobantes».
              </p>
            )}
          </Panel>

          {/* Conexiones */}
          <Panel title="Conexiones" action={<MoreLink href={adminHref.settings("arca")}>Ajustes</MoreLink>}>
            <ul className="space-y-2 text-[13px]">
              <li className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2 font-medium">
                  <CircleDollarSign size={15} className="text-[#009ee3]" /> Mercado Pago
                </span>
                {data.connections.mp.length === 0 ? (
                  <Button asChild size="sm" variant="outline" className="h-7">
                    <Link href={adminHref.accounts()}>Conectar una cuenta</Link>
                  </Button>
                ) : (
                  <span className="flex flex-wrap items-center justify-end gap-1.5">
                    {data.connections.mp.slice(0, 3).map((c) => (
                      <span key={c.id} className="flex items-center gap-1.5" title={c.last_sync_error ?? `Sincronizada ${agoLabel(c.last_sync_at)}`}>
                        <MetaBadge meta={{ ...MP_STATUS_META[c.status], label: c.nickname ?? MP_STATUS_META[c.status].label }} />
                      </span>
                    ))}
                    {data.connections.mp.length > 3 ? <span className="text-[11.5px] text-muted-foreground">+{data.connections.mp.length - 3}</span> : null}
                  </span>
                )}
              </li>
              <li className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2 font-medium">
                  <ScrollText size={15} className="text-indigo-600" /> ARCA
                </span>
                {data.connections.arca.length === 0 ? (
                  <Button asChild size="sm" variant="outline" className="h-7">
                    <Link href={adminHref.settings("arca")}>Conectar</Link>
                  </Button>
                ) : (
                  <span className="flex flex-wrap items-center justify-end gap-1.5">
                    {data.connections.arca.map((c) => (
                      <MetaBadge key={c.id} meta={ARCA_CREDENTIAL_META[c.status]} />
                    ))}
                  </span>
                )}
              </li>
            </ul>
            {data.connections.mp.some((c) => c.status === "reconectar" || c.status === "error") ? (
              <p className="mt-3 flex items-start gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-900 dark:text-amber-200">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" /> Hay una cuenta de Mercado Pago que dejó de sincronizar. Entrá a Cuentas para reconectarla.
              </p>
            ) : null}
          </Panel>
        </div>
      </div>
    </div>
  );
}
