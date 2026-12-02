"use client";

import { useEffect, useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { UnitCombobox } from "@/components/ui/unit-combobox";
import { createCleaningTask, type CleaningInput } from "@/lib/actions/cleaning";
import {
  getCleaningBriefContext,
  saveCleaningBrief,
  type CleaningBriefContext,
} from "@/lib/actions/cleaning-brief";
import { toastActionFailure } from "@/lib/action-failure";
import { NO_STAYS } from "@/lib/cleaning/brief";
import { CLEANING_STATUS_META } from "@/lib/constants";
import type { Unit } from "@/lib/types/database";
import { StayRoute } from "./cleaning-brief-view";
import {
  CleaningBriefFields,
  EMPTY_DRAFT,
  draftIsEmpty,
  draftProblem,
  draftToInput,
  type BriefDraft,
} from "./cleaning-brief-fields";

function defaultScheduledFor(): string {
  // 14:00 today (local) en formato datetime-local
  const d = new Date();
  d.setHours(14, 0, 0, 0);
  const tz = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - tz).toISOString().slice(0, 16);
}

export function CleaningFormDialog({
  children,
  units,
  canEditBrief,
}: {
  children: React.ReactNode;
  units: Pick<Unit, "id" | "code" | "name">[];
  canEditBrief: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent className="!pb-0 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Nueva tarea de limpieza</DialogTitle>
        </DialogHeader>
        {/* Se monta al abrir: arranca siempre en blanco. */}
        {open && (
          <CleaningForm units={units} canEditBrief={canEditBrief} onClose={() => setOpen(false)} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CleaningForm({
  units,
  canEditBrief,
  onClose,
}: {
  units: Pick<Unit, "id" | "code" | "name">[];
  canEditBrief: boolean;
  onClose: () => void;
}) {
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  const [form, setForm] = useState<CleaningInput>(() => ({
    unit_id: "",
    scheduled_for: defaultScheduledFor(),
    assigned_to: null,
    status: "pendiente",
    checklist: [],
    cost: null,
    cost_currency: "ARS",
    notes: "",
  }));
  const [draft, setDraft] = useState<BriefDraft>(EMPTY_DRAFT);
  const [problem, setProblem] = useState<string | null>(null);

  function set<K extends keyof CleaningInput>(k: K, v: CleaningInput[K]) {
    setForm((f) => ({ ...f, [k]: v }));
  }

  // Quién sale y quién entra en ese depto ese día: de ahí salen las respuestas.
  const when = new Date(form.scheduled_for);
  const scheduledIso = Number.isNaN(when.getTime()) ? null : when.toISOString();
  const slot = canEditBrief && form.unit_id && scheduledIso ? `${form.unit_id}|${scheduledIso}` : null;
  const [loaded, setLoaded] = useState<{ slot: string; context: CleaningBriefContext } | null>(null);
  useEffect(() => {
    if (!slot) return;
    let stale = false;
    const [unitId, scheduledFor] = slot.split("|");
    // Al elegir la hora cambia en cada tecla: se espera a que termine.
    const timer = setTimeout(() => {
      getCleaningBriefContext({ unitId, scheduledFor })
        .then((r) => {
          if (stale || !r.ok) return;
          setLoaded({ slot, context: r.context });
          // Cambió el depto o el día: el contacto y la cantidad eran de otra reserva.
          setDraft((d) =>
            typeof d.contact === "object" || d.prep
              ? { ...d, prep: null, ...(typeof d.contact === "object" ? { contact: "ninguno" as const, contactPhone: "" } : {}) }
              : d,
          );
          const cleaners = r.context.cleaners.filter((c) => c.role === "limpieza");
          if (cleaners.length === 1) {
            setForm((f) => (f.assigned_to ? f : { ...f, assigned_to: cleaners[0].user_id }));
          }
        })
        .catch(() => {});
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [slot]);
  // Mientras se busca otra hora se sigue viendo lo del mismo depto: los campos no
  // pueden desaparecer (y perder el foco) en cada tecla.
  const context = loaded && loaded.context.unit.id === form.unit_id ? loaded.context : null;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!scheduledIso) {
      setProblem("Falta el día y la hora.");
      return;
    }
    const writesBrief = !draftIsEmpty(draft);
    const missing = writesBrief ? draftProblem(draft, context?.stays ?? NO_STAYS) : null;
    if (missing) {
      setProblem(missing);
      return;
    }
    startTransition(async () => {
      try {
        const task = await createCleaningTask({ ...form, scheduled_for: scheduledIso });
        const saved = writesBrief ? await saveCleaningBrief({ taskId: task.id }, draftToInput(draft)) : null;
        if (saved && !saved.ok) {
          toast.warning("La tarea se creó, pero la nota no se guardó", {
            description: `${saved.error} Abrila desde el tablero y cargala de nuevo.`,
          });
        } else {
          toast.success("Tarea de limpieza creada");
        }
        onClose();
        router.refresh();
      } catch (err) {
        toastActionFailure(err, "No se pudo crear la tarea");
      }
    });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div className="space-y-1.5">
        <Label>Unidad *</Label>
        <UnitCombobox
          units={units}
          value={form.unit_id}
          onChange={(id) => set("unit_id", id ?? "")}
          placeholder="Elegir..."
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="cleaning-when">Programada para *</Label>
        <Input
          id="cleaning-when"
          type="datetime-local"
          required
          value={form.scheduled_for}
          onChange={(e) => set("scheduled_for", e.target.value)}
        />
      </div>

      {context && (
        <StayRoute
          stays={context.stays}
          date={context.date}
          today={context.today}
          className="rounded-xl bg-muted/60 px-3.5 py-3"
        />
      )}

      {context && context.cleaners.length > 0 && (
        <div className="space-y-1.5">
          <Label htmlFor="cleaning-assignee">¿Quién limpia?</Label>
          <Select
            value={form.assigned_to ?? "nadie"}
            onValueChange={(v) => set("assigned_to", v === "nadie" ? null : v)}
          >
            <SelectTrigger id="cleaning-assignee" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="nadie">Sin asignar</SelectItem>
              {context.cleaners.map((c) => (
                <SelectItem key={c.user_id} value={c.user_id}>
                  {c.full_name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {context && (
        <CleaningBriefFields
          key={loaded?.slot}
          draft={draft}
          onChange={setDraft}
          context={context}
          disabled={isPending}
        />
      )}

      {!canEditBrief && (
        <div className="space-y-1.5">
          <Label htmlFor="cleaning-notes">Notas</Label>
          <Textarea
            id="cleaning-notes"
            rows={2}
            value={form.notes ?? ""}
            onChange={(e) => set("notes", e.target.value)}
            placeholder="Acceso, prioridades, observaciones..."
          />
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="cleaning-status">Estado</Label>
          <Select
            value={form.status}
            onValueChange={(v) => set("status", v as CleaningInput["status"])}
          >
            <SelectTrigger id="cleaning-status" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(CLEANING_STATUS_META).map(([k, m]) => (
                <SelectItem key={k} value={k}>
                  {m.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="cleaning-new-cost">Costo</Label>
          <Input
            id="cleaning-new-cost"
            type="number"
            min={0}
            step="0.01"
            value={form.cost ?? ""}
            onChange={(e) => set("cost", e.target.value === "" ? null : Number(e.target.value))}
            placeholder="—"
          />
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        Se crea con el checklist de tu organización.
      </p>

      <DialogFooter className="pb-[max(1rem,env(safe-area-inset-bottom))] sm:-mx-6 sm:-mb-6 sm:items-center sm:border-t sm:bg-background sm:px-6 sm:py-4">
        {problem && (
          <p role="alert" className="text-sm font-medium text-destructive sm:mr-auto">
            {problem}
          </p>
        )}
        <Button type="button" variant="outline" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" disabled={isPending || !form.unit_id}>
          {isPending && <Loader2 className="animate-spin" size={14} />}
          Crear tarea
        </Button>
      </DialogFooter>
    </form>
  );
}
