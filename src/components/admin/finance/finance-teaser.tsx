// El adelanto de Finanzas en el Resumen de Administración (sólo con acceso). Server component.
import Link from "next/link";
import { ArrowRight, LineChart } from "lucide-react";
import { money } from "@/components/admin/ui";
import { cn } from "@/lib/utils";
import { adminHref } from "@/lib/admin/nav";
import { monthName } from "@/lib/admin/periods";
import type { AdminCtx } from "@/lib/admin/server/access";
import { loadFinanceMonth } from "@/lib/admin/server/pnl-loader";

export async function FinanceTeaser({ ctx, month }: { ctx: AdminCtx; month: string }) {
  const f = await loadFinanceMonth(ctx, month).catch(() => null);
  if (!f) return null;
  const p = f.pnl;
  const isCurrent = month === ctx.today.slice(0, 7);
  return (
    <Link
      href={adminHref.finance(isCurrent ? undefined : month)}
      className="group flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-2xl border bg-card px-4 py-3.5 transition-colors hover:bg-muted/40 sm:px-5"
    >
      <span className="flex items-center gap-3">
        <span className="flex size-10 items-center justify-center rounded-full bg-indigo-500/10 text-indigo-600 dark:text-indigo-300">
          <LineChart size={18} />
        </span>
        <span>
          <span className="block text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">
            Ganancia de {monthName(month)}
            {isCurrent ? ", hasta hoy" : ""}
          </span>
          <span className={cn("block text-[22px] font-semibold tracking-tight", p.result < 0 && "text-rose-600 dark:text-rose-400")}>{money(p.result, p.currency)}</span>
        </span>
      </span>
      <span className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[12.5px] text-muted-foreground">
        <span>
          Entró <strong className="font-semibold text-foreground">{money(p.income.total, p.currency)}</strong>
        </span>
        <span>
          Salió <strong className="font-semibold text-foreground">{money(p.expenses.total, p.currency)}</strong>
        </span>
        {f.pending.total > 0 ? (
          <span>
            Falta pagar <strong className="font-semibold text-foreground">{money(f.pending.total, p.currency)}</strong> de fijos
          </span>
        ) : null}
        <span className="inline-flex items-center gap-1 font-medium text-foreground">
          Finanzas <ArrowRight size={13} className="transition-transform group-hover:translate-x-0.5" />
        </span>
      </span>
    </Link>
  );
}
