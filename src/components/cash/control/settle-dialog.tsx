"use client";

import * as React from "react";
import { Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { parseAmountInput } from "@/lib/format";
import { money } from "@/lib/tex/format";
import { cn } from "@/lib/utils";
import { AmountInput, formatTyped } from "./amount-input";

export type SettleAccount = { id: string; name: string; currency: string; opening_balance_at: string | null };

/**
 * Cobrar o pagar algo pendiente: de qué cuenta sale (o a cuál entra), cuánto y
 * cuándo. Entra a Caja y lo pendiente se descuenta solo.
 */
export function SettleDialog({
  title,
  description,
  notice,
  direction,
  currency,
  max,
  fixedAmount,
  accounts,
  todayYmd,
  withNote,
  onSubmit,
  onClose,
}: {
  title: string;
  description: string;
  /** Algo que hay que leer antes de registrar (la nota de la liquidación). */
  notice?: React.ReactNode;
  direction: "cobrar" | "pagar";
  currency: string;
  max: number;
  /** Una liquidación se salda entera: el importe no se toca. */
  fixedAmount?: boolean;
  accounts: SettleAccount[];
  todayYmd: string;
  withNote?: boolean;
  onSubmit: (v: { accountId: string; amount: number; paidOn: string; note: string | null }) => Promise<boolean>;
  onClose: () => void;
}) {
  const usable = accounts.filter((a) => a.currency === currency);
  const [accountId, setAccountId] = React.useState(usable.find((a) => a.opening_balance_at)?.id ?? usable[0]?.id ?? "");
  const [text, setText] = React.useState(formatTyped(max));
  const [paidOn, setPaidOn] = React.useState(todayYmd);
  const [note, setNote] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  const amount = fixedAmount ? max : parseAmountInput(text);
  const tooMuch = amount !== null && amount - max > 0.009;
  const ok = Boolean(accountId) && amount !== null && amount > 0 && !tooMuch && Boolean(paidOn);
  const verb = direction === "cobrar" ? "cobro" : "pago";

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!ok || amount === null) return;
            setSaving(true);
            try {
              if (await onSubmit({ accountId, amount, paidOn, note: note.trim() || null })) onClose();
            } finally {
              setSaving(false);
            }
          }}
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {notice}

          {usable.length === 0 ? (
            <p className="rounded-lg bg-amber-500/10 px-3 py-2.5 text-sm text-amber-800 dark:text-amber-300">No hay ninguna cuenta de Caja en {currency}. Creala primero en Caja.</p>
          ) : (
            <div className="space-y-1.5">
              <Label>{direction === "cobrar" ? "¿A qué cuenta entró?" : "¿De qué cuenta salió?"}</Label>
              <div className="grid max-h-56 grid-cols-1 gap-1.5 overflow-y-auto pr-0.5 sm:grid-cols-2">
                {usable.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setAccountId(a.id)}
                    aria-pressed={accountId === a.id}
                    className={cn(
                      "truncate rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                      accountId === a.id ? "border-foreground/40 bg-muted font-medium" : "hover:bg-muted/40",
                    )}
                  >
                    {a.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
            <div className="space-y-1.5">
              <Label htmlFor="settle-amount">Importe</Label>
              {fixedAmount ? (
                <p className="flex h-10 items-center rounded-lg border bg-muted/30 px-3 text-[15px] font-medium tabular-nums">{money(max, currency)}</p>
              ) : (
                <AmountInput id="settle-amount" value={text} onChange={setText} currency={currency} invalid={tooMuch || (Boolean(text.trim()) && amount === null)} />
              )}
              {tooMuch ? <p className="text-xs text-rose-600">Falta {money(max, currency)}: no puede ser más.</p> : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="settle-date">Fecha</Label>
              <Input id="settle-date" type="date" value={paidOn} max={todayYmd} onChange={(e) => setPaidOn(e.target.value)} />
            </div>
          </div>

          {withNote ? (
            <div className="space-y-1.5">
              <Label htmlFor="settle-note">Nota (opcional)</Label>
              <Input id="settle-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="Ej.: transferencia del 1/12" />
            </div>
          ) : null}

          <Button type="submit" disabled={!ok || saving || usable.length === 0} className="w-full gap-2">
            {saving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
            Registrar {verb}
            {amount !== null && !tooMuch ? ` de ${money(amount, currency)}` : ""}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
