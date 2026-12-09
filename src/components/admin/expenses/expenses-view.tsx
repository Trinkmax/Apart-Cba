"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, FileCheck2, Loader2, Paperclip, Plus, Search, Sparkles, Tags, Trash2, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { UnitCombobox } from "@/components/ui/unit-combobox";
import { EmptyNote, money } from "@/components/admin/ui";
import { cn } from "@/lib/utils";
import { parseAmountInput } from "@/lib/format";
import { toastActionFailure } from "@/lib/action-failure";
import { applyCategories, createExpense, deleteExpense, proposeCategories, setExpenseMeta, type CategoryProposal } from "@/lib/actions/admin";
import { CASH_CATEGORY_LABEL, CATEGORY_GROUPS, GROUP_META } from "@/lib/admin/categories";
import { adminHref } from "@/lib/admin/nav";
import { plural } from "@/lib/admin/labels";
import { monthLabel, shortDay } from "@/lib/admin/periods";
import type { ExpenseRow } from "@/lib/admin/summary";
import type { CategoryGroup, ExpenseCashCategory } from "@/lib/admin/types";

type Category = { id: string; name: string; group_key: CategoryGroup; active: boolean };
type Account = { id: string; name: string; currency: string; is_expense_default: boolean };
type Unit = { id: string; code: string; name: string };
type ViewKey = "todos" | "sin_rubro" | "sin_comprobante" | "propietarios";

const NONE = "__none__";

