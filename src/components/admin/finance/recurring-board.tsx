"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CalendarClock, Check, CheckCircle2, Clock, Gift, Link2, Loader2, MoreHorizontal, Plus, Repeat, Sparkles, Undo2, Users, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { money } from "@/lib/tex/format";
import { parseAmountInput } from "@/lib/format";
import { toastActionFailure } from "@/lib/action-failure";
import { GROUP_META } from "@/lib/admin/categories";
import { monthLabel, monthName, shortDay } from "@/lib/admin/periods";
import type { AguinaldoInfo, CandidateMovement, MonthTotals, PeriodStatus, RecurringItem, RecurringKind, RecurringSuggestion } from "@/lib/admin/finance/recurring";
import type { CategoryGroup } from "@/lib/admin/types";
import {
  createRecurringFromSuggestion,
  endRecurringItem,
  linkRecurringPayment,
  payRecurringItem,
  saveRecurringItem,
  skipRecurringMonth,
  unlinkRecurringPayment,
} from "@/lib/actions/admin-finance";
import { LabelChip, LabelPicker, type PickerLabelLite } from "@/components/admin/labels/label-picker";

export type RecurringView = {
  item: RecurringItem;
  status: PeriodStatus;
  aguinaldo: AguinaldoInfo | null;
  label: { id: string; name: string; group: CategoryGroup } | null;
  accountName: string | null;
  candidates: CandidateMovement[];
};

type Account = { id: string; name: string; currency: string; isDefault: boolean };

