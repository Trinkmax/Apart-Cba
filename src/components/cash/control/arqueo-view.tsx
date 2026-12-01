"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Banknote, Check, ChevronRight, ClipboardCheck, Flag, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { setStartingBalances, type CashControl, type ControlAccount } from "@/lib/actions/cash-control";
import { sumDenominations, type DenominationCount } from "@/lib/cash/control";
import { parseAmountInput } from "@/lib/format";
import { money } from "@/lib/tex/format";
import { cn } from "@/lib/utils";
import { AmountInput } from "./amount-input";
import { BillCounter } from "./bill-counter";
import { CountDialog } from "./count-dialog";
import { ACCOUNT_TYPE_LABEL, controlStatus, TONE_CLASS, TONE_DOT } from "./labels";

export function ArqueoView({ control }: { control: CashControl }) {
  const nowMs = control.nowMs;
  const pending = control.accounts.filter((a) => !a.opening_balance_at);
  const started = control.accounts.filter((a) => a.opening_balance_at);
  const [queue, setQueue] = React.useState<string[] | null>(null);

  const upToDate = started.filter((a) => !controlStatus(a, nowMs).stale && controlStatus(a, nowMs).tone !== "bad").length;

  return (
    <div className="space-y-6">
      {pending.length > 0 ? <StartingPoint accounts={pending} canStart={control.canStart} firstTime={started.length === 0} /> : null}

      {started.length > 0 ? (
        <section className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold tracking-tight">Cuentas con control</h2>
              <p className="text-sm text-muted-foreground">
                {upToDate === started.length ? "Todas al día." : `${upToDate} de ${started.length} al día.`} Arqueá cada cuenta al menos una vez por semana.
              </p>
            </div>
            {control.canCount && started.length > 1 ? (
              <Button onClick={() => setQueue(started.map((a) => a.id))} className="gap-2">
                <ClipboardCheck size={16} /> Arquear todas ({started.length})
              </Button>
            ) : null}
          </div>

          <ul className="divide-y overflow-hidden rounded-xl border bg-card">
            {started.map((a) => (
              <AccountRow key={a.id} account={a} nowMs={nowMs} canCount={control.canCount} onCount={() => setQueue([a.id])} />
            ))}
          </ul>
        </section>
      ) : null}

      {queue ? (
        <CountDialog
          key={queue.join(",")}
          accounts={queue.map((id) => started.find((a) => a.id === id)).filter((a): a is ControlAccount => Boolean(a))}
          onClose={() => setQueue(null)}
        />
      ) : null}
    </div>
  );
}

function AccountRow({ account: a, nowMs, canCount, onCount }: { account: ControlAccount; nowMs: number; canCount: boolean; onCount: () => void }) {
  const status = controlStatus(a, nowMs);
  return (
    // Celular: nombre e importe arriba, estado y botón abajo. Compu: todo en un renglón
    // (el envoltorio de abajo pasa a `contents` y sus hijos se ordenan con el resto).
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2.5 px-4 py-3.5 sm:flex-nowrap sm:gap-4">
      <div className="order-1 flex min-w-0 flex-1 items-center gap-3">
        <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: a.color ?? "#0F766E" }} aria-hidden />
        <div className="min-w-0">
          <p className="truncate font-medium">{a.name}</p>
          <p className="text-xs text-muted-foreground">
            {ACCOUNT_TYPE_LABEL[a.type] ?? a.type} · {a.currency}
          </p>
        </div>
      </div>
      <span className={cn("order-2 whitespace-nowrap text-right text-[15px] font-semibold tabular-nums sm:order-3 sm:w-40", a.balance < -0.004 && "text-rose-600 dark:text-rose-400")}>{money(a.balance, a.currency)}</span>
      <div className="order-3 flex w-full min-w-0 items-center justify-between gap-2 pl-5.5 sm:contents">
        <span className={cn("inline-flex min-w-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11.5px] font-medium sm:order-2 sm:shrink-0", TONE_CLASS[status.tone])}>
          <span className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[status.tone])} aria-hidden />
          <span className="truncate">{status.label}</span>
        </span>
        {canCount ? (
          <Button variant="outline" size="sm" onClick={onCount} className="shrink-0 sm:order-4">
            Arquear
          </Button>
        ) : null}
      </div>
    </li>
  );
}

// ─── Punto de partida ────────────────────────────────────────────────────────

type Draft = { text: string; counts: DenominationCount | null; loose: string };

