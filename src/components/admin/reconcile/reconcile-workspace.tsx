"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDownLeft, ArrowUpRight, CheckCircle2, EyeOff, FileUp, History, Link2, Loader2, PlusCircle, RefreshCw, Search, Undo2, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyNote, money } from "@/components/admin/ui";
import { cn } from "@/lib/utils";
import { toastActionFailure } from "@/lib/action-failure";
import { syncMercadoPago } from "@/lib/actions/admin-integrations";
import {
  createMovementFromLine,
  ignoreStatementLine,
  importStatement,
  matchStatementLine,
  registerFees,
  runAutoMatch,
  searchLineMovements,
  unmatchStatementLine,
  type CreateFromLineInput,
} from "@/lib/actions/admin-reconcile";
import { CATEGORY_GROUPS, GROUP_META, chargeLabelName, findCategoryByName } from "@/lib/admin/categories";
import { LINE_KIND_LABEL, agoLabel, mpReportMessage, plural } from "@/lib/admin/labels";
import type { ReconciliationTotals } from "@/lib/admin/matching";
import type { CategoryGroup, LineKind, MatchStatus } from "@/lib/admin/types";

export type WsMovement = { id: string; ymd: string; direction: "in" | "out"; amount: number; description: string | null; party: string | null };

export type WsLine = {
  id: string;
  ymd: string;
  time: string | null;
  direction: "in" | "out";
  amount: number;
  gross: number | null;
  fee: number | null;
  kind: LineKind;
  description: string | null;
  counterparty: string | null;
  method: string | null;
  status: MatchStatus;
  matchKind: "auto" | "manual" | "creado" | null;
  note: string | null;
  feePending: number | null;
  /** Antes del saldo inicial de la cuenta: «historia» se puede cargar sin cambiar el saldo; «arranque» no (sumaría dos veces). */
  opening: null | "historia" | "arranque";
  /** Conciliado y de antes del saldo inicial, pero su movimiento de Caja suma igual: está dos veces en el saldo. */
  doubled: null | "fecha" | "saldo_inicial";
  movement: WsMovement | null;
  suggestions: Array<{ movement: WsMovement; exact: boolean; basis: "neto" | "bruto"; dayDiff: number; amountDiff: number }>;
};

type Category = { id: string; name: string; group_key: CategoryGroup };
type Tab = "resolver" | "conciliado" | "ignorado";

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const day = (ymd: string) => `${Number(ymd.slice(8, 10))} ${MONTHS[Number(ymd.slice(5, 7)) - 1]}`;
const NONE = "__none__";

function Amount({ direction, amount, currency, className }: { direction: "in" | "out"; amount: number; currency: string; className?: string }) {
  return (
    <span className={cn("font-semibold tabular-nums", direction === "in" ? "text-emerald-700 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400", className)}>
      {direction === "in" ? "+" : "−"} {money(amount, currency)}
    </span>
  );
}

function MovementLine({ m, currency }: { m: WsMovement; currency: string }) {
  return (
    <span className="flex min-w-0 items-center justify-between gap-3">
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-medium">{m.description ?? m.party ?? "Movimiento de Caja"}</span>
        <span className="block truncate text-[11.5px] text-muted-foreground">
          {day(m.ymd)}
          {m.party && m.description ? ` · ${m.party}` : ""}
        </span>
      </span>
      <span className="shrink-0 text-[13px] tabular-nums">{money(m.amount, currency)}</span>
    </span>
  );
}

