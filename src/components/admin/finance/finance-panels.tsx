// Paneles del Resultado (Finanzas, migración 088). Server components: sólo dibujan lo que reciben.
import Link from "next/link";
import type { ReactNode } from "react";
import { AlertTriangle, ArrowRight, CalendarClock, CheckCircle2, Info, Target, Users } from "lucide-react";
import { Delta, MoreLink, Panel, money } from "@/components/admin/ui";
import { cn } from "@/lib/utils";
import { adminHref } from "@/lib/admin/nav";
import { monthName, shortDay } from "@/lib/admin/periods";
import type { BreakEven, LabelChange, LineItem, Pnl } from "@/lib/admin/finance/pnl";
import type { PendingItem } from "@/lib/admin/server/pnl-loader";
import { compactMoney } from "./fin-style";

const pctOf = (part: number, whole: number) => (whole > 0 ? Math.max(0, Math.min(100, (part / whole) * 100)) : 0);

function Swatch({ color, className }: { color: string; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2.5 shrink-0 rounded-[3px]", className)} style={{ backgroundColor: color }} />;
}

// ── El héroe ─────────────────────────────────────────────────────────────────

/**
 * La ganancia del mes, grande, y debajo de dónde sale: lo que entró, lo que
 * salió (fijo y variable) y lo que quedó, en tres barras sobre la MISMA
 * escala. La tercera es la diferencia: se ve con los ojos lo que queda.
 */
export function FinanceHero({
  pnl,
  previous,
  projected,
  pendingTotal,
  isCurrent,
  dayOfMonth,
  daysInMonth,
}: {
  pnl: Pnl;
  previous: Pnl | null;
  projected: number | null;
  pendingTotal: number;
  isCurrent: boolean;
  dayOfMonth: number;
  daysInMonth: number;
}) {
  const cur = pnl.currency;
  const income = pnl.income.total;
  const out = pnl.expenses.total;
  const result = pnl.result;
  const max = Math.max(income, out, 1);
  const fixed = pnl.expenses.fixed;
  const variable = pnl.expenses.variable - pnl.expenses.unlabeled;
  const none = pnl.expenses.unlabeled;
  const delta = previous && Math.abs(previous.result) > 0.5 ? ((result - previous.result) / Math.abs(previous.result)) * 100 : null;
  const perHundred = income > 0 ? Math.round((result / income) * 100) : null;
  const name = monthName(pnl.month);
  const segs = [
    { key: "fijos", label: "Fijos", value: fixed, color: "var(--fin-fixed)" },
    { key: "variables", label: "Variables", value: variable, color: "var(--fin-var)" },
    { key: "sin", label: "Sin etiqueta", value: none, color: "var(--fin-none)" },
  ].filter((s) => s.value > 0.5);

  return (
    <section className="@container overflow-hidden rounded-[22px] border bg-card">
      <div className="grid grid-cols-1 gap-6 p-5 sm:p-7 @3xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] @3xl:items-center @3xl:gap-10">
        <div className="min-w-0">
          <p className="text-[12px] font-medium uppercase tracking-wider text-muted-foreground">{isCurrent ? `Ganancia de ${name}, hasta hoy` : `Ganancia de ${name}`}</p>
          <p className={cn("mt-2 text-[44px] font-semibold leading-none tracking-[-0.035em] sm:text-[58px]", result < 0 && "text-rose-600 dark:text-rose-400")}>{money(result, cur)}</p>
          <div className="mt-2.5 min-h-[18px]">
            {previous ? <Delta pct={delta} goodWhenDown={false} suffix={`que en ${monthName(previous.month)}`} /> : null}
          </div>
          <p className="mt-3 max-w-md text-[14px] leading-relaxed text-muted-foreground">
            Entraron <strong className="whitespace-nowrap font-semibold text-foreground">{money(income, cur)}</strong> y salieron <strong className="whitespace-nowrap font-semibold text-foreground">{money(out, cur)}</strong>
            {perHundred !== null && result >= 0 ? (
              <>
                : de cada $ 100 que entran, te quedan <strong className="whitespace-nowrap font-semibold text-foreground">$ {perHundred}</strong>.
              </>
            ) : result < 0 ? (
              <>
                : se fue <strong className="whitespace-nowrap font-semibold text-rose-600 dark:text-rose-400">{money(-result, cur)}</strong> más de lo que entró.
              </>
            ) : (
              "."
            )}
          </p>
          {projected !== null ? (
            <div className="mt-4 flex items-start gap-2.5 rounded-2xl bg-muted/70 px-3.5 py-3 text-[13px] leading-snug">
              <CalendarClock size={16} className="mt-0.5 shrink-0 text-muted-foreground" />
              <span>
                Falta pagar <strong className="whitespace-nowrap font-semibold">{money(pendingTotal, cur)}</strong> de fijos y sueldos. Si se pagan, {name} cierra en{" "}
                <strong className={cn("whitespace-nowrap font-semibold", projected < 0 && "text-rose-600 dark:text-rose-400")}>{money(projected, cur)}</strong>.
              </span>
            </div>
          ) : null}
          {isCurrent ? (
            <div className="mt-4 max-w-xs">
              <div className="flex items-center justify-between text-[11.5px] text-muted-foreground">
                <span>El mes va por el día {dayOfMonth}</span>
                <span>de {daysInMonth}</span>
              </div>
              <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted" role="img" aria-label={`Día ${dayOfMonth} de ${daysInMonth}`}>
                <div className="h-full rounded-full bg-foreground/40" style={{ width: `${pctOf(dayOfMonth, daysInMonth)}%` }} />
              </div>
            </div>
          ) : null}
        </div>

        {/* Entró · Salió · Quedó, sobre la misma escala */}
        <div className="min-w-0 space-y-3.5" role="img" aria-label={`Entró ${money(income, cur)}; salió ${money(out, cur)} (fijos ${money(fixed, cur)}, variables ${money(variable + none, cur)}); ${result >= 0 ? "quedó" : "faltó"} ${money(Math.abs(result), cur)}.`}>
          <BarRow label="Entró" value={money(income, cur)}>
            <div className="h-full rounded-r-[4px]" style={{ width: `${pctOf(income, max)}%`, backgroundColor: "var(--fin-in)" }} />
          </BarRow>
          <BarRow label="Salió" value={money(out, cur)}>
            <div className="flex h-full gap-[2px]" style={{ width: `${pctOf(out, max)}%` }}>
              {segs.map((s, i) => (
                <div key={s.key} className={cn("h-full min-w-[2px]", i === segs.length - 1 && "rounded-r-[4px]")} style={{ flex: `${s.value} 1 0%`, backgroundColor: s.color }} title={`${s.label}: ${money(s.value, cur)}`} />
              ))}
            </div>
          </BarRow>
          <BarRow label={result >= 0 ? "Quedó" : "Faltó"} value={money(Math.abs(result), cur)} strong tone={result < 0 ? "bad" : undefined}>
            <div
              className="absolute inset-y-0 rounded-[4px]"
              style={{
                left: `${pctOf(Math.min(income, out), max)}%`,
                width: `${Math.max(0.6, pctOf(Math.abs(result), max))}%`,
                backgroundColor: result >= 0 ? "var(--fin-ink)" : "var(--fin-loss)",
              }}
            />
          </BarRow>
          <ul className="flex flex-wrap gap-x-4 gap-y-1.5 pt-1 text-[12px] text-muted-foreground">
            <li className="flex items-center gap-1.5">
              <Swatch color="var(--fin-in)" /> Entró
            </li>
            {segs.map((s) => (
              <li key={s.key} className="flex items-center gap-1.5">
                <Swatch color={s.color} /> {s.label} <span className="tabular-nums text-foreground">{compactMoney(s.value, cur)}</span>
              </li>
            ))}
            <li className="flex items-center gap-1.5">
              <Swatch color={result >= 0 ? "var(--fin-ink)" : "var(--fin-loss)"} /> {result >= 0 ? "Ganancia" : "Pérdida"}
            </li>
          </ul>
        </div>
      </div>
    </section>
  );
}

function BarRow({ label, value, children, strong, tone }: { label: string; value: string; children: ReactNode; strong?: boolean; tone?: "bad" }) {
  return (
    <div className="grid grid-cols-[4.25rem_minmax(0,1fr)_auto] items-center gap-3">
      <span className={cn("text-[12.5px] text-muted-foreground", strong && "font-semibold text-foreground")}>{label}</span>
      <div className="relative h-[22px] overflow-hidden rounded-r-[4px] bg-muted/50">{children}</div>
      <span className={cn("min-w-[6.5rem] text-right text-[13px] tabular-nums", strong ? "font-semibold" : "font-medium", tone === "bad" && "text-rose-600 dark:text-rose-400")}>{value}</span>
    </div>
  );
}

// ── La cascada ───────────────────────────────────────────────────────────────

type Step = { key: string; label: string; hint?: string; amount: number; color: string; href?: string };

/**
 * Cómo se llega a la ganancia, de arriba abajo: cada ingreso suma, cada gasto
 * resta, y la última barra es lo que quedó. Todas las barras flotan sobre la
 * misma escala (la de la línea del 0).
 */
export function FinanceCascade({ pnl, monthParam }: { pnl: Pnl; monthParam?: string }) {
  const cur = pnl.currency;
  const b = pnl.income.bookings;
  const topNames = (items: LineItem[], n = 3) => items.filter((l) => l.labelId).slice(0, n).map((l) => l.label).join(" · ");
  const variableOnly = pnl.expenses.variable - pnl.expenses.unlabeled;
  const steps: Step[] = [
    {
      key: "comision",
      label: "Comisiones de reservas",
      hint: b ? `${b.bookings} ${b.bookings === 1 ? "reserva" : "reservas"}${pnl.income.commissionEstimated > 0 ? ` · ≈ ${compactMoney(pnl.income.commissionEstimated, cur)} de lo que falta liquidar` : ""}` : "No se pudo calcular",
      amount: pnl.income.commission,
      color: "var(--fin-in)",
      // El detalle reserva por reserva (la conciliación de siempre).
      href: `/dashboard/resultados?year=${Number(pnl.month.slice(0, 4))}&month=${Number(pnl.month.slice(5, 7))}`,
    },
    ...(Math.abs(pnl.income.rateDiff) > 0.5
      ? [{ key: "tarifa", label: "Diferencia de tarifa", hint: "Lo que pagó el huésped por encima de la tarifa del propietario", amount: pnl.income.rateDiff, color: "var(--fin-in)" }]
      : []),
    ...(pnl.income.other > 0.5 ? [{ key: "otros", label: "Otros ingresos", hint: topNames(pnl.income.otherByLabel) || "Lo que entró a nombre de la empresa", amount: pnl.income.other, color: "var(--fin-in)" }] : []),
    ...(pnl.expenses.fixed > 0.5
      ? [{ key: "fijos", label: "Gastos fijos", hint: topNames(pnl.expenses.fixedByLabel), amount: -pnl.expenses.fixed, color: "var(--fin-fixed)", href: adminHref.fixed(monthParam) }]
      : []),
    ...(variableOnly > 0.5
      ? [{ key: "variables", label: "Gastos variables", hint: topNames(pnl.expenses.variableByLabel), amount: -variableOnly, color: "var(--fin-var)", href: adminHref.expenses({ mes: monthParam }) }]
      : []),
    ...(pnl.expenses.unlabeled > 0.5
      ? [{ key: "sin", label: "Sin etiqueta todavía", hint: `${pnl.expenses.unlabeledCount} ${pnl.expenses.unlabeledCount === 1 ? "gasto" : "gastos"}: Tex los está etiquetando`, amount: -pnl.expenses.unlabeled, color: "var(--fin-none)", href: adminHref.labels() }]
      : []),
  ];
  // El recorrido: dónde empieza y termina cada barra.
  let run = 0;
  const bars = steps.map((s) => {
    const from = run;
    run += s.amount;
    return { ...s, from, to: run };
  });
  const lo = Math.min(0, ...bars.map((x) => Math.min(x.from, x.to)), pnl.result);
  const hi = Math.max(1, ...bars.map((x) => Math.max(x.from, x.to)));
  const span = hi - lo || 1;
  const pos = (v: number) => ((v - lo) / span) * 100;
  const zero = pos(0);

  return (
    <Panel title="Cómo se llega a la ganancia" hint="Cada ingreso suma y cada gasto resta. La última barra es lo que quedó.">
      <ol className="space-y-1">
        {bars.map((s) => (
          <CascadeRow key={s.key} label={s.label} hint={s.hint} href={s.href} value={`${s.amount >= 0 ? "+" : "−"} ${money(Math.abs(s.amount), cur)}`}>
            <span className="absolute inset-y-0 w-px bg-[var(--fin-grid)]" style={{ left: `${zero}%` }} />
            <span className="absolute inset-y-[3px] rounded-[4px]" style={{ left: `${pos(Math.min(s.from, s.to))}%`, width: `${Math.max(0.5, (Math.abs(s.amount) / span) * 100)}%`, backgroundColor: s.color }} />
          </CascadeRow>
        ))}
        <li className="border-t pt-1.5">
          <CascadeRow label={pnl.result >= 0 ? "Ganancia" : "Pérdida"} value={money(pnl.result, cur)} strong tone={pnl.result < 0 ? "bad" : undefined} asDiv>
            <span className="absolute inset-y-0 w-px bg-[var(--fin-grid)]" style={{ left: `${zero}%` }} />
            <span
              className="absolute inset-y-[3px] rounded-[4px]"
              style={{ left: `${pos(Math.min(0, pnl.result))}%`, width: `${Math.max(0.5, (Math.abs(pnl.result) / span) * 100)}%`, backgroundColor: pnl.result >= 0 ? "var(--fin-ink)" : "var(--fin-loss)" }}
            />
          </CascadeRow>
        </li>
      </ol>
    </Panel>
  );
}

function CascadeRow({ label, hint, value, children, href, strong, tone, asDiv }: { label: string; hint?: string; value: string; children: ReactNode; href?: string; strong?: boolean; tone?: "bad"; asDiv?: boolean }) {
  const body = (
    <div className={cn("grid grid-cols-1 items-center gap-x-4 gap-y-1 rounded-xl px-2 py-1.5 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_7.5rem]", href && "transition-colors hover:bg-muted/50")}>
      <div className="min-w-0">
        <p className={cn("truncate text-[13px]", strong ? "font-semibold" : "font-medium")}>{label}</p>
        {hint ? <p className="truncate text-[11.5px] text-muted-foreground">{hint}</p> : null}
      </div>
      <div className="relative h-6">{children}</div>
      <p className={cn("text-right text-[13px] tabular-nums max-sm:-mt-1", strong ? "font-semibold" : "font-medium", tone === "bad" && "text-rose-600 dark:text-rose-400")}>{value}</p>
    </div>
  );
  if (asDiv) return body;
  return <li>{href ? <Link href={href}>{body}</Link> : body}</li>;
}

// ── En qué se va la plata ────────────────────────────────────────────────────

/** Las etiquetas que más pesan, de mayor a menor, pintadas por si son fijas o variables. */
export function ExpenseBreakdown({ pnl, changes, monthParam }: { pnl: Pnl; changes: LabelChange[]; monthParam?: string }) {
  const cur = pnl.currency;
  const rows = pnl.expenses.byLabel.slice(0, 9);
  const rest = pnl.expenses.byLabel.slice(9);
  const restTotal = rest.reduce((s, l) => s + l.amount, 0);
  const max = Math.max(1, ...rows.map((r) => r.amount));
  const total = pnl.expenses.total;
  const up = new Map(changes.map((c) => [c.labelId, c]));
  const hasNone = rows.some((r) => !r.labelId);
  return (
    <Panel
      title="En qué se va la plata"
      hint={total > 0 ? `${money(total, cur)} en ${pnl.expenses.count} ${pnl.expenses.count === 1 ? "gasto" : "gastos"} de la empresa` : undefined}
      action={<MoreLink href={adminHref.expenses({ mes: monthParam })}>Ver los gastos</MoreLink>}
    >
      {rows.length === 0 ? (
        <p className="py-6 text-center text-[13px] text-muted-foreground">Sin gastos de la empresa este mes.</p>
      ) : (
        <>
          <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-muted-foreground">
            <li className="flex items-center gap-1.5">
              <Swatch color="var(--fin-fixed)" /> Fijo
            </li>
            <li className="flex items-center gap-1.5">
              <Swatch color="var(--fin-var)" /> Variable
            </li>
            {hasNone ? (
              <li className="flex items-center gap-1.5">
                <Swatch color="var(--fin-none)" /> Sin etiqueta
              </li>
            ) : null}
          </ul>
          <ul className="space-y-2.5">
            {rows.map((r) => {
              const change = r.labelId ? up.get(r.labelId) : undefined;
              const color = !r.labelId ? "var(--fin-none)" : r.nature === "fijo" ? "var(--fin-fixed)" : "var(--fin-var)";
              return (
                <li key={r.key}>
                  <div className="flex items-baseline justify-between gap-3 text-[13px]">
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="truncate font-medium">{r.label}</span>
                      {change ? (
                        <span className="shrink-0 text-[11px] font-medium text-rose-600 dark:text-rose-400" title={`Antes: ${money(change.before, cur)}`}>
                          ↑ {change.pct !== null ? `${Math.round(change.pct)} %` : "nuevo"}
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 tabular-nums">
                      {money(r.amount, cur)} <span className="text-[11.5px] text-muted-foreground">{Math.round(pctOf(r.amount, total))} %</span>
                    </span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-r-[4px]">
                    <div className="h-full rounded-r-[4px]" style={{ width: `${Math.max(1, pctOf(r.amount, max))}%`, backgroundColor: color }} />
                  </div>
                </li>
              );
            })}
          </ul>
          {rest.length ? (
            <p className="mt-3 text-[12px] text-muted-foreground">
              Y {rest.length} {rest.length === 1 ? "etiqueta más" : "etiquetas más"}: {money(restTotal, cur)}.
            </p>
          ) : null}
        </>
      )}
    </Panel>
  );
}

// ── Lo que falta pagar ───────────────────────────────────────────────────────

export function PendingPanel({ items, total, currency, today, recurringCount, monthParam }: { items: PendingItem[]; total: number; currency: string; today: string; recurringCount: number; monthParam?: string }) {
  if (recurringCount === 0) {
    return (
      <Panel title="Gastos fijos y sueldos">
        <div className="flex flex-col items-start gap-3">
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            Cargá lo que se paga todos los meses (la oficina, internet, el contador, los sueldos) y acá vas a ver qué falta pagar y cómo cierra el mes.
          </p>
          <div className="flex flex-wrap gap-2">
            <Link href={adminHref.fixed()} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-foreground px-3.5 text-[12.5px] font-semibold text-background">
              Cargar gastos fijos <ArrowRight size={13} />
            </Link>
            <Link href={adminHref.salaries()} className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3.5 text-[12.5px] font-semibold">
              <Users size={13} /> Sueldos
            </Link>
          </div>
        </div>
      </Panel>
    );
  }
  return (
    <Panel title="Lo que falta pagar" hint={items.length ? `${money(total, currency)} de gastos fijos y sueldos de este mes` : undefined} action={<MoreLink href={adminHref.fixed(monthParam)}>Gastos fijos</MoreLink>}>
      {items.length === 0 ? (
        <div className="flex items-center gap-3 rounded-xl bg-emerald-500/10 px-3 py-3 text-[13.5px] font-medium text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 size={18} /> Todo pagado: no queda ningún fijo ni sueldo de este mes.
        </div>
      ) : (
        <ul className="divide-y">
          {items.slice(0, 7).map((i) => (
            <li key={i.id}>
              <Link href={i.kind === "sueldo" ? adminHref.salaries(monthParam) : adminHref.fixed(monthParam)} className="flex items-center justify-between gap-3 py-2 text-[13px] transition-colors hover:text-indigo-700 dark:hover:text-indigo-300">
                <span className="flex min-w-0 items-center gap-2">
                  {i.kind === "sueldo" ? <Users size={14} className="shrink-0 text-muted-foreground" /> : <CalendarClock size={14} className="shrink-0 text-muted-foreground" />}
                  <span className="truncate font-medium">{i.name}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  {i.maybePaid ? (
                    <span className="text-[11.5px] text-muted-foreground" title="Hay un gasto en Caja con su etiqueta y ese importe: unilo desde Gastos fijos para que figure pagado.">
                      ¿pagado el {shortDay(i.maybePaid.ymd, today)}? falta unirlo
                    </span>
                  ) : i.overdue ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/10 px-2 text-[11px] font-semibold leading-5 text-rose-700 dark:text-rose-300">
                      <AlertTriangle size={11} /> Vencido
                    </span>
                  ) : i.dueDate ? (
                    <span className="text-[11.5px] text-muted-foreground">vence {shortDay(i.dueDate, today)}</span>
                  ) : null}
                  <span className={cn("tabular-nums", i.maybePaid && "text-muted-foreground line-through decoration-muted-foreground/50")}>{i.remaining === null ? "a calcular" : `${i.approx ? "≈ " : ""}${money(i.remaining, currency)}`}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ── Punto de equilibrio ──────────────────────────────────────────────────────

/** Cuántas reservas hacen falta para cubrir los fijos, contra las que hay. */
export function BreakEvenPanel({ be, currency }: { be: BreakEven | null; currency: string }) {
  if (!be) {
    return (
      <Panel title="Punto de equilibrio">
        <p className="flex items-start gap-2 text-[13px] leading-relaxed text-muted-foreground">
          <Info size={15} className="mt-0.5 shrink-0" /> Hacen falta por lo menos 3 reservas en el mes para calcular cuántas se necesitan para cubrir los fijos.
        </p>
      </Panel>
    );
  }
  const covered = be.needed !== null && be.bookings >= be.needed;
  const scale = Math.max(be.bookings, be.needed ?? be.bookings, 1);
  return (
    <Panel title="Punto de equilibrio" hint="Cuántas reservas hacen falta para pagar los fijos del mes.">
      {be.needed === null ? (
        <p className="flex items-start gap-2 rounded-xl bg-rose-500/10 px-3 py-2.5 text-[13px] leading-snug text-rose-800 dark:text-rose-200">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" />
          Este mes cada reserva deja {money(Math.round(be.perBooking), currency)} y cuesta {money(Math.round(be.variablePerBooking), currency)} en gastos variables: no queda nada para los fijos.
        </p>
      ) : (
        <>
          <div className="flex items-end justify-between gap-3">
            <p className="text-[30px] font-semibold leading-none tracking-tight">
              {be.bookings} <span className="text-[15px] font-medium text-muted-foreground">de {be.needed} reservas</span>
            </p>
            {covered ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 text-[12px] font-semibold leading-6 text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 size={13} /> Fijos cubiertos
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 text-[12px] font-semibold leading-6">
                <Target size={13} /> Faltan {be.needed - be.bookings}
              </span>
            )}
          </div>
          <div className="relative mt-3 h-2.5 overflow-hidden rounded-full bg-indigo-500/15" role="img" aria-label={`${be.bookings} reservas de ${be.needed} necesarias`}>
            <div className="h-full rounded-full bg-indigo-600 dark:bg-indigo-400" style={{ width: `${pctOf(be.bookings, scale)}%` }} />
            <span className="absolute inset-y-0 w-[2px] bg-foreground/70" style={{ left: `calc(${pctOf(be.needed, scale)}% - 1px)` }} />
          </div>
          <p className="mt-3 text-[12.5px] leading-relaxed text-muted-foreground">
            Cada reserva deja ≈ <strong className="whitespace-nowrap font-semibold text-foreground">{money(Math.round(be.perBooking), currency)}</strong> y cuesta ≈{" "}
            <span className="whitespace-nowrap">{money(Math.round(be.variablePerBooking), currency)}</span> en gastos variables: quedan{" "}
            <strong className="whitespace-nowrap font-semibold text-foreground">{money(Math.round(be.contribution), currency)}</strong> para los fijos (<span className="whitespace-nowrap">{money(Math.round(be.fixedCosts), currency)}</span> este mes).
            {covered ? " Desde la que cubrió los fijos, cada reserva es ganancia." : null}
          </p>
        </>
      )}
    </Panel>
  );
}

// ── Lo que no cuenta ─────────────────────────────────────────────────────────

export function OutsidePanel({ pnl }: { pnl: Pnl }) {
  const cur = pnl.currency;
  if (!pnl.outside.out.length && !pnl.outside.in.length) return null;
  return (
    <Panel title="Se movió, pero no es ganancia ni gasto" hint="Retiros y aportes de socios, garantías, fondos a rendir, cambio de moneda: no entran en el resultado.">
      <ul className="divide-y text-[13px]">
        {pnl.outside.out.map((l) => (
          <li key={`o${l.key}`} className="flex items-center justify-between gap-3 py-1.5">
            <span className="truncate">{l.label}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">salió {money(l.amount, cur)}</span>
          </li>
        ))}
        {pnl.outside.in.map((l) => (
          <li key={`i${l.key}`} className="flex items-center justify-between gap-3 py-1.5">
            <span className="truncate">{l.label}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">entró {money(l.amount, cur)}</span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