const STATE: Record<PeriodStatus["state"], { label: string; cls: string; icon: React.ComponentType<{ size?: number }> }> = {
  pagado: { label: "Pagado", cls: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300", icon: CheckCircle2 },
  parcial: { label: "Pagado en parte", cls: "bg-amber-500/15 text-amber-900 dark:text-amber-200", icon: Clock },
  pendiente: { label: "Por pagar", cls: "bg-muted text-foreground", icon: Clock },
  vencido: { label: "Vencido", cls: "bg-rose-500/10 text-rose-700 dark:text-rose-300", icon: AlertTriangle },
  omitido: { label: "No corresponde este mes", cls: "bg-muted text-muted-foreground", icon: Undo2 },
  no_aplica: { label: "No corre este mes", cls: "bg-muted text-muted-foreground", icon: Undo2 },
};

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");

export function RecurringBoard(props: {
  kind: RecurringKind;
  month: string;
  today: string;
  currency: string;
  views: RecurringView[];
  totals: MonthTotals;
  suggestions: RecurringSuggestion[];
  labels: PickerLabelLite[];
  accounts: Account[];
  team: Array<{ userId: string; name: string }>;
}) {
  const { kind, month, today, currency, views, totals, suggestions, labels, accounts } = props;
  const router = useRouter();
  const [pay, setPay] = React.useState<{ view: RecurringView; kind: "pago" | "adelanto" | "aguinaldo" } | null>(null);
  const [form, setForm] = React.useState<{ item: RecurringItem | null; seed?: Partial<RecurringItem> } | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const isFixed = kind === "fijo";
  const word = isFixed ? "gasto fijo" : "persona";

  const run = async (key: string, fn: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string) => {
    setBusy(key);
    try {
      const r = await fn();
      if (!r.ok) return void toast.error(r.error);
      toast.success(done);
      router.refresh();
    } catch (e) {
      toastActionFailure(e, "No se pudo guardar");
    } finally {
      setBusy(null);
    }
  };

  const paidShare = totals.expected > 0 ? Math.min(100, (totals.paid / totals.expected) * 100) : totals.count > 0 && totals.settled === totals.count ? 100 : 0;
  const aguinaldos = views.filter((v) => v.aguinaldo);
  const aguinaldoLeft = aguinaldos.reduce((s, v) => s + Math.max(0, (v.aguinaldo?.suggested ?? 0) - (v.aguinaldo?.paid ?? 0)), 0);

  return (
    <div className="space-y-4">
      {/* Resumen del mes */}
      {views.length ? (
        <section className="rounded-2xl border bg-card p-4 sm:p-5">
          <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
            <div>
              <p className="text-[12px] font-medium uppercase tracking-wider text-muted-foreground">{isFixed ? "Fijos" : "Sueldos"} de {monthName(month)}</p>
              <p className="mt-1 text-3xl font-semibold tracking-tight">{money(totals.expected, currency)}</p>
              <p className="mt-1 text-[12.5px] text-muted-foreground">
                {totals.count} {isFixed ? (totals.count === 1 ? "gasto fijo" : "gastos fijos") : totals.count === 1 ? "persona" : "personas"}
                {totals.unknown ? ` · ${totals.unknown} por horas, sin las horas del mes` : ""}
              </p>
            </div>
            <div className="flex gap-6 text-[13px]">
              <div>
                <p className="text-muted-foreground">Pagado</p>
                <p className="text-lg font-semibold tabular-nums">{money(totals.paid, currency)}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Falta</p>
                <p className={cn("text-lg font-semibold tabular-nums", totals.remaining > 0 && totals.overdue > 0 && "text-rose-600 dark:text-rose-400")}>{money(totals.remaining, currency)}</p>
              </div>
            </div>
          </div>
          <div className="mt-4 h-2 overflow-hidden rounded-full bg-emerald-500/15" role="img" aria-label={`Pagado ${Math.round(paidShare)} %`}>
            <div className="h-full rounded-full bg-emerald-600 transition-[width] duration-500 dark:bg-emerald-400" style={{ width: `${paidShare}%` }} />
          </div>
          {totals.overdue ? (
            <p className="mt-2 flex items-center gap-1.5 text-[12.5px] font-medium text-rose-700 dark:text-rose-300">
              <AlertTriangle size={13} /> {totals.overdue === 1 ? "Hay uno vencido" : `Hay ${totals.overdue} vencidos`}
            </p>
          ) : null}
        </section>
      ) : null}

      {/* Aguinaldo (junio y diciembre) */}
      {!isFixed && aguinaldos.length ? (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/[0.07] px-4 py-3">
          <p className="flex items-start gap-2.5 text-[13px] leading-snug">
            <Gift size={18} className="mt-0.5 shrink-0 text-amber-600" />
            <span>
              <strong className="font-semibold">Aguinaldo de {Number(month.slice(5, 7)) === 6 ? "junio" : "diciembre"}:</strong> se paga hasta el {shortDay(aguinaldos[0].aguinaldo!.dueDate, today)}.{" "}
              {aguinaldoLeft > 0 ? (
                <>
                  Falta <strong className="font-semibold">{money(aguinaldoLeft, currency)}</strong> (la mitad del mejor sueldo del semestre de cada uno).
                </>
              ) : (
                "Ya está todo pagado."
              )}
            </span>
          </p>
        </section>
      ) : null}

      {/* Lo que se repite y todavía no es un fijo */}
      {suggestions.length ? (
        <section className="rounded-2xl border border-indigo-500/25 bg-indigo-500/[0.04] p-4">
          <p className="flex items-center gap-2 text-[13px] font-semibold">
            <Sparkles size={15} className="text-indigo-500" /> Tex vio esto todos los meses en Caja. ¿Lo agrego como {isFixed ? "gasto fijo" : "sueldo"}?
          </p>
          <ul className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2">
            {suggestions.map((s) => (
              <li key={s.key} className="flex items-center justify-between gap-3 rounded-xl border bg-card px-3 py-2.5">
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-medium">{s.name}</span>
                  <span className="block text-[11.5px] text-muted-foreground">
                    {money(s.amount, s.currency)} · {s.months.map((m) => monthName(m).slice(0, 3)).join(", ")}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 shrink-0 gap-1.5 rounded-full"
                  disabled={busy !== null}
                  onClick={() =>
                    void run(
                      `sug:${s.key}`,
                      async () => {
                        const r = await createRecurringFromSuggestion({
                          kind,
                          name: s.name,
                          category_id: s.label_id,
                          amount: s.amount,
                          currency: s.currency,
                          movements: s.payments,
                        });
                        if (!r.ok) return r;
                        return { ok: true as const };
                      },
                      "Agregado.",
                    )
                  }
                >
                  {busy === `sug:${s.key}` ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />} Agregar
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Las tarjetas */}
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[13px] font-semibold text-muted-foreground">{views.length ? `${isFixed ? "Gastos fijos" : "El equipo"} · ${monthLabel(month)}` : ""}</h2>
        <Button size="sm" className="h-9 gap-1.5 rounded-full" onClick={() => setForm({ item: null })}>
          <Plus size={14} /> {isFixed ? "Nuevo gasto fijo" : "Agregar persona"}
        </Button>
      </div>

      {views.length === 0 ? (
        <section className="flex flex-col items-center gap-3 rounded-2xl border border-dashed px-6 py-12 text-center">
          <div className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">{isFixed ? <Repeat size={20} /> : <Users size={20} />}</div>
          <div>
            <p className="text-[15px] font-semibold">{isFixed ? "Todavía no hay gastos fijos" : "Todavía no cargaste al equipo"}</p>
            <p className="mx-auto mt-1 max-w-md text-[13px] leading-relaxed text-muted-foreground">
              {isFixed
                ? "La oficina, internet, el contador, los sistemas, el monotributo: lo que se paga todos los meses. Con eso Finanzas te dice qué falta pagar y cómo cierra el mes."
                : "Cada persona con lo que cobra (por mes o por hora). Después, cada mes, «Pagar» lo deja en Caja con su etiqueta, y ves de un vistazo a quién le falta cobrar."}
            </p>
          </div>
          <Button className="gap-1.5 rounded-full" onClick={() => setForm({ item: null })}>
            <Plus size={14} /> {isFixed ? "Cargar el primero" : "Agregar a alguien"}
          </Button>
        </section>
      ) : (
        <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {views.map((v) => (
            <RecurringCard
              key={v.item.id}
              view={v}
              month={month}
              today={today}
              busy={busy}
              onPay={(k) => setPay({ view: v, kind: k })}
              onEdit={() => setForm({ item: v.item })}
              onLink={(m) => void run(`link:${v.item.id}`, () => linkRecurringPayment({ recurring_id: v.item.id, period: month, movement_id: m.id, kind: "pago" }), "Listo: quedó como el pago de este mes.")}
              onSkip={(skipped) => void run(`skip:${v.item.id}`, () => skipRecurringMonth(v.item.id, month, skipped), skipped ? "Este mes no se cuenta." : "Este mes vuelve a contar.")}
              onUnlink={(paymentId) => void run(`unlink:${paymentId}`, () => unlinkRecurringPayment(paymentId), "Pago desatado: el gasto sigue en Caja.")}
              onEnd={() =>
                void run(
                  `end:${v.item.id}`,
                  async () => {
                    const r = await endRecurringItem(v.item.id, month);
                    return r.ok ? { ok: true as const } : r;
                  },
                  `${v.item.name}: dado de baja desde ${monthName(month)}.`,
                )
              }
            />
          ))}
        </ul>
      )}

      {pay ? <PayDialog open onClose={() => setPay(null)} view={pay.view} kind={pay.kind} month={month} today={today} accounts={accounts} onDone={() => router.refresh()} /> : null}
      {form ? (
        <RecurringFormDialog open onClose={() => setForm(null)} kind={kind} item={form.item} month={month} currency={currency} labels={labels} accounts={accounts} team={props.team} word={word} onDone={() => router.refresh()} />
      ) : null}
    </div>
  );
}

function RecurringCard({
  view,
  month,
  today,
  busy,
  onPay,
  onEdit,
  onLink,
  onSkip,
  onUnlink,
  onEnd,
}: {
  view: RecurringView;
  month: string;
  today: string;
  busy: string | null;
  onPay: (k: "pago" | "adelanto" | "aguinaldo") => void;
  onEdit: () => void;
  onLink: (m: CandidateMovement) => void;
  onSkip: (skipped: boolean) => void;
  onUnlink: (paymentId: string) => void;
  onEnd: () => void;
}) {
  const { item: r, status: s, aguinaldo: a } = view;
  const st = STATE[s.state];
  const Icon = st.icon;
  const isSalary = r.kind === "sueldo";
  const settled = s.state === "pagado" || s.state === "omitido";
  const progress = s.expected && s.expected > 0 ? Math.min(100, (s.paid / s.expected) * 100) : settled ? 100 : 0;
  const amountText =
    r.pay_mode === "por_hora"
      ? s.hours && r.hourly_rate
        ? `${s.hours.toLocaleString("es-AR")} h × ${money(r.hourly_rate, r.currency)}`
        : `${money(r.hourly_rate ?? 0, r.currency)} la hora`
      : `${s.approx ? "≈ " : ""}${money(s.expected ?? r.amount ?? 0, r.currency)}${r.pay_mode === "variable" ? " (varía)" : ""}`;
  const isBusy = busy !== null && busy.endsWith(r.id);

  return (
    <li className={cn("flex flex-col rounded-2xl border bg-card p-4 transition-shadow", s.overdue && "border-rose-500/40")}>
      <div className="flex items-start gap-3">
        <span
          className={cn("flex size-10 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold", isSalary ? "bg-violet-500/10 text-violet-700 dark:text-violet-300" : "bg-muted text-muted-foreground")}
          aria-hidden
        >
          {isSalary ? initials(r.name) : <CalendarClock size={17} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-[14.5px] font-semibold">{r.name}</p>
              <p className="flex flex-wrap items-center gap-x-2 text-[12px] text-muted-foreground">
                {isSalary && r.role_label ? <span>{r.role_label}</span> : null}
                {view.label ? (
                  <span className="inline-flex items-center gap-1">
                    <span className="size-1.5 rounded-full" style={{ backgroundColor: GROUP_META[view.label.group]?.color }} />
                    {view.label.name}
                  </span>
                ) : null}
                {s.dueDate && !settled ? <span>{s.overdue ? "venció" : "vence"} el {shortDay(s.dueDate, today)}</span> : null}
              </p>
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted" aria-label="Más opciones">
                  {isBusy ? <Loader2 size={15} className="animate-spin" /> : <MoreHorizontal size={16} />}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                {isSalary && s.state !== "omitido" ? <DropdownMenuItem onClick={() => onPay("adelanto")}>Dar un adelanto</DropdownMenuItem> : null}
                {s.state === "omitido" ? (
                  <DropdownMenuItem onClick={() => onSkip(false)}>Volver a contar {monthName(month)}</DropdownMenuItem>
                ) : s.paid === 0 ? (
                  <DropdownMenuItem onClick={() => onSkip(true)}>En {monthName(month)} no corresponde</DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onClick={onEdit}>Editar</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={onEnd} className="text-rose-600 focus:text-rose-600">
                  Dar de baja desde {monthName(month)}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <div className="mt-3 flex flex-wrap items-end justify-between gap-2">
            <p className="text-[19px] font-semibold tracking-tight">{amountText}</p>
            <span className={cn("inline-flex items-center gap-1 rounded-full px-2 text-[11.5px] font-semibold leading-6", st.cls)}>
              <Icon size={12} /> {st.label}
            </span>
          </div>

          {s.state === "parcial" || (s.paid > 0 && !settled) ? (
            <div className="mt-2">
              <div className="h-1.5 overflow-hidden rounded-full bg-emerald-500/15">
                <div className="h-full rounded-full bg-emerald-600 dark:bg-emerald-400" style={{ width: `${progress}%` }} />
              </div>
              <p className="mt-1 text-[11.5px] text-muted-foreground">
                Pagado {money(s.paid, r.currency)}
                {s.remaining ? ` · falta ${money(s.remaining, r.currency)}` : ""}
              </p>
            </div>
          ) : null}

          {s.payments.filter((p) => p.kind !== "omitido").length ? (
            <ul className="mt-2.5 flex flex-wrap gap-1.5">
              {s.payments
                .filter((p) => p.kind !== "omitido")
                .map((p) => (
                  <li key={p.id}>
                    <Popover>
                      <PopoverTrigger asChild>
                        <button type="button" className="inline-flex h-7 items-center gap-1.5 rounded-full border bg-background px-2.5 text-[11.5px] hover:bg-muted">
                          <Check size={11} className="text-emerald-600" />
                          {p.kind === "adelanto" ? "Adelanto" : p.kind === "aguinaldo" ? "Aguinaldo" : "Pago"} {money(p.amount, r.currency)}
                          {p.paid_on ? <span className="text-muted-foreground">· {shortDay(p.paid_on, today)}</span> : null}
                        </button>
                      </PopoverTrigger>
                      <PopoverContent align="start" className="w-64 p-3 text-[12.5px]">
                        <p className="font-semibold">{money(p.amount, r.currency)}</p>
                        <p className="text-muted-foreground">
                          {p.paid_on ? `Pagado el ${shortDay(p.paid_on, today)}` : ""}
                          {p.account_name ? ` desde ${p.account_name}` : ""}
                          {p.hours ? ` · ${p.hours} h` : ""}
                        </p>
                        <Button variant="ghost" size="sm" className="mt-2 h-8 w-full justify-start gap-1.5 text-muted-foreground" onClick={() => onUnlink(p.id)}>
                          <Link2 size={13} /> Desatar (el gasto queda en Caja)
                        </Button>
                      </PopoverContent>
                    </Popover>
                  </li>
                ))}
            </ul>
          ) : null}

          {a ? (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-500/[0.08] px-3 py-2 text-[12.5px]">
              <span className="flex items-center gap-1.5">
                <Gift size={13} className="text-amber-600" />
                Aguinaldo: {a.paid >= a.suggested - 1 ? <strong className="font-semibold">pagado</strong> : <strong className="font-semibold">{money(a.suggested - a.paid, r.currency)}</strong>}
              </span>
              {a.paid < a.suggested - 1 ? (
                <button type="button" onClick={() => onPay("aguinaldo")} className="font-semibold text-amber-800 underline-offset-2 hover:underline dark:text-amber-200">
                  Pagar aguinaldo
                </button>
              ) : null}
            </div>
          ) : null}

          {!settled ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button size="sm" className="h-8 gap-1.5 rounded-full" onClick={() => onPay("pago")} disabled={isBusy}>
                <Wallet size={13} /> {s.paid > 0 ? "Pagar lo que falta" : "Pagar"}
              </Button>
              {view.candidates.length ? (
                <Popover>
                  <PopoverTrigger asChild>
                    <Button size="sm" variant="outline" className="h-8 gap-1.5 rounded-full" disabled={isBusy}>
                      <Link2 size={13} /> Ya está en Caja
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-80 p-1.5">
                    <p className="px-2 pb-1.5 pt-1 text-[11.5px] text-muted-foreground">¿Cuál de estos gastos es el pago de {monthName(month)}?</p>
                    {view.candidates.map((m) => (
                      <button key={m.id} type="button" onClick={() => onLink(m)} className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-2 text-left hover:bg-muted">
                        <span className="min-w-0">
                          <span className="block truncate text-[12.5px] font-medium">{m.description?.trim() || "Sin detalle"}</span>
                          <span className="block text-[11px] text-muted-foreground">
                            {shortDay(m.ymd, today)} · {m.account_name}
                          </span>
                        </span>
                        <span className="shrink-0 text-[12.5px] tabular-nums">{money(m.amount, m.currency)}</span>
                      </button>
                    ))}
                  </PopoverContent>
                </Popover>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </li>
  );
}

function PayDialog({ open, onClose, view, kind, month, today, accounts, onDone }: { open: boolean; onClose: () => void; view: RecurringView; kind: "pago" | "adelanto" | "aguinaldo"; month: string; today: string; accounts: Account[]; onDone: () => void }) {
  const r = view.item;
  const s = view.status;
  const usable = accounts.filter((a) => a.currency === r.currency);
  const byHour = r.pay_mode === "por_hora" && kind === "pago";
  const initialAmount = kind === "aguinaldo" ? (view.aguinaldo ? Math.max(0, view.aguinaldo.suggested - view.aguinaldo.paid) : 0) : kind === "adelanto" ? 0 : (s.remaining ?? s.expected ?? 0);
  const [hours, setHours] = React.useState("");
  const [amount, setAmount] = React.useState(initialAmount > 0 ? String(initialAmount).replace(".", ",") : "");
  const [accountId, setAccountId] = React.useState(r.account_id && usable.some((a) => a.id === r.account_id) ? r.account_id : (usable.find((a) => a.isDefault)?.id ?? usable[0]?.id ?? ""));
  const [paidOn, setPaidOn] = React.useState(today);
  const [note, setNote] = React.useState("");
  const [pending, start] = React.useTransition();
  const h = parseAmountInput(hours);
  const computed = byHour && h && r.hourly_rate ? Math.round((h * r.hourly_rate - s.paid) * 100) / 100 : null;
  const finalAmount = computed !== null && !amount ? computed : parseAmountInput(amount);

  const title = kind === "adelanto" ? `Adelanto a ${r.name}` : kind === "aguinaldo" ? `Aguinaldo de ${r.name}` : `Pagar ${r.name}`;
  const submit = () => {
    if (!finalAmount || finalAmount <= 0) return void toast.error("Escribí el importe.");
    if (!accountId) return void toast.error("Elegí de qué cuenta sale.");
    start(async () => {
      try {
        const res = await payRecurringItem({ recurring_id: r.id, period: month, kind, amount: finalAmount, account_id: accountId, paid_on: paidOn, hours: byHour ? h : null, note: note.trim() || null });
        if (!res.ok) return void toast.error(res.error);
        toast.success(`${title}: ${money(finalAmount, r.currency)}.`, { description: "Quedó en Caja con su etiqueta." });
        onClose();
        onDone();
      } catch (e) {
        toastActionFailure(e, "No se pudo registrar el pago");
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {monthLabel(month, { capitalize: true })}. Queda en Caja como un gasto{view.label ? ` con la etiqueta ${view.label.name}` : ""}, atado a este mes.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {byHour ? (
            <div className="space-y-1.5">
              <Label htmlFor="pay-hours">Horas del mes</Label>
              <Input id="pay-hours" autoFocus inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} placeholder="54,5" className="h-11 text-lg font-semibold tabular-nums" />
              <p className="text-[11.5px] text-muted-foreground">
                × {money(r.hourly_rate ?? 0, r.currency)} la hora{computed !== null ? ` = ${money(computed + s.paid, r.currency)}${s.paid ? ` (menos ${money(s.paid, r.currency)} ya pagados)` : ""}` : ""}
              </p>
            </div>
          ) : null}
          <div className="grid grid-cols-[minmax(0,1fr)_9.5rem] gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="pay-amount">Importe ({r.currency})</Label>
              <Input
                id="pay-amount"
                autoFocus={!byHour}
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder={computed !== null ? String(computed).replace(".", ",") : "0"}
                className="h-11 text-lg font-semibold tabular-nums"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pay-date">Fecha</Label>
              <Input id="pay-date" type="date" value={paidOn} max={today} onChange={(e) => setPaidOn(e.target.value)} className="h-11" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Sale de</Label>
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger>
                <SelectValue placeholder="Elegí la cuenta" />
              </SelectTrigger>
              <SelectContent>
                {usable.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name} · {a.currency}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pay-note">Nota (opcional)</Label>
            <Input id="pay-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder={kind === "adelanto" ? "A cuenta del sueldo" : "Con bono, por transferencia…"} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={submit} disabled={pending} className="gap-1.5">
            {pending ? <Loader2 size={14} className="animate-spin" /> : <Wallet size={14} />} Registrar pago
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RecurringFormDialog({
  open,
  onClose,
  kind,
  item,
  month,
  currency,
  labels,
  accounts,
  team,
  word,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  kind: RecurringKind;
  item: RecurringItem | null;
  month: string;
  currency: string;
  labels: PickerLabelLite[];
  accounts: Account[];
  team: Array<{ userId: string; name: string }>;
  word: string;
  onDone: () => void;
}) {
  const isSalary = kind === "sueldo";
  const defaultLabel = labels.find((l) => l.name === (isSalary ? "Sueldos" : "Varios"))?.id ?? null;
  const [name, setName] = React.useState(item?.name ?? "");
  const [labelId, setLabelId] = React.useState<string | null>(item?.category_id ?? (isSalary ? defaultLabel : null));
  const [mode, setMode] = React.useState<"fijo" | "variable" | "por_hora">(item?.pay_mode ?? "fijo");
  const [amount, setAmount] = React.useState(item?.amount ? String(item.amount).replace(".", ",") : "");
  const [rate, setRate] = React.useState(item?.hourly_rate ? String(item.hourly_rate).replace(".", ",") : "");
  const [dueDay, setDueDay] = React.useState(item?.due_day ? String(item.due_day) : "");
  const [accountId, setAccountId] = React.useState(item?.account_id ?? "");
  const [supplier, setSupplier] = React.useState("");
  const [memberId, setMemberId] = React.useState(item?.member_user_id ?? "");
  const [role, setRole] = React.useState(item?.role_label ?? "");
  const [aguinaldo, setAguinaldo] = React.useState(item?.aguinaldo ?? false);
  const [words, setWords] = React.useState(item?.match_words ?? "");
  const [startsOn, setStartsOn] = React.useState(item?.starts_on.slice(0, 7) ?? month);
  const [pending, start] = React.useTransition();
  const label = labels.find((l) => l.id === labelId) ?? null;
  const cur = item?.currency ?? currency;

  const submit = () => {
    if (!name.trim()) return void toast.error(isSalary ? "Escribí el nombre." : "Escribí qué es.");
    start(async () => {
      try {
        const r = await saveRecurringItem({
          id: item?.id,
          kind,
          name: name.trim(),
          category_id: labelId,
          pay_mode: mode,
          amount: mode === "por_hora" ? null : parseAmountInput(amount),
          hourly_rate: mode === "por_hora" ? parseAmountInput(rate) : null,
          currency: cur,
          due_day: dueDay ? Number(dueDay) : null,
          account_id: accountId || null,
          supplier_name: supplier.trim() || null,
          member_user_id: memberId || null,
          role_label: role.trim() || null,
          aguinaldo,
          match_words: words.trim() || null,
          starts_on: startsOn,
          notes: null,
        });
        if (!r.ok) return void toast.error(r.error);
        toast.success(item ? "Guardado." : isSalary ? `${name.trim()} ya está en Sueldos.` : `${name.trim()} ya está en Gastos fijos.`);
        onClose();
        onDone();
      } catch (e) {
        toastActionFailure(e, "No se pudo guardar");
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{item ? `Editar ${item.name}` : isSalary ? "Agregar una persona" : "Nuevo gasto fijo"}</DialogTitle>
          <DialogDescription>{isSalary ? "Lo que cobra por mes o por hora. Cada mes lo marcás pagado y queda en Caja." : "Algo que se paga todos los meses. Cada mes lo marcás pagado y queda en Caja."}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_11rem]">
            <div className="space-y-1.5">
              <Label htmlFor="rec-name">{isSalary ? "Nombre" : "Qué es"}</Label>
              <Input id="rec-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={isSalary ? "Nico" : "Alquiler de las oficinas"} />
            </div>
            {isSalary ? (
              <div className="space-y-1.5">
                <Label htmlFor="rec-role">Puesto</Label>
                <Input id="rec-role" value={role} onChange={(e) => setRole(e.target.value)} placeholder="Recepción" />
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label>Etiqueta</Label>
                <LabelPicker labels={labels} kind="gasto" value={labelId} onChange={setLabelId}>
                  <button type="button" className="flex h-9 w-full items-center rounded-md border bg-background px-3 text-left text-[13px]">
                    <LabelChip label={label} tone="muted" />
                  </button>
                </LabelPicker>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <Label>{isSalary ? "Cómo cobra" : "El importe"}</Label>
            <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-muted p-1">
              {(isSalary
                ? ([
                    ["fijo", "Por mes"],
                    ["por_hora", "Por hora"],
                    ["variable", "Varía"],
                  ] as const)
                : ([
                    ["fijo", "Siempre igual"],
                    ["variable", "Varía (luz, gas)"],
                  ] as const)
              ).map(([v, l]) => (
                <button key={v} type="button" onClick={() => setMode(v)} className={cn("h-8 rounded-lg text-[12.5px] font-medium transition-colors", mode === v ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                  {l}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {mode === "por_hora" ? (
              <div className="space-y-1.5">
                <Label htmlFor="rec-rate">Valor de la hora ({cur})</Label>
                <Input id="rec-rate" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="6.000" className="tabular-nums" />
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="rec-amount">{mode === "variable" ? `Más o menos (${cur})` : `Por mes (${cur})`}</Label>
                <Input id="rec-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="350.000" className="tabular-nums" />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="rec-day">{isSalary ? "Se paga el día" : "Vence el día"}</Label>
              <Input id="rec-day" inputMode="numeric" value={dueDay} onChange={(e) => setDueDay(e.target.value.replace(/\D/g, "").slice(0, 2))} placeholder="10" />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Sale normalmente de</Label>
              <Select value={accountId || "__none__"} onValueChange={(v) => setAccountId(v === "__none__" ? "" : v)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">La elijo al pagar</SelectItem>
                  {accounts
                    .filter((a) => a.currency === cur)
                    .map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rec-start">Desde</Label>
              <Input id="rec-start" type="month" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
            </div>
          </div>

          {isSalary ? (
            <>
              {team.length ? (
                <div className="space-y-1.5">
                  <Label>¿Usa el sistema? (opcional)</Label>
                  <Select value={memberId || "__none__"} onValueChange={(v) => setMemberId(v === "__none__" ? "" : v)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">No, o no hace falta</SelectItem>
                      {team.map((t) => (
                        <SelectItem key={t.userId} value={t.userId}>
                          {t.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              <label className="flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5">
                <span>
                  <span className="block text-[13px] font-medium">Cobra aguinaldo</span>
                  <span className="block text-[11.5px] text-muted-foreground">En junio y diciembre te sugiero la mitad de su mejor sueldo del semestre.</span>
                </span>
                <Switch checked={aguinaldo} onCheckedChange={setAguinaldo} />
              </label>
            </>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="rec-supplier">A quién se le paga (opcional)</Label>
              <Input id="rec-supplier" value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="Inmobiliaria, Personal, el contador…" />
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="rec-words">Palabras con las que aparece en Caja (opcional)</Label>
            <Input id="rec-words" value={words} onChange={(e) => setWords(e.target.value)} placeholder={isSalary ? "nico, sueldo nico" : "oficina, oficinas"} />
            <p className="text-[11.5px] text-muted-foreground">Sirven para encontrar el pago si alguien lo carga a mano en Caja.</p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={submit} disabled={pending} className="gap-1.5">
            {pending ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} {item ? "Guardar" : `Agregar ${word}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