function StartingPoint({ accounts, canStart, firstTime }: { accounts: ControlAccount[]; canStart: boolean; firstTime: boolean }) {
  const router = useRouter();
  const [drafts, setDrafts] = React.useState<Record<string, Draft>>({});
  const [counting, setCounting] = React.useState<ControlAccount | null>(null);
  const [saving, setSaving] = React.useState(false);

  const filled = accounts
    .map((a) => ({ a, n: parseAmountInput(drafts[a.id]?.text ?? "") }))
    .filter((x): x is { a: ControlAccount; n: number } => x.n !== null);
  const invalid = accounts.filter((a) => (drafts[a.id]?.text ?? "").trim() && parseAmountInput(drafts[a.id]!.text) === null);

  const save = async () => {
    if (!filled.length || invalid.length) return;
    setSaving(true);
    try {
      const r = await setStartingBalances({
        items: filled.map(({ a, n }) => ({ accountId: a.id, amount: n, denominations: drafts[a.id]?.counts ?? null })),
      });
      if (!r.ok) return void toast.error(r.error);
      toast.success(r.saved === 1 ? "Saldo inicial guardado." : `${r.saved} saldos iniciales guardados.`, {
        description: "Desde ahora, todo lo que entra y sale de esas cuentas suma a partir de ese saldo.",
      });
      setDrafts({});
      router.refresh();
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="overflow-hidden rounded-2xl border border-indigo-200 bg-indigo-50/60 dark:border-indigo-900/60 dark:bg-indigo-950/25">
      <div className="flex gap-3 px-4 pb-3 pt-4 sm:px-5">
        <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl bg-indigo-600 text-white">
          <Flag size={17} />
        </span>
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight">{firstTime ? "Punto de partida: con cuánto arranca cada cuenta" : `Faltan ${accounts.length === 1 ? "una cuenta" : `${accounts.length} cuentas`} sin saldo inicial`}</h2>
          <p className="mt-0.5 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            Escribí lo que hay <strong className="font-medium text-foreground">hoy</strong> en cada cuenta: lo que ves en la app del banco, o lo que contás en efectivo. Desde ese momento se suma todo lo que entra y sale. Lo de antes queda como historia y ya no cambia el saldo.
          </p>
        </div>
      </div>

      {canStart ? (
        <>
          <ul className="divide-y border-y border-indigo-200/70 bg-card dark:border-indigo-900/50">
            {accounts.map((a) => {
              const d = drafts[a.id] ?? { text: "", counts: null, loose: "" };
              const n = parseAmountInput(d.text);
              const bad = Boolean(d.text.trim()) && n === null;
              return (
                <li key={a.id} className="grid grid-cols-1 gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-4 sm:px-5">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: a.color ?? "#0F766E" }} aria-hidden />
                    <div className="min-w-0">
                      <p className="truncate font-medium">{a.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {ACCOUNT_TYPE_LABEL[a.type] ?? a.type} · {a.currency} · el sistema decía <span className="tabular-nums">{money(a.balance, a.currency)}</span>
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <AmountInput
                      value={d.text}
                      onChange={(text) => setDrafts((cur) => ({ ...cur, [a.id]: { ...d, text, counts: null } }))}
                      currency={a.currency}
                      placeholder="Saldo de hoy"
                      invalid={bad}
                      aria-label={`Saldo de hoy de ${a.name}`}
                      className="w-full sm:w-52"
                    />
                    {a.type === "efectivo" ? (
                      <Button type="button" variant="outline" size="icon" className="size-10 shrink-0" onClick={() => setCounting(a)} aria-label={`Contar billetes de ${a.name}`} title="Contar billetes">
                        <Banknote size={16} />
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <p className="text-xs text-muted-foreground">
              {invalid.length ? `Revisá ${invalid.length === 1 ? "un importe" : `${invalid.length} importes`}: escribilo como «1.250.000» o «980,50».` : "Podés guardar las que ya sabés y completar las demás después."}
            </p>
            <Button onClick={save} disabled={!filled.length || invalid.length > 0 || saving} className="gap-2 bg-indigo-600 text-white hover:bg-indigo-700">
              {saving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
              {filled.length ? `Arrancar con ${filled.length === 1 ? "este saldo" : `estos ${filled.length} saldos`}` : "Escribí al menos un saldo"}
            </Button>
          </div>
        </>
      ) : (
        <p className="border-t border-indigo-200/70 bg-card px-5 py-3 text-sm text-muted-foreground dark:border-indigo-900/50">
          El saldo inicial lo pone un administrador. Cuando esté, vas a poder arquear estas cuentas.
        </p>
      )}

      {counting ? (
        <Dialog open onOpenChange={(o) => !o && setCounting(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Contar billetes · {counting.name}</DialogTitle>
              <DialogDescription>Poné cuántos billetes hay de cada uno. El total pasa al saldo de hoy.</DialogDescription>
            </DialogHeader>
            <CountBills
              account={counting}
              initial={drafts[counting.id]}
              onDone={(draft) => {
                setDrafts((cur) => ({ ...cur, [counting.id]: draft }));
                setCounting(null);
              }}
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}

function CountBills({ account, initial, onDone }: { account: ControlAccount; initial?: Draft; onDone: (d: Draft) => void }) {
  const [counts, setCounts] = React.useState<DenominationCount>(initial?.counts ?? {});
  const [loose, setLoose] = React.useState(initial?.loose ?? "");
  const total = sumDenominations(counts, parseAmountInput(loose) ?? 0);
  return (
    <div className="space-y-4">
      <BillCounter
        currency={account.currency}
        counts={counts}
        loose={loose}
        onChange={(n) => {
          setCounts(n.counts);
          setLoose(n.loose);
        }}
      />
      <Button className="w-full gap-2" onClick={() => onDone({ text: total.toLocaleString("es-AR", { maximumFractionDigits: 2 }), counts, loose })}>
        Usar {money(total, account.currency)} <ChevronRight size={16} />
      </Button>
    </div>
  );
}
