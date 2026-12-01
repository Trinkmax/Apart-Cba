import Link from "next/link";
import { ArrowRight, ClipboardCheck, Flag } from "lucide-react";
import type { CashControl, DebtsOverview } from "@/lib/actions/cash-control";
import { totalsByCurrency } from "@/lib/cash/control";
import { money } from "@/lib/tex/format";
import { cn } from "@/lib/utils";
import { controlStatus } from "./labels";

/**
 * Arriba de Caja: si falta el punto de partida, eso primero (sin él los saldos
 * no son reales); después, cómo viene el arqueo y cuánto te deben y debés.
 */
export function ControlStrip({ control, debts }: { control: CashControl; debts: DebtsOverview }) {
  const pending = control.accounts.filter((a) => !a.opening_balance_at);
  const started = control.accounts.filter((a) => a.opening_balance_at);
  const upToDate = started.filter((a) => {
    const s = controlStatus(a, control.nowMs);
    return !s.stale && s.tone !== "bad";
  }).length;

  const open = debts.manual.filter((d) => d.status === "abierta" || d.status === "vencida");
  const owedToUs = totalsByCurrency([
    ...debts.settlements.filter((s) => s.direction === "cobrar").map((s) => ({ amount: s.amount, currency: s.currency })),
    ...debts.guests.map((g) => ({ amount: g.remaining, currency: g.currency })),
    ...open.filter((d) => d.direction === "cobrar").map((d) => ({ amount: d.remaining, currency: d.currency })),
  ]);
  const weOwe = totalsByCurrency([
    ...debts.settlements.filter((s) => s.direction === "pagar" && !s.before_start).map((s) => ({ amount: s.amount, currency: s.currency })),
    ...open.filter((d) => d.direction === "pagar").map((d) => ({ amount: d.remaining, currency: d.currency })),
  ]);
  const overdue = open.filter((d) => d.status === "vencida").length;

  return (
    <div className="space-y-3">
      {pending.length > 0 && control.canStart ? (
        <Link
          href="/dashboard/caja/arqueo"
          className="group flex items-center gap-3 rounded-2xl border border-indigo-200 bg-indigo-50/70 px-4 py-3.5 transition-colors hover:bg-indigo-50 dark:border-indigo-900/60 dark:bg-indigo-950/25 dark:hover:bg-indigo-950/40"
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-indigo-600 text-white">
            <Flag size={17} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium">{started.length === 0 ? "Arrancá el control de Caja" : `Faltan ${pending.length === 1 ? "una cuenta" : `${pending.length} cuentas`} sin saldo inicial`}</span>
            <span className="block text-sm text-muted-foreground">Poné con cuánto arranca cada cuenta hoy. Desde ahí, los saldos son reales y todo lo que entra y sale suma.</span>
          </span>
          <span className="hidden shrink-0 items-center gap-1 text-sm font-medium text-indigo-700 sm:inline-flex dark:text-indigo-300">
            Poner saldos <ArrowRight size={15} className="transition-transform group-hover:translate-x-0.5" />
          </span>
        </Link>
      ) : null}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 sm:gap-3">
        <Tile href="/dashboard/caja/arqueo" label="Arqueo" icon={<ClipboardCheck size={14} />}>
          {started.length === 0 ? (
            <span className="text-muted-foreground">Sin punto de partida</span>
          ) : (
            <>
              <span className="tabular-nums">
                {upToDate} de {started.length}
              </span>{" "}
              <span className="text-sm font-normal text-muted-foreground">al día</span>
            </>
          )}
        </Tile>
        <Tile href="/dashboard/caja/deudas" label="Te deben" tone="in">
          {owedToUs.length ? owedToUs.map((t) => money(t.amount, t.currency)).join(" · ") : <span className="text-muted-foreground">{money(0)}</span>}
        </Tile>
        <Tile href="/dashboard/caja/deudas" label={overdue ? `Debés · ${overdue} vencida${overdue === 1 ? "" : "s"}` : "Debés"} tone="out">
          {weOwe.length ? weOwe.map((t) => money(t.amount, t.currency)).join(" · ") : <span className="text-muted-foreground">{money(0)}</span>}
        </Tile>
      </div>
    </div>
  );
}

function Tile({ href, label, icon, tone, children }: { href: string; label: string; icon?: React.ReactNode; tone?: "in" | "out"; children: React.ReactNode }) {
  return (
    <Link href={href} className="group flex items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 transition-colors hover:border-foreground/20">
      <span className="min-w-0">
        <span className={cn("flex items-center gap-1.5 text-xs", tone === "in" ? "text-emerald-700 dark:text-emerald-300" : tone === "out" ? "text-rose-700 dark:text-rose-300" : "text-muted-foreground")}>
          {icon}
          {label}
        </span>
        <span className="mt-0.5 block truncate text-lg font-semibold tracking-tight tabular-nums">{children}</span>
      </span>
      <ArrowRight size={15} className="shrink-0 text-muted-foreground/40 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
    </Link>
  );
}
