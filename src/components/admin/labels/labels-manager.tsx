"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, Plus, Sparkles, UserRound, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { money } from "@/lib/tex/format";
import { toastActionFailure } from "@/lib/action-failure";
import { CASH_CATEGORY_LABEL, CATEGORY_GROUPS, EXPENSE_CASH_CATEGORIES, GROUP_META, NATURE_META } from "@/lib/admin/categories";
import type { CategoryGroup, ExpenseCashCategory, LabelNature } from "@/lib/admin/types";
import { runLabeling, saveLabel } from "@/lib/actions/admin-labels";
import { DoubtsCard, type DoubtView } from "./doubts-card";
import type { PickerLabelLite } from "./label-picker";

export type LabelStat = {
  id: string;
  name: string;
  kind: "gasto" | "ingreso";
  nature: LabelNature;
  group: CategoryGroup;
  hint: string | null;
  keywords: string | null;
  cash_category: ExpenseCashCategory;
  active: boolean;
  count: number;
  total: number;
};

type Stats = { auto: number; person: number; doubts: number; pending: number; autoShare: number | null };

const NATURE_CLS: Record<LabelNature, string> = {
  fijo: "bg-violet-500/10 text-violet-700 dark:text-violet-300",
  variable: "bg-orange-500/10 text-orange-700 dark:text-orange-300",
  fuera: "bg-muted text-muted-foreground",
};