function CategoryPicker({ categories, value, onPick, children }: { categories: Category[]; value: string | null; onPick: (id: string | null) => void; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const [q, setQ] = React.useState("");
  const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const filtered = categories.filter((c) => (c.active || c.id === value) && (!q || fold(c.name).includes(fold(q))));
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ(""); }}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-0">
        <div className="border-b p-2">
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar etiqueta…" className="h-8" />
        </div>
        <div className="max-h-72 overflow-y-auto p-1">
          {CATEGORY_GROUPS.map((g) => {
            const items = filtered.filter((c) => c.group_key === g);
            if (!items.length) return null;
            return (
              <div key={g} className="py-1">
                <p className="flex items-center gap-1.5 px-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
                  <span className="size-1.5 rounded-full" style={{ backgroundColor: GROUP_META[g].color }} /> {GROUP_META[g].label}
                </p>
                {items.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => { onPick(c.id); setOpen(false); }}
                    className={cn("flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-muted", c.id === value && "bg-muted font-medium")}
                  >
                    {c.name} {c.id === value ? <Check size={14} /> : null}
                  </button>
                ))}
              </div>
            );
          })}
          {filtered.length === 0 ? <p className="px-2 py-3 text-[12.5px] text-muted-foreground">Ninguna etiqueta con ese nombre. Se crean en Etiquetas.</p> : null}
          {value ? (
            <button type="button" onClick={() => { onPick(null); setOpen(false); }} className="mt-1 w-full rounded-md border-t px-2 py-2 text-left text-[12.5px] text-muted-foreground hover:bg-muted">
              Quitar la etiqueta
            </button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function NewExpenseDialog({ open, onOpenChange, categories, accounts, units, suppliers, today, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; categories: Category[]; accounts: Account[]; units: Unit[]; suppliers: string[]; today: string; onSaved: () => void }) {
  const defaultAccount = accounts.find((a) => a.is_expense_default) ?? accounts[0];
  const [amount, setAmount] = React.useState("");
  const [accountId, setAccountId] = React.useState(defaultAccount?.id ?? "");
  const [paidOn, setPaidOn] = React.useState(today);
  const [categoryId, setCategoryId] = React.useState("");
  const [supplier, setSupplier] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [unitId, setUnitId] = React.useState<string | null>(null);
  const [ownerPays, setOwnerPays] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const account = accounts.find((a) => a.id === accountId);

  const submit = (again: boolean) => {
    const value = parseAmountInput(amount);
    if (!value || value <= 0) return void toast.error("Escribí el importe.");
    if (!accountId) return void toast.error("Elegí de qué cuenta salió.");
    startTransition(async () => {
      try {
        const r = await createExpense({ account_id: accountId, amount: value, paid_on: paidOn, category_id: categoryId || null, supplier_name: supplier.trim() || null, description: description.trim() || null, unit_id: unitId, billable_to: ownerPays ? "owner" : "apartcba" });
        if (!r.ok) return void toast.error(r.error);
        toast.success(`Gasto cargado: ${money(value, account?.currency)}.`);
        onSaved();
        if (again) {
          setAmount("");
          setDescription("");
          setSupplier("");
        } else onOpenChange(false);
      } catch (e) {
        toastActionFailure(e, "No se pudo cargar el gasto");
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>Cargar un gasto</DialogTitle>
          <DialogDescription>Queda en Caja como un egreso, con su etiqueta (si no la elegís, la pone Tex). Si tenés el comprobante, mejor subilo en Comprobantes: se carga solo.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid grid-cols-[minmax(0,1fr)_10rem] gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="exp-amount">Importe{account ? ` (${account.currency})` : ""}</Label>
              <Input id="exp-amount" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0,00" className="h-11 text-lg font-semibold tabular-nums" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exp-date">Fecha</Label>
              <Input id="exp-date" type="date" value={paidOn} max={today} onChange={(e) => setPaidOn(e.target.value)} className="h-11" />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Etiqueta</Label>
              <Select value={categoryId || NONE} onValueChange={(v) => setCategoryId(v === NONE ? "" : v)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="max-h-[320px]">
                  <SelectItem value={NONE}>Que la ponga Tex</SelectItem>
                  {CATEGORY_GROUPS.map((g) => {
                    const items = categories.filter((c) => c.group_key === g && c.active);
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
              <Label>Salió de</Label>
              <Select value={accountId} onValueChange={setAccountId}>
                <SelectTrigger>
                  <SelectValue placeholder="Elegí la cuenta" />
                </SelectTrigger>
                <SelectContent className="max-h-[300px]">
                  {accounts.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name} · {a.currency}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="exp-supplier">Proveedor (opcional)</Label>
              <Input id="exp-supplier" value={supplier} onChange={(e) => setSupplier(e.target.value)} list="exp-suppliers" placeholder="A quién se le pagó" maxLength={160} />
              <datalist id="exp-suppliers">
                {suppliers.slice(0, 200).map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exp-desc">Detalle</Label>
              <Input id="exp-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Qué fue" maxLength={300} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Depto (si el gasto es de uno)</Label>
            <UnitCombobox units={units} value={unitId} onChange={(id) => { setUnitId(id); if (!id) setOwnerPays(false); }} allowEmpty emptyLabel="Ninguno: es del negocio" placeholder="Elegí un depto" />
          </div>
          {unitId ? (
            <label className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-[13px]">
              <span>
                <span className="font-medium">A cargo del propietario</span>
                <span className="block text-[11.5px] text-muted-foreground">Se le descuenta en su liquidación; no cuenta como gasto del negocio.</span>
              </span>
              <Switch checked={ownerPays} onCheckedChange={setOwnerPays} />
            </label>
          ) : null}
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="outline" onClick={() => submit(true)} disabled={pending}>
            Guardar y cargar otro
          </Button>
          <Button type="button" onClick={() => submit(false)} disabled={pending} className="bg-indigo-600 text-white hover:bg-indigo-700">
            {pending ? "Guardando…" : "Guardar gasto"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** «Ordenar los que no tienen etiqueta»: se propone una por la descripción y la persona tilda cuáles acepta. */
function SuggestDialog({ open, onOpenChange, month, categories, today, onApplied }: { open: boolean; onOpenChange: (o: boolean) => void; month: string; categories: Category[]; today: string; onApplied: () => void }) {
  const [state, setState] = React.useState<{ proposals: CategoryProposal[]; without: number } | null>(null);
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const [pending, startTransition] = React.useTransition();
  const byId = React.useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  React.useEffect(() => {
    let cancelled = false;
    proposeCategories(month)
      .then((r) => {
        if (cancelled) return;
        if (!r.ok) return void toast.error(r.error);
        setState(r);
        setPicked(new Set(r.proposals.filter((p) => p.confidence === "alta").map((p) => p.movementId)));
      })
      .catch((e) => toastActionFailure(e, "No se pudo armar la propuesta"));
    return () => {
      cancelled = true;
    };
  }, [month]);

  const apply = () =>
    startTransition(async () => {
      if (!state) return;
      try {
        const r = await applyCategories(state.proposals.filter((p) => picked.has(p.movementId)).map((p) => ({ movementId: p.movementId, categoryId: p.categoryId })));
        if (!r.ok) return void toast.error(r.error);
        toast.success(`${plural(r.updated, "gasto ordenado", "gastos ordenados")}.`);
        onApplied();
        onOpenChange(false);
      } catch (e) {
        toastActionFailure(e, "No se pudo aplicar");
      }
    });

  const rest = state ? state.without - state.proposals.length : 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[620px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Wand2 size={17} className="text-indigo-600" /> Ordenar los gastos sin etiqueta
          </DialogTitle>
          <DialogDescription>Miro la descripción de cada gasto de {monthLabel(month)} y propongo una etiqueta. Destildá los que no te cierren: no se guarda nada hasta que aceptes.</DialogDescription>
        </DialogHeader>
        {!state ? (
          <div className="flex h-32 items-center justify-center text-muted-foreground">
            <Loader2 className="animate-spin" size={20} />
          </div>
        ) : state.proposals.length === 0 ? (
          <p className="rounded-xl bg-muted px-3 py-4 text-[13px] text-muted-foreground">
            {state.without === 0 ? "Todos los gastos del mes ya tienen etiqueta." : `Hay ${state.without} sin etiqueta, pero ninguna descripción alcanza para proponer una. Elegila a mano o pedile a Tex en Etiquetas.`}
          </p>
        ) : (
          <>
            <ul className="max-h-[46vh] divide-y overflow-y-auto rounded-xl border">
              {state.proposals.map((p) => {
                const on = picked.has(p.movementId);
                const cat = byId.get(p.categoryId);
                return (
                  <li key={p.movementId}>
                    <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-muted/50">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() =>
                          setPicked((s) => {
                            const n = new Set(s);
                            if (on) n.delete(p.movementId);
                            else n.add(p.movementId);
                            return n;
                          })
                        }
                        className="size-4 accent-indigo-600"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium">{p.description ?? "Sin descripción"}</span>
                        <span className="block text-[11.5px] text-muted-foreground">
                          {shortDay(p.ymd, today)} · por «{p.keyword}»{p.confidence === "media" ? " · dudoso" : ""}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block text-[12.5px] font-semibold" style={{ color: cat ? GROUP_META[cat.group_key].color : undefined }}>
                          {cat?.name ?? "—"}
                        </span>
                        <span className="block text-[11.5px] tabular-nums text-muted-foreground">{money(p.amount, p.currency)}</span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            {rest > 0 ? <p className="text-[12px] text-muted-foreground">Quedan {rest} que no pude adivinar: se eligen a mano.</p> : null}
          </>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cerrar
          </Button>
          {state && state.proposals.length > 0 ? (
            <Button type="button" onClick={apply} disabled={pending || picked.size === 0} className="bg-indigo-600 text-white hover:bg-indigo-700">
              {pending ? "Aplicando…" : `Aplicar a ${picked.size}`}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Los gastos del mes, uno por uno: etiqueta con un toque, comprobante a la vista. */
export function ExpensesView({
  rows,
  month,
  today,
  categories,
  accounts,
  units,
  suppliers,
  initialView,
  initialGroup,
  canWrite,
  canDelete,
}: {
  rows: ExpenseRow[];
  month: string;
  today: string;
  categories: Category[];
  accounts: Account[];
  units: Unit[];
  suppliers: string[];
  initialView: ViewKey;
  initialGroup: string | null;
  canWrite: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const [view, setView] = React.useState<ViewKey>(initialView);
  const [group, setGroup] = React.useState<string | null>(initialGroup);
  const [q, setQ] = React.useState("");
  const [newOpen, setNewOpen] = React.useState(false);
  const [suggestOpen, setSuggestOpen] = React.useState(false);
  const [savingId, setSavingId] = React.useState<string | null>(null);
  const [local, setLocal] = React.useState<Record<string, string | null>>({});
  const catById = React.useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  // Llegaron los datos frescos del servidor: lo marcado acá ya está guardado.
  const [seenRows, setSeenRows] = React.useState(rows);
  if (seenRows !== rows) {
    setSeenRows(rows);
    setLocal({});
  }

  const withLocal = rows.map((r) => {
    if (!(r.id in local)) return r;
    const c = local[r.id] ? catById.get(local[r.id]!) : undefined;
    return { ...r, category_id: c?.id ?? null, category_name: c?.name ?? null, group_key: c?.group_key ?? null };
  });
  const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const filtered = withLocal.filter((r) => {
    if (view === "sin_rubro" && (r.category_id || r.billable_to !== "apartcba")) return false;
    if (view === "sin_comprobante" && (r.document_id || r.billable_to !== "apartcba")) return false;
    if (view === "propietarios" && r.billable_to === "apartcba") return false;
    if (group && (r.group_key ?? "sin_rubro") !== group) return false;
    if (q) {
      const hay = fold(`${r.description ?? ""} ${r.supplier_name ?? ""} ${r.category_name ?? ""} ${r.account_name} ${r.unit_code ?? ""} ${r.amount}`);
      if (!fold(q).split(/\s+/).every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  const counts = {
    todos: withLocal.length,
    sin_rubro: withLocal.filter((r) => !r.category_id && r.billable_to === "apartcba").length,
    sin_comprobante: withLocal.filter((r) => !r.document_id && r.billable_to === "apartcba").length,
    propietarios: withLocal.filter((r) => r.billable_to !== "apartcba").length,
  };
  const totals = new Map<string, number>();
  for (const r of filtered) totals.set(r.currency, (totals.get(r.currency) ?? 0) + r.amount);

  const pickCategory = async (row: ExpenseRow, categoryId: string | null) => {
    setLocal((s) => ({ ...s, [row.id]: categoryId }));
    setSavingId(row.id);
    try {
      const r = await setExpenseMeta({ movement_id: row.id, category_id: categoryId });
      if (!r.ok) {
        toast.error(r.error);
        setLocal((s) => {
          const n = { ...s };
          delete n[row.id];
          return n;
        });
      } else router.refresh();
    } catch (e) {
      toastActionFailure(e, "No se pudo guardar la etiqueta");
    } finally {
      setSavingId(null);
    }
  };

  const remove = async (row: ExpenseRow) => {
    if (!window.confirm(`¿Borrar el gasto de ${money(row.amount, row.currency)}${row.description ? ` («${row.description}»)` : ""}? Se borra de Caja.`)) return;
    try {
      const r = await deleteExpense(row.id);
      if (!r.ok) return void toast.error(r.error);
      toast.success("Gasto borrado.");
      router.refresh();
    } catch (e) {
      toastActionFailure(e, "No se pudo borrar");
    }
  };

  const tabs: Array<{ key: ViewKey; label: string }> = [
    { key: "todos", label: "Todos" },
    { key: "sin_rubro", label: "Sin etiqueta" },
    { key: "sin_comprobante", label: "Sin comprobante" },
    { key: "propietarios", label: "De propietarios" },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1 overflow-x-auto rounded-full border bg-card p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setView(t.key)}
              className={cn("flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors", view === t.key ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}
            >
              {t.label} <span className="tabular-nums opacity-70">{counts[t.key]}</span>
            </button>
          ))}
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <div className="relative flex-1 sm:w-60 sm:flex-none">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar en los gastos" className="h-9 rounded-full pl-9" aria-label="Buscar gastos" />
          </div>
          {canWrite && counts.sin_rubro > 0 ? (
            <Button type="button" variant="outline" size="sm" className="h-9 shrink-0 gap-1.5" onClick={() => setSuggestOpen(true)}>
              <Sparkles size={14} className="text-indigo-600" /> <span className="hidden sm:inline">Ordenar</span> {counts.sin_rubro}
            </Button>
          ) : null}
          {canWrite ? (
            <Button type="button" size="sm" className="h-9 shrink-0 gap-1.5 bg-indigo-600 text-white hover:bg-indigo-700" onClick={() => setNewOpen(true)}>
              <Plus size={15} /> Gasto
            </Button>
          ) : null}
        </div>
      </div>

      {group ? (
        <button type="button" onClick={() => setGroup(null)} className="inline-flex items-center gap-1.5 rounded-full border bg-card px-3 py-1 text-[12.5px] font-medium">
          <span className="size-2 rounded-full" style={{ backgroundColor: group === "sin_rubro" ? "#d4d4d8" : GROUP_META[group as CategoryGroup]?.color }} />
          {group === "sin_rubro" ? "Sin etiqueta" : GROUP_META[group as CategoryGroup]?.label} <span className="text-muted-foreground">✕</span>
        </button>
      ) : null}

      {filtered.length === 0 ? (
        <EmptyNote icon={Tags} title={rows.length === 0 ? `Sin gastos en ${monthLabel(month)}` : "Nada con ese filtro"}>
          {rows.length === 0 ? "Cargá el primero con «Gasto» o subí un comprobante: se carga solo." : "Probá con otro filtro u otra búsqueda."}
        </EmptyNote>
      ) : (
        <div className="overflow-hidden rounded-2xl border bg-card">
          <ul className="divide-y">
            {filtered.map((r) => {
              const meta = r.group_key ? GROUP_META[r.group_key] : null;
              const editable = canWrite && !r.managed_by;
              const chip = (
                <button
                  type="button"
                  disabled={!editable}
                  className={cn(
                    "inline-flex h-6 max-w-[11rem] items-center gap-1.5 rounded-full border px-2 text-[11.5px] font-medium transition-colors",
                    r.category_id ? "" : "border-dashed text-muted-foreground",
                    editable && "hover:bg-muted",
                  )}
                  style={meta ? { color: meta.color, borderColor: `${meta.color}44`, backgroundColor: `${meta.color}12` } : undefined}
                  title={r.label_reason && r.label_source !== "persona" ? `La puso Tex: ${r.label_reason}` : editable ? "Cambiar la etiqueta" : r.managed_by ? "Se maneja desde su módulo" : undefined}
                >
                  {savingId === r.id ? <Loader2 size={11} className="animate-spin" /> : r.category_id && r.label_source && r.label_source !== "persona" ? <Sparkles size={11} aria-label="La puso Tex" /> : null}
                  <span className="truncate">{r.category_name ?? (r.label_doubt ? "Tex pregunta" : editable ? "Elegir etiqueta" : CASH_CATEGORY_LABEL[r.cash_category as ExpenseCashCategory] ?? "Sin etiqueta")}</span>
                </button>
              );
              return (
                <li key={r.id} className="flex items-start gap-3 px-3 py-2.5 sm:items-center sm:px-4">
                  {/* En el celular la fecha baja al renglón de datos: el ancho es para leer qué se pagó. */}
                  <span className="hidden w-10 shrink-0 text-center text-[11.5px] leading-tight text-muted-foreground tabular-nums sm:block">{shortDay(r.ymd, today)}</span>
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-[13.5px] font-medium leading-snug sm:line-clamp-1">{r.description ?? r.supplier_name ?? r.category_name ?? "Gasto"}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted-foreground">
                      <span className="tabular-nums sm:hidden">{shortDay(r.ymd, today)}</span>
                      {editable ? (
                        <CategoryPicker categories={categories} value={r.category_id} onPick={(id) => void pickCategory(r, id)}>
                          {chip}
                        </CategoryPicker>
                      ) : (
                        chip
                      )}
                      {r.supplier_name && r.description ? <span className="truncate">{r.supplier_name}</span> : null}
                      <span className="truncate">{r.account_name}</span>
                      {r.unit_code ? <span>· {r.unit_code}</span> : null}
                      {r.billable_to !== "apartcba" ? <span className="rounded-full bg-violet-500/10 px-1.5 py-0.5 font-medium text-violet-700 dark:text-violet-300">{r.billable_to === "owner" ? `A cargo de ${r.owner_name ?? "propietario"}` : "A cargo del huésped"}</span> : null}
                      {r.managed_by ? <span className="rounded-full bg-muted px-1.5 py-0.5">{r.managed_by === "alquileres" ? "Alquileres" : "Ticket"}</span> : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1 sm:gap-2">
                    {r.document_id ? (
                      <Link href={adminHref.document(r.document_id)} title="Ver el comprobante" className="rounded-full p-1.5 text-emerald-600 transition-colors hover:bg-emerald-500/10">
                        <FileCheck2 size={16} />
                      </Link>
                    ) : r.billable_to === "apartcba" ? (
                      <Link href={adminHref.documents()} title="Sin comprobante: subilo en Comprobantes y elegí «Ya está en Caja»" className="rounded-full p-1.5 text-muted-foreground/50 transition-colors hover:bg-muted hover:text-muted-foreground">
                        <Paperclip size={15} />
                      </Link>
                    ) : null}
                    <span className="whitespace-nowrap text-right text-[13.5px] font-semibold tabular-nums sm:w-28">{money(r.amount, r.currency)}</span>
                    {canDelete && !r.managed_by ? (
                      <button type="button" onClick={() => void remove(r)} className="hidden rounded-full p-1.5 text-muted-foreground/60 transition-colors hover:bg-muted hover:text-rose-600 sm:block" aria-label="Borrar gasto">
                        <Trash2 size={14} />
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/30 px-4 py-2.5 text-[12.5px]">
            <span className="text-muted-foreground">{plural(filtered.length, "gasto", "gastos")}</span>
            <span className="flex flex-wrap gap-x-4 font-semibold tabular-nums">
              {[...totals.entries()].map(([c, v]) => (
                <span key={c}>{money(v, c)}</span>
              ))}
            </span>
          </div>
        </div>
      )}

      {/* Se montan al abrir: cada vez arrancan en blanco, sin restos de la anterior. */}
      {newOpen ? <NewExpenseDialog open onOpenChange={setNewOpen} categories={categories} accounts={accounts} units={units} suppliers={suppliers} today={today} onSaved={() => router.refresh()} /> : null}
      {suggestOpen ? <SuggestDialog open onOpenChange={setSuggestOpen} month={month} categories={categories} today={today} onApplied={() => router.refresh()} /> : null}
    </div>
  );
}
