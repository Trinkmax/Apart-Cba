"use client";

import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { money } from "@/lib/tex/format";
import { monthLabel } from "@/lib/admin/periods";
import { adminHref } from "@/lib/admin/nav";
import type { TrendPoint } from "@/lib/admin/finance/pnl";
import { compactMoney, niceTicks } from "./fin-style";

/**
 * Los últimos meses: por mes, lo que entró (teal) al lado de lo que salió
 * (fijo violeta abajo, variable naranja arriba), y la ganancia como una línea
 * en la tinta del texto. Un solo eje en pesos. El mes en curso va más claro.
 * Pasar el mouse (o el foco) por un mes muestra sus números; también están en
 * la tabla.
 */
export function TrendChart({ points, currency, currentMonth, selected }: { points: TrendPoint[]; currency: string; currentMonth: string; selected: string }) {
  const [hover, setHover] = React.useState<number | null>(null);
  const [table, setTable] = React.useState(false);
  const W = 640;
  const H = 230;
  const pad = { l: 56, r: 16, t: 14, b: 28 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const lo = Math.min(0, ...points.map((p) => p.result));
  const hi = Math.max(1, ...points.map((p) => Math.max(p.income, p.expenses, p.result)));
  const ticks = niceTicks(lo, hi, 4);
  const yMin = ticks[0];
  const yMax = ticks[ticks.length - 1];
  const y = (v: number) => pad.t + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH;
  const band = plotW / Math.max(1, points.length);
  const bar = Math.min(22, band * 0.28);
  const cx = (i: number) => pad.l + band * i + band / 2;
  const linePts = points.map((p, i) => `${cx(i)},${y(p.result)}`).join(" ");
  const last = points.length - 1;
  const hp = hover !== null ? points[hover] : null;

  const col = (x: number, top: number, bottom: number, color: string, round: boolean, key: string, faded: boolean) => {
    const h = Math.max(0, y(bottom) - y(top));
    if (h < 0.5) return null;
    const r = round ? Math.min(4, h) : 0;
    const x0 = x;
    const yt = y(top);
    const d = round
      ? `M${x0},${yt + h} L${x0},${yt + r} Q${x0},${yt} ${x0 + r},${yt} L${x0 + bar - r},${yt} Q${x0 + bar},${yt} ${x0 + bar},${yt + r} L${x0 + bar},${yt + h} Z`
      : `M${x0},${yt} H${x0 + bar} V${yt + h} H${x0} Z`;
    return <path key={key} d={d} fill={color} opacity={faded ? 0.55 : 1} />;
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-muted-foreground">
          <li className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-[3px] bg-[var(--fin-in)]" /> Entró
          </li>
          <li className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-[3px] bg-[var(--fin-fixed)]" /> Gastos fijos
          </li>
          <li className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-[3px] bg-[var(--fin-var)]" /> Gastos variables
          </li>
          <li className="flex items-center gap-1.5">
            <span className="h-[2px] w-3.5 rounded-full bg-[var(--fin-ink)]" /> Ganancia
          </li>
        </ul>
        <button type="button" onClick={() => setTable((t) => !t)} className="text-[12px] font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
          {table ? "Ver el gráfico" : "Ver como tabla"}
        </button>
      </div>

      {table ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-[12.5px]">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                <th className="py-1.5 font-medium">Mes</th>
                <th className="py-1.5 text-right font-medium">Entró</th>
                <th className="py-1.5 text-right font-medium">Fijos</th>
                <th className="py-1.5 text-right font-medium">Variables</th>
                <th className="py-1.5 text-right font-medium">Ganancia</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {points.map((p) => (
                <tr key={p.month}>
                  <td className="py-1.5">
                    <Link href={adminHref.finance(p.month === currentMonth ? undefined : p.month)} className="hover:underline">
                      {monthLabel(p.month, { capitalize: true })}
                      {p.month === currentMonth ? " (en curso)" : ""}
                    </Link>
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{money(p.income, currency)}</td>
                  <td className="py-1.5 text-right tabular-nums">{money(p.fixed, currency)}</td>
                  <td className="py-1.5 text-right tabular-nums">{money(p.variable, currency)}</td>
                  <td className={cn("py-1.5 text-right font-semibold tabular-nums", p.result < 0 && "text-rose-600 dark:text-rose-400")}>{money(p.result, currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="-mx-1 overflow-x-auto px-1 [scrollbar-width:thin]">
        <div className="relative min-w-[520px]">
          <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Entró, salió y ganancia de ${points.map((p) => monthLabel(p.month)).join(", ")}. Ver como tabla para los números.`}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke={t === 0 ? "var(--fin-ink)" : "var(--fin-grid)"} strokeOpacity={t === 0 ? 0.25 : 1} strokeWidth={1} />
                <text x={pad.l - 8} y={y(t)} textAnchor="end" dominantBaseline="middle" className="fill-muted-foreground text-[10.5px] tabular-nums">
                  {compactMoney(t, currency)}
                </text>
              </g>
            ))}
            {points.map((p, i) => {
              const faded = p.month === currentMonth;
              const x = cx(i);
              const incomeX = x - bar - 1;
              const outX = x + 1;
              const fixedTop = p.fixed;
              const varTop = p.fixed + p.variable;
              return (
                <g key={p.month} opacity={hover !== null && hover !== i ? 0.45 : 1}>
                  {col(incomeX, p.income, 0, "var(--fin-in)", true, "in", faded)}
                  {col(outX, fixedTop, 0, "var(--fin-fixed)", p.variable < 0.5, "fx", faded)}
                  {p.variable > 0.5 ? col(outX, varTop, fixedTop + (p.fixed > 0.5 ? (yMax - yMin) * (2 / plotH) : 0), "var(--fin-var)", true, "vr", faded) : null}
                  <text x={x} y={H - 9} textAnchor="middle" className={cn("text-[10.5px]", p.month === selected ? "fill-foreground font-semibold" : "fill-muted-foreground")}>
                    {monthLabel(p.month, { short: true }).slice(0, 3)}
                    {faded ? "*" : ""}
                  </text>
                </g>
              );
            })}
            <polyline points={linePts} fill="none" stroke="var(--fin-ink)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {points.map((p, i) => (
              <circle key={p.month} cx={cx(i)} cy={y(p.result)} r={4.5} fill={p.result < 0 ? "var(--fin-loss)" : "var(--fin-ink)"} stroke="var(--card)" strokeWidth={2} />
            ))}
            {points.length ? (
              <text x={Math.min(cx(last) + 8, W - pad.r)} y={y(points[last].result) - 10} textAnchor="end" className="fill-foreground text-[11px] font-semibold tabular-nums">
                {compactMoney(points[last].result, currency)}
              </text>
            ) : null}
            {/* Las zonas para pasar el mouse: todo el alto de cada mes. */}
            {points.map((p, i) => (
              <rect
                key={`hit-${p.month}`}
                x={pad.l + band * i}
                y={pad.t}
                width={band}
                height={plotH + pad.b}
                fill="transparent"
                tabIndex={0}
                aria-label={`${monthLabel(p.month)}: entró ${money(p.income, currency)}, salió ${money(p.expenses, currency)}, ganancia ${money(p.result, currency)}`}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                className="cursor-default outline-none"
              />
            ))}
          </svg>
          {hp && hover !== null ? (
            <div
              className="pointer-events-none absolute top-1 z-10 w-52 rounded-xl border bg-popover p-3 text-[12px] shadow-lg"
              style={{ left: `clamp(0px, calc(${((cx(hover) / W) * 100).toFixed(2)}% - 104px), calc(100% - 13rem))` }}
            >
              <p className="font-semibold">
                {monthLabel(hp.month, { capitalize: true })}
                {hp.month === currentMonth ? <span className="font-normal text-muted-foreground"> · en curso</span> : null}
              </p>
              <dl className="mt-1.5 space-y-1">
                <TipRow color="var(--fin-in)" label="Entró" value={money(hp.income, currency)} />
                <TipRow color="var(--fin-fixed)" label="Fijos" value={money(hp.fixed, currency)} />
                <TipRow color="var(--fin-var)" label="Variables" value={money(hp.variable, currency)} />
                <div className="mt-1 flex items-center justify-between border-t pt-1 font-semibold">
                  <dt>Ganancia</dt>
                  <dd className={cn("tabular-nums", hp.result < 0 && "text-rose-600 dark:text-rose-400")}>{money(hp.result, currency)}</dd>
                </div>
              </dl>
            </div>
          ) : null}
        </div>
          {points.some((p) => p.month === currentMonth) ? <p className="mt-1 text-[11px] text-muted-foreground">* El mes en curso todavía no terminó.</p> : null}
        </div>
      )}
    </div>
  );
}

function TipRow({ color, label, value }: { color: string; label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="flex items-center gap-1.5 text-muted-foreground">
        <span className="size-2 rounded-[2px]" style={{ backgroundColor: color }} /> {label}
      </dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