export function LabelsManager({
  labels,
  stats,
  monthName,
  currency,
  canEdit,
  canEditNature,
  doubts,
}: {
  labels: LabelStat[];
  stats: Stats;
  monthName: string;
  currency: string;
  canEdit: boolean;
  /** Fija/variable/no cuenta y la descripción que lee Tex: sólo quien ve Finanzas. */
  canEditNature: boolean;
  doubts: { items: DoubtView[]; total: number; labels: PickerLabelLite[]; today: string } | null;
}) {
  const router = useRouter();
  const [edit, setEdit] = React.useState<LabelStat | "new-gasto" | "new-ingreso" | null>(null);
  const [running, setRunning] = React.useState<{ done: number; left: number } | null>(null);
  const [showInactive, setShowInactive] = React.useState(false);

  const runAll = async () => {
    setRunning({ done: 0, left: stats.pending });
    let done = 0;
    try {
      for (let i = 0; i < 12; i++) {
        const r = await runLabeling();
        if (!r.ok) {
          toast.error(r.error);
          break;
        }
        done += r.run.labeled + r.run.doubts;
        setRunning({ done, left: r.run.remaining });
        if (r.run.remaining <= 0 || r.run.labeled + r.run.doubts + r.run.errors === 0) break;
      }
      toast.success(done ? `Listo: etiqueté ${done} ${done === 1 ? "movimiento" : "movimientos"}.` : "No había nada para etiquetar.");
      router.refresh();
    } catch (e) {
      toastActionFailure(e, "Tex no pudo etiquetar ahora");
    } finally {
      setRunning(null);
    }
  };

  const expense = labels.filter((l) => l.kind === "gasto" && (showInactive || l.active));
  const income = labels.filter((l) => l.kind === "ingreso" && (showInactive || l.active));
  const totalDone = stats.auto + stats.person;

  return (
    <div className="space-y-4">
      {/* Lo que hizo Tex */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat icon={<Sparkles size={15} className="text-indigo-500" />} label="Las puso Tex" value={String(stats.auto)} hint={stats.autoShare !== null ? `${stats.autoShare} % de todo, sin preguntar` : "Todavía nada"} />
        <Stat icon={<UserRound size={15} className="text-muted-foreground" />} label="Elegidas por una persona" value={String(stats.person)} hint="Tex aprende de estas" />
        <Stat icon={<Wand2 size={15} className="text-amber-600" />} label="Tex pregunta" value={String(stats.doubts)} hint={stats.doubts ? "Contestá abajo, con un toque" : "Sin dudas"} />
        <section className="flex flex-col justify-between gap-2 rounded-2xl border bg-card p-4">
          <div>
            <p className="text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">Sin etiqueta todavía</p>
            <p className="mt-1 text-2xl font-semibold tracking-tight">{running ? running.left : stats.pending}</p>
          </div>
          {stats.pending > 0 || running ? (
            <Button size="sm" className="h-8 w-full gap-1.5 rounded-full" disabled={!canEdit || running !== null} onClick={() => void runAll()}>
              {running ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
              {running ? `Etiquetando… ${running.done}` : "Que Tex las etiquete ahora"}
            </Button>
          ) : (
            <p className="text-[12px] text-emerald-700 dark:text-emerald-300">{totalDone ? "Todo etiquetado." : "Nada para etiquetar."}</p>
          )}
        </section>
      </section>

      {doubts && doubts.items.length ? <DoubtsCard doubts={doubts.items} total={doubts.total} labels={doubts.labels} today={doubts.today} /> : null}

      {/* El catálogo */}
      <section className="rounded-2xl border bg-card">
        <header className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 sm:px-5">
          <div>
            <h2 className="text-[13.5px] font-semibold">Etiquetas de gasto</h2>
            <p className="text-[11.5px] text-muted-foreground">Fijo: se paga todos los meses. Variable: sube y baja con el trabajo. No cuenta: mueve plata pero no es gasto. Los números son de {monthName}.</p>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
              <Switch checked={showInactive} onCheckedChange={setShowInactive} /> Ver las apagadas
            </label>
            {canEdit ? (
              <Button size="sm" variant="outline" className="h-8 gap-1.5 rounded-full" onClick={() => setEdit("new-gasto")}>
                <Plus size={13} /> Nueva
              </Button>
            ) : null}
          </div>
        </header>
        <div className="space-y-4 p-4 sm:p-5">
          {CATEGORY_GROUPS.map((g) => {
            const items = expense.filter((l) => l.group === g);
            if (!items.length) return null;
            return (
              <div key={g}>
                <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  <span className="size-2 rounded-full" style={{ backgroundColor: GROUP_META[g].color }} /> {GROUP_META[g].label}
                  <span className="font-normal normal-case tracking-normal">· {GROUP_META[g].hint}</span>
                </p>
                <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
                  {items.map((l) => (
                    <LabelTile key={l.id} l={l} currency={currency} onClick={canEdit ? () => setEdit(l) : undefined} />
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </section>

      <section className="rounded-2xl border bg-card">
        <header className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 sm:px-5">
          <div>
            <h2 className="text-[13.5px] font-semibold">Etiquetas de ingreso</h2>
            <p className="text-[11.5px] text-muted-foreground">Para lo que entra a nombre de la empresa y no es el cobro de una reserva: limpieza cobrada, cochera, honorarios.</p>
          </div>
          {canEdit ? (
            <Button size="sm" variant="outline" className="h-8 gap-1.5 rounded-full" onClick={() => setEdit("new-ingreso")}>
              <Plus size={13} /> Nueva
            </Button>
          ) : null}
        </header>
        <ul className="grid grid-cols-1 gap-2 p-4 sm:grid-cols-2 sm:p-5 xl:grid-cols-3">
          {income.map((l) => (
            <LabelTile key={l.id} l={l} currency={currency} onClick={canEdit ? () => setEdit(l) : undefined} />
          ))}
        </ul>
      </section>

      {edit ? <LabelDialog key={typeof edit === "string" ? edit : edit.id} edit={edit} canEditNature={canEditNature} onClose={() => setEdit(null)} onDone={() => router.refresh()} /> : null}
    </div>
  );
}

function Stat({ icon, label, value, hint }: { icon: React.ReactNode; label: string; value: string; hint: string }) {
  return (
    <section className="rounded-2xl border bg-card p-4">
      <p className="flex items-center gap-1.5 text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">
        {icon} {label}
      </p>
      <p className="mt-1 text-2xl font-semibold tracking-tight">{value}</p>
      <p className="mt-0.5 text-[12px] text-muted-foreground">{hint}</p>
    </section>
  );
}

function LabelTile({ l, currency, onClick }: { l: LabelStat; currency: string; onClick?: () => void }) {
  const body = (
    <div className={cn("flex h-full flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition-colors", onClick && "hover:border-foreground/20 hover:bg-muted/40", !l.active && "opacity-55")}>
      <div className="flex items-start justify-between gap-2">
        <span className="text-[13px] font-semibold">{l.name}</span>
        <span className={cn("shrink-0 rounded-full px-1.5 text-[10.5px] font-medium leading-5", NATURE_CLS[l.nature])}>{NATURE_META[l.nature].short}</span>
      </div>
      {l.hint ? <p className="line-clamp-2 text-[11.5px] leading-snug text-muted-foreground">{l.hint}</p> : null}
      <p className="mt-auto pt-1 text-[11.5px] text-muted-foreground">
        {l.count ? (
          <>
            {l.count} {l.count === 1 ? "movimiento" : "movimientos"} · <span className="tabular-nums text-foreground">{money(l.total, currency)}</span>
          </>
        ) : (
          "Sin movimientos este mes"
        )}
        {!l.active ? " · apagada" : ""}
      </p>
    </div>
  );
  return (
    <li>
      {onClick ? (
        <button type="button" onClick={onClick} className="block h-full w-full">
          {body}
        </button>
      ) : (
        body
      )}
    </li>
  );
}

function LabelDialog({ edit, canEditNature, onClose, onDone }: { edit: LabelStat | "new-gasto" | "new-ingreso"; canEditNature: boolean; onClose: () => void; onDone: () => void }) {
  const existing = typeof edit === "string" ? null : edit;
  const kind = existing?.kind ?? (edit === "new-ingreso" ? "ingreso" : "gasto");
  const [name, setName] = React.useState(existing?.name ?? "");
  const [group, setGroup] = React.useState<CategoryGroup>(existing?.group ?? (kind === "ingreso" ? "ingresos" : "operacion"));
  const [nature, setNature] = React.useState<LabelNature>(existing?.nature ?? "variable");
  const [hint, setHint] = React.useState(existing?.hint ?? "");
  const [keywords, setKeywords] = React.useState(existing?.keywords ?? "");
  const [cash, setCash] = React.useState<ExpenseCashCategory>(existing?.cash_category ?? "other");
  const [active, setActive] = React.useState(existing?.active ?? true);
  const [pending, start] = React.useTransition();

  const submit = () => {
    start(async () => {
      try {
        const r = await saveLabel({ id: existing?.id, name, kind, group_key: group, nature, hint: hint || null, keywords: keywords || null, cash_category: cash, active });
        if (!r.ok) return void toast.error(r.error);
        toast.success(existing ? "Etiqueta guardada." : "Etiqueta creada.");
        onClose();
        onDone();
      } catch (e) {
        toastActionFailure(e, "No se pudo guardar la etiqueta");
      }
    });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{existing ? `Editar «${existing.name}»` : kind === "ingreso" ? "Nueva etiqueta de ingreso" : "Nueva etiqueta de gasto"}</DialogTitle>
          <DialogDescription>Tex lee el nombre, la descripción y las palabras para elegirla sola.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="lab-name">Nombre</Label>
            <Input id="lab-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Lavandería" maxLength={60} />
          </div>
          {kind === "gasto" ? (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Grupo</Label>
                <Select value={group} onValueChange={(v) => setGroup(v as CategoryGroup)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CATEGORY_GROUPS.map((g) => (
                      <SelectItem key={g} value={g}>
                        {GROUP_META[g].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>En Caja figura como</Label>
                <Select value={cash} onValueChange={(v) => setCash(v as ExpenseCashCategory)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EXPENSE_CASH_CATEGORIES.map((c) => (
                      <SelectItem key={c} value={c}>
                        {CASH_CATEGORY_LABEL[c]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label>En el resultado</Label>
            <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-muted p-1">
              {(["fijo", "variable", "fuera"] as const).map((n) => (
                <button
                  key={n}
                  type="button"
                  disabled={!canEditNature}
                  onClick={() => setNature(n)}
                  className={cn("h-8 rounded-lg text-[12.5px] font-medium transition-colors disabled:cursor-not-allowed", nature === n ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground disabled:opacity-50")}
                >
                  {NATURE_META[n].short}
                </button>
              ))}
            </div>
            <p className="text-[11.5px] text-muted-foreground">
              {NATURE_META[nature].hint}.{!canEditNature ? " Esto lo cambia sólo quien ve Finanzas." : ""}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="lab-hint">Qué entra acá</Label>
            <Input id="lab-hint" value={hint} onChange={(e) => setHint(e.target.value)} placeholder="Lavado de sábanas y toallas." maxLength={200} disabled={!canEditNature} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="lab-words">Palabras que la delatan</Label>
            <Textarea id="lab-words" rows={2} value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="lavanderia, lavadero, lavado" />
            <p className="text-[11.5px] text-muted-foreground">Separadas por coma. Si una descripción tiene una de estas (y ninguna de otra etiqueta), la pone sin dudar.</p>
          </div>
          {existing ? (
            <label className="flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-[13px]">
              <span>
                <span className="block font-medium">Activa</span>
                <span className="block text-[11.5px] text-muted-foreground">Apagada no se ofrece; lo ya etiquetado queda igual.</span>
              </span>
              <Switch checked={active} onCheckedChange={setActive} />
            </label>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={submit} disabled={pending || !name.trim()} className="gap-1.5">
            {pending ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} Guardar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
