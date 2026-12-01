"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Banknote, Check, CircleAlert, Keyboard, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { saveCashCount, type ControlAccount } from "@/lib/actions/cash-control";
import { countTone, sumDenominations, type DenominationCount } from "@/lib/cash/control";
import { parseAmountInput } from "@/lib/format";
import { money } from "@/lib/tex/format";
import { cn } from "@/lib/utils";
import { AmountInput } from "./amount-input";
import { BillCounter } from "./bill-counter";
import { ACCOUNT_TYPE_LABEL } from "./labels";

/**
 * Arqueo de una cuenta o de varias seguidas («Arquear todas»): lo contado
 * contra lo que dice el sistema, la diferencia en vivo y qué hacer con ella.
 */
export function CountDialog({ accounts, onClose }: { accounts: ControlAccount[]; onClose: () => void }) {
  const router = useRouter();
  const [index, setIndex] = React.useState(0);
  const [done, setDone] = React.useState<Array<{ name: string; difference: number; currency: string; adjusted: boolean; skipped?: boolean }>>([]);
  const account = accounts[index] ?? null;

  const finish = (list = done) => {
    router.refresh();
    if (accounts.length > 1) {
      const counted = list.filter((d) => !d.skipped);
      const off = counted.filter((d) => d.difference !== 0);
      toast.success(`Arqueo terminado: ${counted.length} ${counted.length === 1 ? "cuenta" : "cuentas"}.`, {
        description: off.length ? `${off.length} con diferencia: ${off.map((d) => d.name).join(", ")}.` : "Todo coincidía.",
      });
    }
    onClose();
  };

  const next = (entry: (typeof done)[number]) => {
    const list = [...done, entry];
    setDone(list);
    if (index + 1 >= accounts.length) finish(list);
    else setIndex(index + 1);
  };

  if (!account) return null;
  return (
    <Dialog open onOpenChange={(o) => !o && (done.length ? finish() : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <CountStep
          key={account.id}
          account={account}
          step={accounts.length > 1 ? { at: index + 1, of: accounts.length } : null}
          onSaved={(r) => next({ name: account.name, currency: account.currency, ...r })}
          onSkip={accounts.length > 1 ? () => next({ name: account.name, currency: account.currency, difference: 0, adjusted: false, skipped: true }) : null}
        />
      </DialogContent>
    </Dialog>
  );
}

function CountStep({
  account: a,
  step,
  onSaved,
  onSkip,
}: {
  account: ControlAccount;
  step: { at: number; of: number } | null;
  onSaved: (r: { difference: number; adjusted: boolean }) => void;
  onSkip: (() => void) | null;
}) {
  const [mode, setMode] = React.useState<"total" | "billetes">("total");
  const [text, setText] = React.useState("");
  const [counts, setCounts] = React.useState<DenominationCount>({});
  const [loose, setLoose] = React.useState("");
  const [adjust, setAdjust] = React.useState(true);
  const [note, setNote] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  const counted = mode === "billetes" ? sumDenominations(counts, parseAmountInput(loose) ?? 0) : parseAmountInput(text);
  const hasCount = counted !== null && (mode === "total" ? Boolean(text.trim()) : counted > 0 || Boolean(loose.trim()));
  const result = hasCount && counted !== null ? countTone(counted, a.balance) : null;

  const save = async () => {
    if (!hasCount || counted === null) return;
    setSaving(true);
    try {
      const r = await saveCashCount({
        accountId: a.id,
        counted,
        denominations: mode === "billetes" ? counts : null,
        note: note.trim() || null,
        adjust: result?.tone !== "coincide" && adjust,
      });
      if (!r.ok) return void toast.error(r.error);
      if (!step) {
        toast.success(
          r.difference === 0 ? `${a.name}: coincide.` : r.adjusted ? `${a.name}: ajustada a lo contado.` : `${a.name}: arqueo guardado sin ajustar.`,
          r.difference !== 0 ? { description: `Diferencia de ${money(Math.abs(r.difference), a.currency)} (${r.difference > 0 ? "sobraba" : "faltaba"}).` } : undefined,
        );
      }
      onSaved({ difference: r.difference, adjusted: r.adjusted });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      className="space-y-5"
    >
      <DialogHeader>
        {step ? <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Cuenta {step.at} de {step.of}</p> : null}
        <DialogTitle className="flex items-center gap-2">
          <span className="size-2.5 rounded-full" style={{ backgroundColor: a.color ?? "#0F766E" }} aria-hidden />
          {a.name}
        </DialogTitle>
        <DialogDescription>
          {ACCOUNT_TYPE_LABEL[a.type] ?? a.type} · {a.currency}. {a.type === "efectivo" ? "Contá la plata que hay ahora." : "Mirá el saldo que muestra la app ahora."}
        </DialogDescription>
      </DialogHeader>

      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-xl border bg-muted/30 px-3.5 py-3">
          <p className="text-xs text-muted-foreground">El sistema dice</p>
          <p className={cn("mt-0.5 text-lg font-semibold tabular-nums", a.balance < -0.004 && "text-rose-600 dark:text-rose-400")}>{money(a.balance, a.currency)}</p>
        </div>
        <div
          className={cn(
            "rounded-xl border px-3.5 py-3 transition-colors",
            !result && "border-dashed",
            result?.tone === "coincide" && "border-emerald-300 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/40",
            result && result.tone !== "coincide" && "border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40",
          )}
          aria-live="polite"
        >
          <p className="text-xs text-muted-foreground">Diferencia</p>
          <p className="mt-0.5 text-lg font-semibold tabular-nums">
            {!result ? (
              <span className="text-muted-foreground/60">—</span>
            ) : result.tone === "coincide" ? (
              <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
                <Check size={17} /> Coincide
              </span>
            ) : (
              <span className="text-amber-800 dark:text-amber-300">
                {result.tone === "sobra" ? "Sobran " : "Faltan "}
                {money(Math.abs(result.difference), a.currency)}
              </span>
            )}
          </p>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <label htmlFor={`count-${a.id}`} className="text-sm font-medium">
            ¿Cuánto hay?
          </label>
          {a.type === "efectivo" ? (
            <div className="inline-flex rounded-lg border p-0.5 text-xs">
              <button type="button" onClick={() => setMode("total")} className={cn("inline-flex items-center gap-1 rounded-md px-2 py-1", mode === "total" ? "bg-muted font-medium" : "text-muted-foreground")}>
                <Keyboard size={13} /> Total
              </button>
              <button type="button" onClick={() => setMode("billetes")} className={cn("inline-flex items-center gap-1 rounded-md px-2 py-1", mode === "billetes" ? "bg-muted font-medium" : "text-muted-foreground")}>
                <Banknote size={13} /> Billetes
              </button>
            </div>
          ) : null}
        </div>
        {mode === "total" ? (
          <AmountInput id={`count-${a.id}`} value={text} onChange={setText} currency={a.currency} size="lg" placeholder="0" autoFocus invalid={Boolean(text.trim()) && parseAmountInput(text) === null} />
        ) : (
          <BillCounter
            currency={a.currency}
            counts={counts}
            loose={loose}
            onChange={(n) => {
              setCounts(n.counts);
              setLoose(n.loose);
            }}
          />
        )}
      </div>

      {result && result.tone !== "coincide" ? (
        <fieldset className="space-y-2">
          <legend className="sr-only">Qué hacer con la diferencia</legend>
          <Choice
            checked={adjust}
            onSelect={() => setAdjust(true)}
            title="Ajustar el saldo a lo contado"
            body={`Entra un ajuste de ${money(Math.abs(result.difference), a.currency)} y la cuenta queda igual a lo que hay. No cuenta como ganancia ni como gasto.`}
          />
          <Choice checked={!adjust} onSelect={() => setAdjust(false)} title="Dejarlo así, lo reviso" body="Se guarda el arqueo con la diferencia y el saldo no cambia. Queda marcado hasta el próximo arqueo." />
        </fieldset>
      ) : null}

      {result && result.tone !== "coincide" ? (
        <div className="space-y-1.5">
          <label htmlFor={`note-${a.id}`} className="flex items-center gap-1.5 text-sm font-medium">
            <CircleAlert size={14} className="text-amber-600" /> ¿Sabés por qué?
          </label>
          <Textarea id={`note-${a.id}`} value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={300} placeholder="Ej.: falta cargar el pago a la de limpieza del martes" />
        </div>
      ) : null}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
        {onSkip ? (
          <Button type="button" variant="ghost" onClick={onSkip} disabled={saving}>
            Saltear esta
          </Button>
        ) : (
          <span />
        )}
        <Button type="submit" disabled={!hasCount || saving} className="gap-2">
          {saving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
          {step && step.at < step.of ? "Guardar y seguir" : "Guardar arqueo"}
        </Button>
      </div>

      {a.history.length ? (
        <div className="border-t pt-3">
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">Últimos controles</p>
          <ul className="space-y-1 text-xs">
            {a.history.slice(0, 4).map((h) => (
              <li key={h.id} className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">
                  {new Date(h.counted_at).toLocaleDateString("es-AR", { day: "numeric", month: "short" })} · {h.kind === "inicio" ? "Saldo inicial" : "Arqueo"}
                  {h.counted_by_name ? ` · ${h.counted_by_name}` : ""}
                </span>
                <span className="tabular-nums">
                  {h.kind === "inicio" ? money(h.counted_balance, a.currency) : Math.abs(h.difference) < 0.5 ? "coincidía" : `${h.difference > 0 ? "+" : "−"}${money(Math.abs(h.difference), a.currency)}${h.adjusted ? " (ajustado)" : ""}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </form>
  );
}

function Choice({ checked, onSelect, title, body }: { checked: boolean; onSelect: () => void; title: string; body: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onSelect}
      className={cn("flex w-full gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors", checked ? "border-foreground/30 bg-muted/50" : "hover:bg-muted/30")}
    >
      <span className={cn("mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border", checked && "border-foreground")}>
        {checked ? <span className="size-2 rounded-full bg-foreground" /> : null}
      </span>
      <span>
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs leading-relaxed text-muted-foreground">{body}</span>
      </span>
    </button>
  );
}
