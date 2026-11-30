"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { addMonths, monthLabel } from "@/lib/admin/periods";

/** «‹ Noviembre 2026 ›»: el mes que se está mirando, en la URL (`?mes=2026-11`). */
export function MonthPicker({ month, currentMonth, className }: { month: string; currentMonth: string; className?: string }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const hrefFor = (m: string) => {
    const q = new URLSearchParams(params.toString());
    if (m === currentMonth) q.delete("mes");
    else q.set("mes", m);
    const s = q.toString();
    return s ? `${pathname}?${s}` : pathname;
  };
  const next = addMonths(month, 1);
  const canNext = next <= currentMonth;
  const arrow = "flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground";
  return (
    <div className={cn("inline-flex items-center gap-0.5 rounded-full border bg-card p-0.5", className)}>
      <Link href={hrefFor(addMonths(month, -1))} aria-label="Mes anterior" className={arrow} scroll={false}>
        <ChevronLeft size={16} />
      </Link>
      <span className="min-w-[8.5rem] px-1 text-center text-[13px] font-semibold tabular-nums">{monthLabel(month, { capitalize: true })}</span>
      {canNext ? (
        <Link href={hrefFor(next)} aria-label="Mes siguiente" className={arrow} scroll={false}>
          <ChevronRight size={16} />
        </Link>
      ) : (
        <span aria-hidden className={cn(arrow, "pointer-events-none opacity-30")}>
          <ChevronRight size={16} />
        </span>
      )}
    </div>
  );
}
