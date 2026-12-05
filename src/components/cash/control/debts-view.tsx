"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDownLeft, ArrowUpRight, CalendarClock, Check, ChevronDown, History, Loader2, MoreHorizontal, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Progress } from "@/components/ui/progress";
import {
  cancelDebt,
  markSettlementsSettledBeforeStart,
  settleDebt,
  settleSettlement,
  type DebtsOverview,
  type GuestDebt,
  type ManualDebt,
  type SettlementDebt,
} from "@/lib/actions/cash-control";
import { PARTY_LABEL, totalsByCurrency } from "@/lib/cash/control";
import { money } from "@/lib/tex/format";
import { cn } from "@/lib/utils";
import { SettlementNoteChip, SettlementNoteText } from "@/components/settlements/settlement-note";
import { DebtFormDialog } from "./debt-form-dialog";
import { SettleDialog } from "./settle-dialog";

type Settling =
  | { kind: "manual"; debt: ManualDebt }
  | { kind: "settlement"; s: SettlementDebt }
  | null;

const shortDate = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString("es-AR", { day: "numeric", month: "short" });

export function DebtsView({ data }: { data: DebtsOverview }) {
  const router = useRouter();
  const [creating, setCreating] = React.useState<"cobrar" | "pagar" | null>(null);
  const [settling, setSettling] = React.useState<Settling>(null);
  const [catchUp, setCatchUp] = React.useState(false);
  const [showClosed, setShowClosed] = React.useState(false);

  const open = data.manual.filter((d) => d.status === "abierta" || d.status === "vencida");
  const closed = data.manual.filter((d) => d.status === "saldada" || d.status === "anulada");
  const ownersOweUs = data.settlements.filter((s) => s.direction === "cobrar");
  const weOweOwners = data.settlements.filter((s) => s.direction === "pagar" && !s.before_start);
  const oldUnpaid = data.settlements.filter((s) => s.direction === "pagar" && s.before_start);
  const manualIn = open.filter((d) => d.direction === "cobrar");
  const manualOut = open.filter((d) => d.direction === "pagar");

  const owedToUs = totalsByCurrency([
    ...ownersOweUs.map((s) => ({ amount: s.amount, currency: s.currency })),
    ...data.guests.map((g) => ({ amount: g.remaining, currency: g.currency })),
    ...manualIn.map((d) => ({ amount: d.remaining, currency: d.currency })),
  ]);
  const weOwe = totalsByCurrency([...weOweOwners.map((s) => ({ amount: s.amount, currency: s.currency })), ...manualOut.map((d) => ({ amount: d.remaining, currency: d.currency }))]);
  const countIn = ownersOweUs.length + data.guests.length + manualIn.length;
  const countOut = weOweOwners.length + manualOut.length;
  const currencies = [...new Set(["ARS", ...data.accounts.map((a) => a.currency)])];

  const cancel = async (d: ManualDebt) => {
    if (!window.confirm(`¿Anular la deuda de ${d.party_name} por ${money(d.amount, d.currency)}? Lo ya cobrado o pagado queda en Caja.`)) return;
    const r = await cancelDebt(d.id);
    if (!r.ok) return void toast.error(r.error);
    toast.success("Deuda anulada.");
    router.refresh();
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <SummaryCard tone="in" title="Te deben" totals={owedToUs} count={countIn} />
        <SummaryCard tone="out" title="Debés" totals={weOwe} count={countOut} />
      </div>

      {data.canEdit ? (
        <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap">
          <Button onClick={() => setCreating("cobrar")} className="gap-2">
            <Plus size={16} /> Anotar lo que me deben
          </Button>
          <Button variant="outline" onClick={() => setCreating("pagar")} className="gap-2">
            <Plus size={16} /> Anotar lo que debo
          </Button>
        </div>
      ) : null}

      {oldUnpaid.length > 0 && data.canPaySettlements ? (
        <CatchUpBanner items={oldUnpaid} startedAt={data.startedAt} onStart={() => setCatchUp(true)} />
      ) : null}

      <Section title="Te deben" icon={<ArrowDownLeft size={16} />} tone="in" empty={countIn === 0 ? "Nadie te debe nada. Si alguien te debe, anotalo para que no se olvide." : null}>
        {ownersOweUs.length ? (
          <Group title="Propietarios" hint="Liquidaciones donde el propietario cobró de más y le debe a la administración.">
            {ownersOweUs.map((s) => (
              <SettlementRow key={s.id} s={s} canAct={data.canPaySettlements} onSettle={() => setSettling({ kind: "settlement", s })} />
            ))}
          </Group>
        ) : null}
        {data.guests.length ? (
          <Group title="Huéspedes que se fueron debiendo" hint="Reservas directas con la salida hecha y saldo sin cobrar. El cobro se registra en la reserva.">
            {data.guests.map((g) => (
              <GuestRow key={g.booking_id} g={g} />
            ))}
          </Group>
        ) : null}
        {manualIn.length ? (
          <Group title="Anotadas a mano">
            {manualIn.map((d) => (
              <ManualRow key={d.id} d={d} canAct={data.canEdit} onSettle={() => setSettling({ kind: "manual", debt: d })} onCancel={() => cancel(d)} />
            ))}
          </Group>
        ) : null}
      </Section>

      <Section title="Debés" icon={<ArrowUpRight size={16} />} tone="out" empty={countOut === 0 ? "No debés nada pendiente." : null}>
        {weOweOwners.length ? (
          <Group title="Liquidaciones a pagar" hint="Revisadas o enviadas y sin pago registrado.">
            {weOweOwners.map((s) => (
              <SettlementRow key={s.id} s={s} canAct={data.canPaySettlements} onSettle={() => setSettling({ kind: "settlement", s })} />
            ))}
          </Group>
        ) : null}
        {manualOut.length ? (
          <Group title="Anotadas a mano">
            {manualOut.map((d) => (
              <ManualRow key={d.id} d={d} canAct={data.canEdit} onSettle={() => setSettling({ kind: "manual", debt: d })} onCancel={() => cancel(d)} />
            ))}
          </Group>
        ) : null}
      </Section>

      {closed.length ? (
        <section>
          <button type="button" onClick={() => setShowClosed((v) => !v)} className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
            <History size={14} /> Saldadas y anuladas ({closed.length}) <ChevronDown size={14} className={cn("transition-transform", showClosed && "rotate-180")} />
          </button>
          {showClosed ? (
            <ul className="mt-2 divide-y rounded-xl border bg-card">
              {closed.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                  <span className="min-w-0 truncate">
                    <span className={cn(d.status === "anulada" && "line-through text-muted-foreground")}>{d.party_name}</span>
                    {d.description ? <span className="text-muted-foreground"> · {d.description}</span> : null}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {d.status === "anulada" ? "Anulada" : `${d.direction === "cobrar" ? "Cobrada" : "Pagada"}`} · <span className="tabular-nums">{money(d.amount, d.currency)}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {creating ? <DebtFormDialog owners={data.owners} currencies={currencies} initialDirection={creating} onClose={() => setCreating(null)} /> : null}

      {settling?.kind === "manual" ? (
        <SettleDialog
          title={settling.debt.direction === "cobrar" ? `Cobrar a ${settling.debt.party_name}` : `Pagarle a ${settling.debt.party_name}`}
          description={`${settling.debt.description ? `${settling.debt.description}. ` : ""}Falta ${money(settling.debt.remaining, settling.debt.currency)}${settling.debt.paid ? ` de ${money(settling.debt.amount, settling.debt.currency)}` : ""}. Podés registrar una parte.`}
          direction={settling.debt.direction}
          currency={settling.debt.currency}
          max={settling.debt.remaining}
          accounts={data.accounts}
          todayYmd={data.todayYmd}
          withNote
          onClose={() => setSettling(null)}
          onSubmit={async (v) => {
            const r = await settleDebt({ debtId: settling.debt.id, ...v });
            if (!r.ok) {
              toast.error(r.error);
              return false;
            }
            toast.success(r.remaining > 0 ? `Registrado. Falta ${money(r.remaining, settling.debt.currency)}.` : "Saldada.");
            router.refresh();
            return true;
          }}
        />
      ) : null}

      {settling?.kind === "settlement" ? (
        <SettleDialog
          title={settling.s.direction === "cobrar" ? `Cobrarle a ${settling.s.owner_name}` : `Pagarle a ${settling.s.owner_name}`}
          description={`Liquidación de ${settling.s.period}. Queda marcada como ${settling.s.direction === "cobrar" ? "cobrada" : "pagada"} y entra a Caja.`}
          notice={settling.s.note ? <SettlementNoteText note={settling.s.note} /> : null}
          direction={settling.s.direction}
          currency={settling.s.currency}
          max={settling.s.amount}
          fixedAmount
          accounts={data.accounts}
          todayYmd={data.todayYmd}
          onClose={() => setSettling(null)}
          onSubmit={async (v) => {
            const r = await settleSettlement({ settlementId: settling.s.id, accountId: v.accountId, paidOn: v.paidOn });
            if (!r.ok) {
              toast.error(r.error);
              return false;
            }
            toast.success(settling.s.direction === "cobrar" ? "Cobro registrado." : "Pago registrado.");
            router.refresh();
            return true;
          }}
        />
      ) : null}

      {catchUp ? <CatchUpDialog items={oldUnpaid} accounts={data.accounts} onClose={() => setCatchUp(false)} /> : null}
    </div>
  );
}

// ─── Piezas ──────────────────────────────────────────────────────────────────

function SummaryCard({ tone, title, totals, count }: { tone: "in" | "out"; title: string; totals: Array<{ currency: string; amount: number }>; count: number }) {
  return (
    <div className={cn("rounded-2xl border px-5 py-4", tone === "in" ? "border-emerald-200 bg-emerald-50/60 dark:border-emerald-900/60 dark:bg-emerald-950/25" : "border-rose-200 bg-rose-50/60 dark:border-rose-900/60 dark:bg-rose-950/25")}>
      <p className={cn("text-sm font-medium", tone === "in" ? "text-emerald-800 dark:text-emerald-300" : "text-rose-800 dark:text-rose-300")}>{title}</p>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        {totals.length ? (
          totals.map((t) => (
            <span key={t.currency} className="text-2xl font-semibold tracking-tight tabular-nums">
              {money(t.amount, t.currency)}
            </span>
          ))
        ) : (
          <span className="text-2xl font-semibold tracking-tight tabular-nums text-muted-foreground">{money(0)}</span>
        )}
      </div>
      <p className="mt-0.5 text-xs text-muted-foreground">{count === 0 ? "Nada pendiente" : count === 1 ? "1 pendiente" : `${count} pendientes`}</p>
    </div>
  );
}

function Section({ title, icon, tone, empty, children }: { title: string; icon: React.ReactNode; tone: "in" | "out"; empty: string | null; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
        <span className={cn("grid size-6 place-items-center rounded-full", tone === "in" ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-rose-500/15 text-rose-700 dark:text-rose-300")}>{icon}</span>
        {title}
      </h2>
      {empty ? <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">{empty}</p> : <div className="space-y-4">{children}</div>}
    </section>
  );
}

function Group({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="px-1">
        <p className="text-sm font-medium">{title}</p>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </div>
      <ul className="divide-y overflow-hidden rounded-xl border bg-card">{children}</ul>
    </div>
  );
}

function Row({ title, subtitle, amount, extra, actions }: { title: React.ReactNode; subtitle: React.ReactNode; amount: React.ReactNode; extra?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    // Celular: quién e importe arriba, aviso y acciones abajo. Compu: un renglón.
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:flex-nowrap sm:gap-4">
      <div className="order-1 min-w-0 flex-1">
        <p className="truncate font-medium">{title}</p>
        <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
      </div>
      <span className="order-2 whitespace-nowrap text-right text-[15px] font-semibold tabular-nums sm:order-3 sm:w-36">{amount}</span>
      {extra || actions ? (
        <div className="order-3 flex w-full min-w-0 items-center justify-between gap-2 sm:contents">
          <span className="min-w-0 sm:order-2 sm:shrink-0">{extra}</span>
          {actions ? <div className="flex shrink-0 items-center gap-1 sm:order-4">{actions}</div> : null}
        </div>
      ) : null}
    </li>
  );
}

function SettlementRow({ s, canAct, onSettle }: { s: SettlementDebt; canAct: boolean; onSettle: () => void }) {
  return (
    <Row
      title={s.owner_name}
      subtitle={`Liquidación de ${s.period} · ${s.status === "enviada" ? "enviada" : "revisada"}`}
      amount={money(s.amount, s.currency)}
      extra={s.note ? <SettlementNoteChip note={s.note} className="sm:max-w-72" /> : null}
      actions={
        <>
          {canAct ? (
            <Button size="sm" variant="outline" onClick={onSettle}>
              {s.direction === "cobrar" ? "Cobrar" : "Pagar"}
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" asChild>
            <Link href={`/dashboard/liquidaciones/${s.id}`}>Ver</Link>
          </Button>
        </>
      }
    />
  );
}

function GuestRow({ g }: { g: GuestDebt }) {
  return (
    <Row
      title={g.guest_name}
      subtitle={`${g.unit_code ? `${g.unit_code} · ` : ""}salió el ${shortDate(g.check_out_date)} · pagó ${money(g.paid, g.currency)} de ${money(g.total, g.currency)}`}
      amount={money(g.remaining, g.currency)}
      actions={
        <Button size="sm" variant="ghost" asChild>
          <Link href={`/dashboard/reservas/${g.booking_id}`}>Ver reserva</Link>
        </Button>
      }
    />
  );
}

function ManualRow({ d, canAct, onSettle, onCancel }: { d: ManualDebt; canAct: boolean; onSettle: () => void; onCancel: () => void }) {
  return (
    <Row
      title={d.party_name}
      subtitle={[PARTY_LABEL[d.party_kind], d.description, d.paid ? `ya ${d.direction === "cobrar" ? "cobraste" : "pagaste"} ${money(d.paid, d.currency)} de ${money(d.amount, d.currency)}` : null].filter(Boolean).join(" · ")}
      amount={money(d.remaining, d.currency)}
      extra={
        d.status === "vencida" ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/12 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:text-rose-300">
            <CalendarClock size={12} /> Venció hace {d.overdueDays} {d.overdueDays === 1 ? "día" : "días"}
          </span>
        ) : d.due_on ? (
          <span className="text-[11.5px] text-muted-foreground">vence {shortDate(d.due_on)}</span>
        ) : null
      }
      actions={
        canAct ? (
          <>
            <Button size="sm" variant="outline" onClick={onSettle}>
              {d.direction === "cobrar" ? "Cobrar" : "Pagar"}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon" variant="ghost" className="size-8" aria-label={`Más acciones de ${d.party_name}`}>
                  <MoreHorizontal size={16} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem variant="destructive" onSelect={onCancel}>
                  Anular (no se debía)
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : null
      }
    />
  );
}

// ─── Ponerse al día con las liquidaciones viejas ─────────────────────────────

function CatchUpBanner({ items, startedAt, onStart }: { items: SettlementDebt[]; startedAt: string | null; onStart: () => void }) {
  const totals = totalsByCurrency(items.map((s) => ({ amount: s.amount, currency: s.currency })));
  const months = [...new Set(items.map((s) => s.period))];
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5 dark:border-amber-900/60 dark:bg-amber-950/25">
      <div className="min-w-0">
        <p className="font-medium">
          {items.length} liquidaciones de antes del arranque figuran sin pagar · {totals.map((t) => money(t.amount, t.currency)).join(" · ")}
        </p>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {months.slice(0, 4).join(", ")}
          {months.length > 4 ? ` y ${months.length - 4} meses más` : ""}. Si ya se pagaron, marcalas: quedan pagadas y en la historia de Caja con su fecha, sin cambiar los saldos de hoy. No se cuentan en «Debés».
        </p>
        {!startedAt ? <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">Primero poné los saldos iniciales en Arqueo.</p> : null}
      </div>
      <Button onClick={onStart} disabled={!startedAt} variant="outline" className="shrink-0 border-amber-300 bg-background dark:border-amber-800">
        Ya se pagaron…
      </Button>
    </div>
  );
}

function CatchUpDialog({ items, accounts, onClose }: { items: SettlementDebt[]; accounts: DebtsOverview["accounts"]; onClose: () => void }) {
  const router = useRouter();
  const currencies = [...new Set(items.map((s) => s.currency))];
  const startedAccounts = accounts.filter((a) => a.opening_balance_at);
  const [accountBy, setAccountBy] = React.useState<Record<string, string>>(() => Object.fromEntries(currencies.map((c) => [c, startedAccounts.find((a) => a.currency === c)?.id ?? ""])));
  const [running, setRunning] = React.useState(false);
  const [progress, setProgress] = React.useState({ done: 0, failed: 0 });
  const [errors, setErrors] = React.useState<string[]>([]);
  const [finished, setFinished] = React.useState(false);
  const ready = currencies.every((c) => accountBy[c]);

  const run = async () => {
    setRunning(true);
    let done = 0;
    let failed = 0;
    const errs: string[] = [];
    for (const c of currencies) {
      const ids = items.filter((s) => s.currency === c).map((s) => s.id);
      for (let i = 0; i < ids.length; i += 25) {
        const r = await markSettlementsSettledBeforeStart({ settlementIds: ids.slice(i, i + 25), accountId: accountBy[c] });
        if (!r.ok) {
          failed += Math.min(25, ids.length - i);
          errs.push(r.error);
        } else {
          done += r.done;
          failed += r.failed.length;
          for (const f of r.failed) errs.push(f.error);
        }
        setProgress({ done, failed });
      }
    }
    setErrors([...new Set(errs)].slice(0, 3));
    setRunning(false);
    setFinished(true);
    router.refresh();
  };

  const total = items.length;
  // «No corresponde pagar» anotada en una vieja: que se lea antes de marcarlas todas.
  const withNote = items.filter((s) => s.note);
  return (
    <Dialog open onOpenChange={(o) => !o && !running && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Marcar como pagadas</DialogTitle>
          <DialogDescription>
            {total} liquidaciones de antes del arranque. Se registra el pago con fecha anterior al punto de partida: quedan pagadas y en la historia, y los saldos de hoy no cambian.
          </DialogDescription>
        </DialogHeader>
        {!finished ? (
          <div className="space-y-4">
            {withNote.length ? (
              <div className="space-y-2 rounded-lg border px-3 py-2.5">
                <p className="text-sm font-medium">{withNote.length === 1 ? "Una tiene nota y también quedaría pagada:" : `${withNote.length} tienen nota y también quedarían pagadas:`}</p>
                <ul className="max-h-40 space-y-2 overflow-y-auto">
                  {withNote.map((s) => (
                    <li key={s.id} className="space-y-1">
                      <p className="truncate text-xs text-muted-foreground">
                        {s.owner_name} · {s.period}
                      </p>
                      {s.note ? <SettlementNoteChip note={s.note} /> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {currencies.map((c) => {
              const options = startedAccounts.filter((a) => a.currency === c);
              return (
                <div key={c} className="space-y-1.5">
                  <label className="text-sm font-medium" htmlFor={`catch-${c}`}>
                    ¿De qué cuenta salían los pagos en {c}?
                  </label>
                  {options.length ? (
                    <select id={`catch-${c}`} value={accountBy[c]} onChange={(e) => setAccountBy((cur) => ({ ...cur, [c]: e.target.value }))} disabled={running} className="h-10 w-full rounded-lg border bg-background px-2 text-sm">
                      {options.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="text-xs text-amber-800 dark:text-amber-300">Ninguna cuenta en {c} tiene saldo inicial todavía.</p>
                  )}
                  <p className="text-xs text-muted-foreground">Si salían de varias, elegí la más usada: el arreglo es sólo para la historia.</p>
                </div>
              );
            })}
            {running ? (
              <div className="space-y-1.5">
                <Progress value={((progress.done + progress.failed) / total) * 100} />
                <p className="text-xs tabular-nums text-muted-foreground">
                  {progress.done + progress.failed} de {total}…
                </p>
              </div>
            ) : null}
            <Button onClick={run} disabled={!ready || running} className="w-full gap-2">
              {running ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
              Marcar {total} como pagadas
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm">
              <strong>{progress.done}</strong> quedaron pagadas.
              {progress.failed ? ` ${progress.failed} no se pudieron marcar.` : ""}
            </p>
            {errors.length ? (
              <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
                {errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            ) : null}
            <Button onClick={onClose} className="w-full">
              Listo
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
