"use client";

import * as React from "react";
import { Minus, Plus } from "lucide-react";
import { DENOMINATIONS, sumDenominations, type DenominationCount } from "@/lib/cash/control";
import { parseAmountInput } from "@/lib/format";
import { money } from "@/lib/tex/format";
import { AmountInput } from "./amount-input";

/**
 * Contar efectivo por billete: cantidad de cada uno y lo suelto aparte. El
 * total se va armando solo; es lo que más se equivoca a mano.
 */
export function BillCounter({
  currency,
  counts,
  loose,
  onChange,
}: {
  currency: string;
  counts: DenominationCount;
  loose: string;
  onChange: (next: { counts: DenominationCount; loose: string; total: number }) => void;
}) {
  const faces = DENOMINATIONS[currency] ?? DENOMINATIONS.ARS;
  const looseN = parseAmountInput(loose) ?? 0;
  const total = sumDenominations(counts, looseN);
  const emit = (nextCounts: DenominationCount, nextLoose = loose) =>
    onChange({ counts: nextCounts, loose: nextLoose, total: sumDenominations(nextCounts, parseAmountInput(nextLoose) ?? 0) });
  const setQty = (face: number, qty: number) => emit({ ...counts, [String(face)]: Math.max(0, Math.min(99_999, Math.floor(qty) || 0)) });

  return (
    <div className="space-y-3">
      <ul className="divide-y rounded-xl border">
        {faces.map((face) => {
          const qty = counts[String(face)] ?? 0;
          return (
            <li key={face} className="flex items-center gap-3 px-3 py-2">
              <span className="w-24 shrink-0 text-sm font-medium tabular-nums">{money(face, currency)}</span>
              <div className="flex items-center rounded-lg border">
                <button
                  type="button"
                  aria-label={`Uno menos de ${money(face, currency)}`}
                  onClick={() => setQty(face, qty - 1)}
                  disabled={qty <= 0}
                  className="grid size-9 place-items-center text-muted-foreground transition-colors hover:text-foreground disabled:opacity-30"
                >
                  <Minus size={14} />
                </button>
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label={`Cantidad de billetes de ${money(face, currency)}`}
                  value={qty ? String(qty) : ""}
                  placeholder="0"
                  onChange={(e) => setQty(face, Number(e.target.value.replace(/\D/g, "")))}
                  onFocus={(e) => e.currentTarget.select()}
                  className="h-9 w-12 bg-transparent text-center text-sm tabular-nums outline-none placeholder:text-muted-foreground/40"
                />
                <button
                  type="button"
                  aria-label={`Uno más de ${money(face, currency)}`}
                  onClick={() => setQty(face, qty + 1)}
                  className="grid size-9 place-items-center text-muted-foreground transition-colors hover:text-foreground"
                >
                  <Plus size={14} />
                </button>
              </div>
              <span className="ml-auto text-right text-sm tabular-nums text-muted-foreground">{qty ? money(face * qty, currency) : ""}</span>
            </li>
          );
        })}
        <li className="flex items-center gap-3 px-3 py-2">
          <span className="w-24 shrink-0 text-sm text-muted-foreground">Monedas y suelto</span>
          <AmountInput value={loose} onChange={(t) => emit(counts, t)} currency={currency} placeholder="0" className="h-9 w-36" />
        </li>
      </ul>
      <div className="flex items-baseline justify-between px-1">
        <span className="text-sm text-muted-foreground">Total contado</span>
        <span className="text-lg font-semibold tabular-nums">{money(total, currency)}</span>
      </div>
    </div>
  );
}