/** Elegir a mano con qué movimiento de Caja se cruza un renglón. */
function PickDialog({ line, currency, onClose, onPick }: { line: WsLine; currency: string; onClose: () => void; onPick: (movementId: string) => void }) {
  const [q, setQ] = React.useState("");
  const [data, setData] = React.useState<{ candidates: Array<{ movement: WsMovement; exact: boolean }>; others: WsMovement[] } | null>(null);
  const lineId = line.id;
  React.useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const r = await searchLineMovements(lineId, q);
        if (cancelled || !r.ok) return;
        const map = (m: { id: string; occurred_at: string; direction: "in" | "out"; amount: number; description: string | null; party: string | null }): WsMovement => ({ id: m.id, ymd: m.occurred_at.slice(0, 10), direction: m.direction, amount: m.amount, description: m.description, party: m.party });
        setData({ candidates: r.candidates.map((c) => ({ movement: map(c.movement), exact: c.exact })), others: r.others.map(map) });
      } catch {
        /* se reintenta al tipear */
      }
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [lineId, q]);

  const row = (m: WsMovement, hint?: string) => (
    <li key={m.id}>
      <button type="button" onClick={() => onPick(m.id)} className="w-full rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted">
        <MovementLine m={m} currency={currency} />
        {hint ? <span className="mt-0.5 block text-[11px] font-medium text-indigo-700 dark:text-indigo-300">{hint}</span> : null}
      </button>
    </li>
  );
  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>¿Con cuál movimiento de Caja se corresponde?</DialogTitle>
          <DialogDescription>
            {line.direction === "in" ? "Entraron" : "Salieron"} {money(line.amount, currency)} el {day(line.ymd)}
            {line.counterparty ? ` · ${line.counterparty}` : ""}. Sólo se muestran los movimientos de esta cuenta que todavía no están conciliados.
          </DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por descripción, persona o importe" className="pl-9" />
        </div>
        <div className="max-h-[46vh] overflow-y-auto">
          {!data ? (
            <div className="flex h-24 items-center justify-center text-muted-foreground">
              <Loader2 size={18} className="animate-spin" />
            </div>
          ) : data.candidates.length + data.others.length === 0 ? (
            <p className="px-2 py-6 text-center text-[13px] text-muted-foreground">No hay movimientos libres en esta cuenta cerca de esa fecha. Si falta, cargalo con «Falta en el sistema».</p>
          ) : (
            <>
              {data.candidates.length ? (
                <>
                  <p className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Los más parecidos</p>
                  <ul>
                    {data.candidates.map((c) => row(c.movement, c.exact ? "Mismo importe" : "Importe parecido"))}
                  </ul>
                </>
              ) : null}
              {data.others.length ? (
                <>
                  <p className="px-2.5 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Otros sin conciliar</p>
                  <ul>
                    {data.others.map((m) => row(m))}
                  </ul>
                </>
              ) : null}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** «Falta en el sistema»: se crea en Caja el movimiento que explica el renglón. */
function CreateDialog({ line, currency, categories, otherAccounts, onClose, onDone }: { line: WsLine; currency: string; categories: Category[]; otherAccounts: Array<{ id: string; name: string }>; onClose: () => void; onDone: () => void }) {
  const out = line.direction === "out";
  // Se monta por renglón: lo que se sabe del extracto ya viene puesto. Plata que entra casi siempre es un cobro
  // (aunque llegue por transferencia: así pagan los huéspedes); un retiro va a otra cuenta nuestra; el resto de lo
  // que sale es un gasto. Proponer «transferencia entre cuentas» para todo lo que dice «transferencia» cargaba mal.
  const [kind, setKind] = React.useState<"gasto" | "ingreso" | "transferencia">(() => (line.direction === "in" ? "ingreso" : line.kind === "retiro" ? "transferencia" : "gasto"));
  // Lo que cobra la billetera sola (comisión, Ingresos Brutos, IVA, impuesto al cheque) ya viene con su etiqueta.
  const [categoryId, setCategoryId] = React.useState(() => findCategoryByName(chargeLabelName(line.kind, line.description), categories)?.id ?? "");
  const [supplier, setSupplier] = React.useState(() => (line.direction === "out" ? (line.counterparty ?? "") : ""));
  const [description, setDescription] = React.useState(() => [line.description, line.direction === "in" ? line.counterparty : null].filter(Boolean).join(" · "));
  const [other, setOther] = React.useState("");
  const [pending, startTransition] = React.useTransition();

  const submit = () => {
    const input: CreateFromLineInput =
      kind === "gasto"
        ? { kind, category_id: categoryId || null, supplier_name: supplier.trim() || null, description: description.trim() || null }
        : kind === "ingreso"
          ? { kind, description: description.trim() || null }
          : { kind, other_account_id: other, description: description.trim() || null };
    if (kind === "transferencia" && !other) return void toast.error("Elegí la otra cuenta.");
    startTransition(async () => {
      try {
        const r = await createMovementFromLine(line.id, input);
        if (!r.ok) return void toast.error(r.error);
        toast.success(kind === "transferencia" ? "Transferencia cargada en las dos cuentas." : kind === "gasto" ? "Gasto cargado en Caja y conciliado." : "Ingreso cargado en Caja y conciliado.");
        onDone();
      } catch (e) {
        toastActionFailure(e, "No se pudo cargar");
      }
    });
  };

  const options = (out ? ["gasto", "transferencia"] : ["ingreso", "transferencia"]) as Array<typeof kind>;
  const labels = { gasto: "Es un gasto", ingreso: "Es un ingreso", transferencia: out ? "Pasó a otra cuenta nuestra" : "Vino de otra cuenta nuestra" };
  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Falta en el sistema</DialogTitle>
          <DialogDescription>{`${out ? "Salieron" : "Entraron"} ${money(line.amount, currency)} el ${day(line.ymd)}. Lo cargo en Caja con esa fecha y ese importe, y queda conciliado.`}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 text-[12.5px] font-medium">
          {options.map((k) => (
            <button key={k} type="button" onClick={() => setKind(k)} className={cn("rounded-md px-2 py-1.5 transition-colors", kind === k ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}>
              {labels[k]}
            </button>
          ))}
        </div>
        <div className="grid gap-3">
          {kind === "gasto" ? (
            <>
              <div className="space-y-1.5">
                <Label>Etiqueta</Label>
                <Select value={categoryId || NONE} onValueChange={(v) => setCategoryId(v === NONE ? "" : v)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-h-[300px]">
                    <SelectItem value={NONE}>Sin etiqueta</SelectItem>
                    {CATEGORY_GROUPS.map((g) => {
                      const items = categories.filter((c) => c.group_key === g);
                      if (!items.length) return null;
                      return (
                        <SelectGroup key={g}>
                          <SelectLabel className="text-[11px] uppercase tracking-wider">{GROUP_META[g].label}</SelectLabel>
                          {items.map((c) => (
                            <SelectItem key={c.id} value={c.id}>
                              {c.name}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      );
                    })}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rc-supplier">Proveedor (opcional)</Label>
                <Input id="rc-supplier" value={supplier} onChange={(e) => setSupplier(e.target.value)} maxLength={160} />
              </div>
            </>
          ) : null}
          {kind === "transferencia" ? (
            <div className="space-y-1.5">
              <Label>{out ? "¿A qué cuenta fue?" : "¿De qué cuenta vino?"}</Label>
              <Select value={other} onValueChange={setOther}>
                <SelectTrigger>
                  <SelectValue placeholder="Elegí la cuenta" />
                </SelectTrigger>
                <SelectContent className="max-h-[300px]">
                  {otherAccounts.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {otherAccounts.length === 0 ? <p className="text-[12px] text-muted-foreground">No hay otra cuenta en {currency}.</p> : null}
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="rc-desc">Detalle</Label>
            <Input id="rc-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} />
          </div>
          {kind === "ingreso" ? (
            <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-[12.5px] leading-relaxed text-amber-900 dark:text-amber-200">
              ¿Es el cobro de una reserva? Entonces no lo cargues acá: registralo desde la reserva (así baja su saldo) y después tocá «Conciliar solo».
            </p>
          ) : null}
          {line.opening === "historia" ? (
            <p className="rounded-xl bg-muted px-3 py-2 text-[12.5px] leading-relaxed text-muted-foreground">
              Es de antes del saldo inicial de la cuenta: queda cargado con su fecha, en la historia, y no cambia el saldo de hoy (esa plata ya estaba en el saldo inicial).
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="button" onClick={submit} disabled={pending} className="bg-indigo-600 text-white hover:bg-indigo-700">
            {pending ? "Cargando…" : "Cargar y conciliar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * La mesa de conciliación de una cuenta: cada renglón del extracto contra su
 * movimiento de Caja. Lo que coincide se cruza solo; lo que no, se resuelve
 * con un toque: «es este», «falta en el sistema» o «no va».
 */
export function ReconcileWorkspace({
  accountId,
  accountName,
  currency,
  lines,
  orphans,
  totals,
  feesPending,
  doubled,
  connection,
  openingLabel,
  categories,
  otherAccounts,
  canWrite,
}: {
  accountId: string;
  accountName: string;
  currency: string;
  lines: WsLine[];
  orphans: WsMovement[];
  totals: ReconciliationTotals;
  feesPending: { count: number; total: number };
  doubled: { count: number; total: number };
  connection: { id: string; status: string; last_sync_at: string | null } | null;
  /** «3/12 14:57»: cuándo arrancó el saldo de la cuenta. */
  openingLabel: string | null;
  categories: Category[];
  otherAccounts: Array<{ id: string; name: string }>;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [tab, setTab] = React.useState<Tab>("resolver");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [picking, setPicking] = React.useState<WsLine | null>(null);
  const [creating, setCreating] = React.useState<WsLine | null>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toastActionFailure(e, "No se pudo completar");
    } finally {
      setBusy(null);
    }
  };
  const refresh = () => router.refresh();

  const importFile = (file: File) =>
    run("import", async () => {
      const fd = new FormData();
      fd.set("account_id", accountId);
      fd.set("file", file);
      const r = await importStatement(fd);
      if (!r.ok) return void toast.error(r.error);
      toast.success(`${plural(r.inserted, "movimiento nuevo", "movimientos nuevos")} del extracto${r.matched ? ` · ${r.matched} conciliados solos` : ""}.`, {
        description: r.inserted === 0 ? "Ese archivo ya estaba importado: no se duplicó nada." : r.from && r.to ? `Del ${day(r.from)} al ${day(r.to)}.` : undefined,
      });
      refresh();
    });
  const auto = () =>
    run("auto", async () => {
      const r = await runAutoMatch(accountId);
      if (!r.ok) return void toast.error(r.error);
      toast.success(r.matched ? `${plural(r.matched, "movimiento conciliado", "movimientos conciliados")}.` : "No encontré más coincidencias exactas.");
      refresh();
    });
  const syncMp = () =>
    run("sync", async () => {
      const r = await syncMercadoPago(connection!.id);
      if (!r.ok) return void toast.error(r.error);
      toast.success(r.summary.inserted ? `${plural(r.summary.inserted, "movimiento nuevo", "movimientos nuevos")} de Mercado Pago.` : "Mercado Pago no tiene movimientos nuevos.", {
        description: mpReportMessage(r.summary),
      });
      refresh();
    });
  const match = (lineId: string, movementId: string) =>
    run(lineId, async () => {
      const r = await matchStatementLine(lineId, movementId);
      if (!r.ok) return void toast.error(r.error);
      setPicking(null);
      refresh();
    });
  const unmatch = (line: WsLine) =>
    run(line.id, async () => {
      const r = await unmatchStatementLine(line.id);
      if (!r.ok) return void toast.error(r.error);
      if (r.keptMovement) toast.message("Deshecho. El movimiento que se había creado sigue en Caja: borralo desde ahí si no corresponde.");
      refresh();
    });
  const ignore = (line: WsLine, ignored: boolean, note?: string) =>
    run(line.id, async () => {
      const r = await ignoreStatementLine(line.id, ignored, note ?? null);
      if (!r.ok) return void toast.error(r.error);
      refresh();
    });
  const fees = () =>
    run("fees", async () => {
      const ids = lines.filter((l) => l.feePending).map((l) => l.id);
      const r = await registerFees(accountId, ids);
      if (!r.ok) return void toast.error(r.error);
      toast.success(`${plural(r.created, "comisión cargada", "comisiones cargadas")}: ${money(r.total, currency)}.`);
      refresh();
    });

  const pending = lines.filter((l) => l.status === "pendiente");
  const matched = lines.filter((l) => l.status === "conciliado");
  const ignored = lines.filter((l) => l.status === "ignorado");
  const tabs: Array<{ key: Tab; label: string; n: number }> = [
    { key: "resolver", label: "Para resolver", n: pending.length + orphans.length },
    { key: "conciliado", label: "Conciliado", n: matched.length },
    { key: "ignorado", label: "No va", n: ignored.length },
  ];

  const lineHead = (l: WsLine) => (
    <div className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-2.5">
        <span className={cn("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full", l.direction === "in" ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400" : "bg-rose-500/10 text-rose-600 dark:text-rose-400")}>
          {l.direction === "in" ? <ArrowDownLeft size={15} /> : <ArrowUpRight size={15} />}
        </span>
        <div className="min-w-0">
          <p className="truncate text-[13.5px] font-semibold">{l.counterparty ?? l.description ?? LINE_KIND_LABEL[l.kind]}</p>
          <p className="truncate text-[11.5px] text-muted-foreground">
            {day(l.ymd)}
            {l.time ? ` ${l.time}` : ""} · {l.counterparty && l.description ? l.description : LINE_KIND_LABEL[l.kind]}
            {l.method ? ` · ${l.method}` : ""}
          </p>
        </div>
      </div>
      <div className="shrink-0 text-right">
        <Amount direction={l.direction} amount={l.amount} currency={currency} className="text-[14px]" />
        {l.gross && Math.abs(l.gross - l.amount) > 0.004 ? <p className="text-[11px] text-muted-foreground tabular-nums">de {money(l.gross, currency)}</p> : null}
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      <input ref={fileRef} type="file" accept=".csv,.txt,.xlsx,.zip,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void importFile(f); }} />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1 overflow-x-auto rounded-full border bg-card p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {tabs.map((t) => (
            <button key={t.key} type="button" onClick={() => setTab(t.key)} className={cn("flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors", tab === t.key ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}>
              {t.label} <span className={cn("tabular-nums", tab === t.key ? "opacity-70" : t.key === "resolver" && t.n > 0 ? "text-amber-700 dark:text-amber-300" : "opacity-70")}>{t.n}</span>
            </button>
          ))}
        </div>
        {canWrite ? (
          <div className="flex flex-wrap items-center gap-2">
            {connection && connection.status !== "reconectar" ? (
              <Button type="button" variant="outline" size="sm" className="h-9 gap-1.5" onClick={syncMp} disabled={busy !== null} title={`Última vez: ${agoLabel(connection.last_sync_at)}`}>
                <RefreshCw size={14} className={busy === "sync" ? "animate-spin" : undefined} /> Traer de Mercado Pago
              </Button>
            ) : null}
            <Button type="button" variant="outline" size="sm" className="h-9 gap-1.5" onClick={() => fileRef.current?.click()} disabled={busy !== null}>
              {busy === "import" ? <Loader2 size={14} className="animate-spin" /> : <FileUp size={14} />} Importar extracto
            </Button>
            {pending.length > 0 ? (
              <Button type="button" size="sm" className="h-9 gap-1.5 bg-indigo-600 text-white hover:bg-indigo-700" onClick={auto} disabled={busy !== null}>
                {busy === "auto" ? <Loader2 size={14} className="animate-spin" /> : <Wand2 size={14} />} Conciliar solo
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {feesPending.count > 0 && canWrite ? (
        <div className="flex flex-col gap-3 rounded-2xl border border-amber-400/60 bg-amber-500/10 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="min-w-0 flex-1 text-[13px] leading-relaxed text-amber-950 dark:text-amber-100">
            <strong>{plural(feesPending.count, "cobro quedó conciliado", "cobros quedaron conciliados")} por lo que pagó el huésped</strong>, pero a la cuenta entró menos: la billetera se quedó {money(feesPending.total, currency)} de comisiones e impuestos. Hasta que no se carguen como gasto, el saldo del sistema va a estar por arriba del real.
          </p>
          <Button type="button" size="sm" onClick={fees} disabled={busy !== null} className="shrink-0 self-start bg-amber-600 text-white hover:bg-amber-700 sm:self-auto">
            {busy === "fees" ? "Cargando…" : "Cargar las comisiones"}
          </Button>
        </div>
      ) : null}

      {doubled.count > 0 ? (
        <div className="rounded-2xl border border-rose-400/50 bg-rose-500/[0.07] px-4 py-3">
          <p className="text-[13px] leading-relaxed text-rose-950 dark:text-rose-100">
            <strong>
              {doubled.count === 1 ? "Un movimiento suma" : `${doubled.count} movimientos suman`} dos veces al saldo: {money(doubled.total, currency)} de más.
            </strong>{" "}
            La plata entró antes del saldo inicial{openingLabel ? ` (${openingLabel})` : ""}, que ya la incluye, y en Caja quedó con una fecha que vuelve a sumarla.
          </p>
          <ul className="mt-2 space-y-1.5">
            {lines
              .filter((l) => l.doubled && l.movement)
              .map((l) => (
                <li key={l.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-[12.5px] text-rose-950/90 dark:text-rose-100/90">
                  <span className="min-w-0">
                    {l.movement!.description ?? l.movement!.party ?? l.counterparty ?? "Movimiento"} · entró el {day(l.ymd)}
                    {l.time ? ` ${l.time}` : ""}, en Caja figura el {day(l.movement!.ymd)}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {money(l.movement!.amount, currency)} ·{" "}
                    {l.doubled === "fecha" ? `corregí su fecha en Caja al ${day(l.ymd)}` : "bajá el saldo inicial por ese importe (en Arqueo)"}
                  </span>
                </li>
              ))}
          </ul>
          <Link href={`/dashboard/caja/${accountId}`} className="mt-2 inline-block text-[12.5px] font-medium text-rose-800 underline-offset-2 hover:underline dark:text-rose-200">
            Abrir la cuenta en Caja
          </Link>
        </div>
      ) : null}

      {tab === "resolver" ? (
        pending.length + orphans.length === 0 ? (
          totals.lines === 0 ? (
            <EmptyNote icon={FileUp} title={`Todavía no hay un extracto de ${accountName} en este mes`} action={canWrite ? <Button type="button" variant="outline" onClick={() => fileRef.current?.click()} className="gap-1.5"><FileUp size={15} /> Importar extracto</Button> : undefined}>
              Bajá los movimientos de la cuenta desde el banco o la billetera (CSV o Excel) y subilos acá. Si es de Mercado Pago, conectala en Cuentas y se traen solos.
            </EmptyNote>
          ) : (
            <EmptyNote icon={CheckCircle2} title="Todo coincide">
              Cada movimiento del extracto de este mes tiene su par en Caja.
            </EmptyNote>
          )
        ) : (
          <div className="space-y-4">
            {pending.length > 0 ? (
              <section className="space-y-2">
                <h2 className="px-1 text-[12px] font-semibold uppercase tracking-wider text-muted-foreground">Está en la cuenta y no en el sistema · {pending.length}</h2>
                <ul className="space-y-2">
                  {pending.map((l) => {
                    const best = l.suggestions[0];
                    return (
                      <li key={l.id} className="rounded-2xl border bg-card p-3.5">
                        {lineHead(l)}
                        {l.opening ? (
                          <p className="mt-2.5 flex items-start gap-1.5 rounded-xl bg-muted/60 px-2.5 py-2 text-[12px] leading-relaxed text-muted-foreground">
                            <History size={13} className="mt-0.5 shrink-0" />
                            <span>
                              Es de antes del saldo inicial de la cuenta{openingLabel ? ` (${openingLabel})` : ""}: esta plata ya está contada en ese saldo.
                              {l.opening === "arranque" ? " Cargarla ahora la sumaría dos veces." : ""}
                            </span>
                          </p>
                        ) : null}
                        {best ? (
                          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-indigo-500/[0.06] p-2.5">
                            <div className="min-w-0 flex-1">
                              <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                                {best.exact ? (best.basis === "bruto" ? "Mismo importe que pagó el huésped" : "Mismo importe") : `Importe parecido (difiere ${money(best.amountDiff, currency)})`}
                                {best.dayDiff >= 1 ? ` · ${Math.round(best.dayDiff)} ${Math.round(best.dayDiff) === 1 ? "día" : "días"} de diferencia` : ""}
                              </p>
                              <MovementLine m={best.movement} currency={currency} />
                            </div>
                            {canWrite ? (
                              <Button type="button" size="sm" onClick={() => void match(l.id, best.movement.id)} disabled={busy !== null} className="h-8 shrink-0 gap-1 bg-indigo-600 text-white hover:bg-indigo-700">
                                {busy === l.id ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} />} Es este
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
                        {canWrite ? (
                          <div className="mt-2.5 flex flex-wrap gap-1.5">
                            <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5" onClick={() => setPicking(l)} disabled={busy !== null}>
                              <Search size={13} /> {best ? "Es otro" : "Buscar en Caja"}
                            </Button>
                            {l.opening ? (
                              <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5" onClick={() => void ignore(l, true, "Ya estaba en el saldo inicial de la cuenta.")} disabled={busy !== null}>
                                {busy === l.id ? <Loader2 size={13} className="animate-spin" /> : <History size={13} />} Ya está en el saldo inicial
                              </Button>
                            ) : null}
                            {l.opening !== "arranque" ? (
                              <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5" onClick={() => setCreating(l)} disabled={busy !== null}>
                                <PlusCircle size={13} /> Falta en el sistema
                              </Button>
                            ) : null}
                            {!l.opening ? (
                              <Button type="button" variant="ghost" size="sm" className="h-8 gap-1.5 text-muted-foreground" onClick={() => void ignore(l, true)} disabled={busy !== null} title="No es un movimiento del negocio (un gasto personal en una cuenta personal, por ejemplo)">
                                <EyeOff size={13} /> No va
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}
            {orphans.length > 0 ? (
              <section className="space-y-2">
                <h2 className="px-1 text-[12px] font-semibold uppercase tracking-wider text-muted-foreground">Está en el sistema y no en la cuenta · {orphans.length}</h2>
                <p className="px-1 text-[12.5px] leading-relaxed text-muted-foreground">
                  Cargados en Caja en esta cuenta, pero el extracto no los muestra. Puede ser otra cuenta, otra fecha, o un movimiento que se cargó dos veces.
                </p>
                <ul className="divide-y overflow-hidden rounded-2xl border bg-card">
                  {orphans.map((m) => (
                    <li key={m.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] font-medium">{m.description ?? m.party ?? "Movimiento"}</span>
                        <span className="block text-[11.5px] text-muted-foreground">
                          {day(m.ymd)}
                          {m.party && m.description ? ` · ${m.party}` : ""}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-3">
                        <Amount direction={m.direction} amount={m.amount} currency={currency} className="text-[13px]" />
                        <Link href={`/dashboard/caja/${accountId}`} className="text-[12px] font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                          Ver en Caja
                        </Link>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        )
      ) : (tab === "conciliado" ? matched : ignored).length === 0 ? (
        <EmptyNote title={tab === "conciliado" ? "Todavía no hay nada conciliado este mes" : "Nada marcado como «no va»"} />
      ) : (
        <ul className="divide-y overflow-hidden rounded-2xl border bg-card">
          {(tab === "conciliado" ? matched : ignored).map((l) => (
            <li key={l.id} className="px-3.5 py-3">
              {lineHead(l)}
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 pl-[42px] text-[12px] text-muted-foreground">
                {l.movement ? (
                  <span className="min-w-0 truncate">
                    <CheckCircle2 size={12} className="mr-1 inline text-emerald-600" />
                    {l.matchKind === "auto" ? "Conciliado solo" : l.matchKind === "creado" ? "Cargado desde acá" : "Conciliado a mano"} con «{l.movement.description ?? l.movement.party ?? "movimiento"}» ({money(l.movement.amount, currency)}, {day(l.movement.ymd)})
                    {l.feePending ? <span className="ml-1 font-medium text-amber-700 dark:text-amber-300">· falta la comisión de {money(l.feePending, currency)}</span> : null}
                  </span>
                ) : (
                  <span>{l.note ?? "No es un movimiento del negocio."}</span>
                )}
                {canWrite ? (
                  <button type="button" onClick={() => (l.status === "ignorado" ? void ignore(l, false) : void unmatch(l))} disabled={busy !== null} className="inline-flex shrink-0 items-center gap-1 font-medium hover:text-foreground">
                    <Undo2 size={12} /> Deshacer
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {picking ? <PickDialog key={picking.id} line={picking} currency={currency} onClose={() => setPicking(null)} onPick={(movementId) => void match(picking.id, movementId)} /> : null}
      {creating ? (
        <CreateDialog
          key={creating.id}
          line={creating}
          currency={currency}
          categories={categories}
          otherAccounts={otherAccounts}
          onClose={() => setCreating(null)}
          onDone={() => {
            setCreating(null);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}
