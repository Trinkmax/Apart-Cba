"use client";

import { useEffect, useState, useTransition } from "react";
import {
  BadgeCheck,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Loader2,
  Pencil,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { CLEANING_STATUS_META } from "@/lib/constants";
import { formatDateTime } from "@/lib/format";
import {
  changeCleaningStatus,
  deleteCleaningTask,
  listCleaningEvents,
  updateCleaningChecklist,
  updateCleaningTask,
  type CleaningTaskWithStays,
} from "@/lib/actions/cleaning";
import { buildBrief, contactProblem, hasWrittenBrief, type BriefVoice } from "@/lib/cleaning/brief";
import { cn } from "@/lib/utils";
import { EventTimeline } from "@/components/shared/event-timeline";
import { BriefReceiptLine, CleaningBriefView } from "@/components/cleaning/cleaning-brief-view";
import { CleaningBriefDialog } from "@/components/cleaning/cleaning-brief-dialog";
import { UnitAccessInfo } from "@/components/units/unit-access-info";
import { UnitTipsInline } from "@/components/unit-tips/unit-tips-inline";
import type {
  CleaningEvent,
  CleaningStatus,
  UserRole,
} from "@/lib/types/database";

type CT = CleaningTaskWithStays;
type ChecklistItem = { item: string; done: boolean; note?: string };
type CleaningEventWithActor = CleaningEvent & {
  actor: { full_name: string | null } | null;
};

const STATUS_ICON: Record<CleaningStatus, React.ComponentType<{ size?: number; className?: string }>> = {
  pendiente: Clock,
  en_progreso: Sparkles,
  completada: CheckCircle2,
  verificada: BadgeCheck,
  cancelada: Clock,
};

interface Props {
  task: CT | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated?: (task: CT) => void;
  onDeleted?: (id: string) => void;
  /** Necesarios para mostrar el feed de Consejos del depto embebido. */
  currentUserId?: string;
  currentUserRole?: UserRole;
  /** Día local de la limpieza y hoy, en la zona de la organización. */
  date: string;
  today: string;
  voice: BriefVoice;
  canEditBrief: boolean;
}

export function CleaningDetailDialog({
  task,
  open,
  onOpenChange,
  onUpdated,
  onDeleted,
  currentUserId,
  currentUserRole,
  date,
  today,
  voice,
  canEditBrief,
}: Props) {
  const [isPending, startTransition] = useTransition();
  // Inicialización derivada del prop `task` con el patrón "previous value" —
  // re-sincroniza cuando llega una task distinta sin recurrir a useEffect+setState.
  const [prevTaskId, setPrevTaskId] = useState<string | null>(task?.id ?? null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [checklist, setChecklist] = useState<ChecklistItem[]>(
    () => (task?.checklist as ChecklistItem[]) ?? []
  );
  const [briefOpen, setBriefOpen] = useState(false);
  const [cost, setCost] = useState<string>(task?.cost?.toString() ?? "");
  const [events, setEvents] = useState<CleaningEventWithActor[] | null>(null);
  if (task && task.id !== prevTaskId) {
    setPrevTaskId(task.id);
    setChecklist((task.checklist as ChecklistItem[]) ?? []);
    setBriefOpen(false);
    setCost(task.cost?.toString() ?? "");
    setConfirmDelete(false);
    setEvents(null);
  }

  const taskId = task?.id;
  useEffect(() => {
    if (!open || !taskId) return;
    let cancelled = false;
    listCleaningEvents(taskId)
      .then((rows) => {
        if (!cancelled) setEvents(rows);
      })
      .catch(() => {
        if (!cancelled) setEvents([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, taskId, isPending]);

  if (!task) return null;

  const meta = CLEANING_STATUS_META[task.status as CleaningStatus];
  const Icon = STATUS_ICON[task.status as CleaningStatus];
  const done = checklist.filter((c) => c.done).length;
  const total = checklist.length;
  const pct = total > 0 ? (done / total) * 100 : 0;

  function changeStatus(s: CleaningStatus) {
    startTransition(async () => {
      try {
        await changeCleaningStatus(task!.id, s);
        onUpdated?.({ ...task!, status: s });
        toast.success("Estado actualizado");
      } catch (e) {
        toast.error("Error", { description: (e as Error).message });
      }
    });
  }

  function toggleItem(idx: number) {
    const next = checklist.map((c, i) => (i === idx ? { ...c, done: !c.done } : c));
    setChecklist(next);
    startTransition(async () => {
      try {
        await updateCleaningChecklist(task!.id, next);
      } catch (e) {
        setChecklist(checklist);
        toast.error("Error", { description: (e as Error).message });
      }
    });
  }

  function saveCost() {
    const next = cost === "" ? null : Number(cost);
    // Salir del campo sin tocarlo no es un cambio.
    if (next === (task!.cost === null ? null : Number(task!.cost))) return;
    startTransition(async () => {
      try {
        const updated = await updateCleaningTask(task!.id, { cost: next });
        onUpdated?.({ ...task!, cost: updated.cost });
        toast.success("Costo guardado");
      } catch (e) {
        toast.error("Error", { description: (e as Error).message });
      }
    });
  }

  function handleDelete() {
    startTransition(async () => {
      try {
        await deleteCleaningTask(task!.id);
        onDeleted?.(task!.id);
        toast.success("Tarea eliminada");
      } catch (e) {
        toast.error("Error", { description: (e as Error).message });
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl overflow-y-auto overflow-x-hidden p-0 sm:p-0 !pb-0 gap-0">
        <div className="h-1.5 w-full" style={{ backgroundColor: meta.color }} aria-hidden />
        <DialogHeader className="pl-6 pr-12 pt-5 pb-3">
          <div className="flex items-start gap-3">
            <span
              className="size-10 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
              style={{ backgroundColor: meta.color + "1a", color: meta.color }}
            >
              <Icon size={18} />
            </span>
            <div className="flex-1 min-w-0">
              <DialogTitle className="text-lg leading-tight flex items-center gap-2">
                <Building2 size={16} className="text-muted-foreground" />
                <span className="font-mono">{task.unit.code}</span>
                <span className="text-muted-foreground font-normal">·</span>
                <span className="truncate">{task.unit.name}</span>
              </DialogTitle>
              <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                <Badge
                  variant="outline"
                  className="font-mono gap-1.5"
                  style={{ borderColor: meta.color + "40", color: meta.color }}
                >
                  <span className="size-1.5 rounded-full" style={{ backgroundColor: meta.color }} />
                  {meta.label}
                </Badge>
                <span className="text-xs text-muted-foreground flex items-center gap-1">
                  <Calendar size={12} /> {formatDateTime(task.scheduled_for)}
                </span>
              </div>
            </div>
          </div>
        </DialogHeader>

        <Separator />

        <div className="px-6 py-5 space-y-5">
          <section aria-label="Nota para limpieza" className="space-y-3">
            <CleaningBriefView
              brief={buildBrief(task, task.stays)}
              date={date}
              today={today}
              voice={voice}
            />
            {canEditBrief && (
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <div className="min-w-0 space-y-0.5">
                  <BriefReceiptLine
                    task={task}
                    cleanerName={voice.to === "oficina" ? voice.cleanerName : null}
                  />
                  {contactProblem(task, task.stays) && (
                    <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
                      {contactProblem(task, task.stays)}
                    </p>
                  )}
                </div>
                <Button
                  size="sm"
                  variant={hasWrittenBrief(task) ? "outline" : "default"}
                  onClick={() => setBriefOpen(true)}
                >
                  <Pencil aria-hidden />
                  {hasWrittenBrief(task) ? "Editar la nota" : "Dejar una nota"}
                </Button>
              </div>
            )}
          </section>

          <UnitAccessInfo unit={task.unit} />

          {/* Status pills */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-xs text-muted-foreground mr-1">Mover a:</span>
            {(Object.keys(CLEANING_STATUS_META) as CleaningStatus[]).map((s) => {
              const m = CLEANING_STATUS_META[s];
              const isCur = task.status === s;
              return (
                <button
                  key={s}
                  disabled={isCur || isPending}
                  onClick={() => changeStatus(s)}
                  className={cn(
                    "px-2.5 py-1 rounded-md text-xs font-medium transition-all border",
                    isCur ? "opacity-50 cursor-default" : "hover:scale-[1.03] active:scale-95"
                  )}
                  style={{
                    backgroundColor: isCur ? m.color + "20" : m.color + "0d",
                    color: m.color,
                    borderColor: m.color + (isCur ? "60" : "30"),
                  }}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          {/* Checklist */}
          {total > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-[11px] uppercase tracking-wider text-muted-foreground">
                  Checklist
                </Label>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {done}/{total}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                <div
                  className="h-full transition-all duration-500"
                  style={{ width: `${pct}%`, backgroundColor: meta.color }}
                />
              </div>
              <ul className="space-y-1 mt-2">
                {checklist.map((c, idx) => (
                  <li key={idx}>
                    <button
                      type="button"
                      onClick={() => toggleItem(idx)}
                      disabled={isPending}
                      className={cn(
                        "w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left text-sm transition-colors",
                        c.done ? "bg-emerald-500/5" : "hover:bg-accent"
                      )}
                    >
                      <span
                        className={cn(
                          "size-4 rounded border flex items-center justify-center shrink-0 transition-colors",
                          c.done
                            ? "bg-emerald-500 border-emerald-500 text-white"
                            : "border-input"
                        )}
                      >
                        {c.done && <CheckCircle2 size={11} />}
                      </span>
                      <span className={cn(c.done && "line-through text-muted-foreground")}>
                        {c.item}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="max-w-40 space-y-1.5">
            <Label
              htmlFor="cleaning-cost"
              className="text-[11px] uppercase tracking-wider text-muted-foreground"
            >
              Costo
            </Label>
            <Input
              id="cleaning-cost"
              type="number"
              min={0}
              step="0.01"
              value={cost}
              onChange={(e) => setCost(e.target.value)}
              onBlur={saveCost}
              placeholder="—"
            />
          </div>

          {currentUserId && currentUserRole && (
            <UnitTipsInline
              unit={task.unit}
              currentUserId={currentUserId}
              currentUserRole={currentUserRole}
              variant="card"
            />
          )}

          <EventTimeline
            events={events}
            getDotColor={(ev) =>
              ev.event_type === "status_changed" && ev.to_status
                ? CLEANING_STATUS_META[ev.to_status].color
                : ev.event_type === "created"
                  ? "#10b981"
                  : "#94a3b8"
            }
            renderDescription={(ev) => <CleaningEventDescription event={ev} />}
          />
        </div>

        {/* Con fondo: el pie queda fijo y sin él se leía encima del checklist. */}
        <DialogFooter className="mx-0 mb-0 px-6 sm:px-6 py-4 sm:py-4 sm:justify-between sm:border-t sm:bg-background">
          {confirmDelete ? (
            <div className="flex items-center gap-2">
              <span className="text-xs text-destructive font-medium">¿Eliminar tarea?</span>
              <Button size="sm" variant="destructive" disabled={isPending} onClick={handleDelete}>
                {isPending && <Loader2 className="animate-spin" size={14} />}
                Sí
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                No
              </Button>
            </div>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive hover:bg-destructive/10"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 size={14} /> Eliminar
            </Button>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cerrar
          </Button>
        </DialogFooter>

        {canEditBrief && (
          <CleaningBriefDialog
            target={{ taskId: task.id }}
            open={briefOpen}
            onOpenChange={setBriefOpen}
            onSaved={(saved) => onUpdated?.(saved.task)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CleaningEventDescription({ event }: { event: CleaningEventWithActor }) {
  switch (event.event_type) {
    case "created":
      return <span className="text-muted-foreground">creó la tarea</span>;
    case "status_changed": {
      const fromLabel = event.from_status ? CLEANING_STATUS_META[event.from_status].label : "—";
      const toLabel = event.to_status ? CLEANING_STATUS_META[event.to_status].label : "—";
      const toColor = event.to_status ? CLEANING_STATUS_META[event.to_status].color : undefined;
      return (
        <span className="text-muted-foreground">
          movió de <span className="font-medium text-foreground">{fromLabel}</span> a{" "}
          <span className="font-medium" style={{ color: toColor }}>
            {toLabel}
          </span>
        </span>
      );
    }
    case "checklist_updated": {
      const meta = event.metadata as { done?: number; total?: number };
      if (typeof meta.done === "number" && typeof meta.total === "number") {
        return (
          <span className="text-muted-foreground">
            actualizó el checklist (
            <span className="tabular-nums font-medium text-foreground">
              {meta.done}/{meta.total}
            </span>
            )
          </span>
        );
      }
      return <span className="text-muted-foreground">actualizó el checklist</span>;
    }
    case "assigned":
      return <span className="text-muted-foreground">cambió el asignado</span>;
    case "cost_updated":
      return <span className="text-muted-foreground">actualizó el costo</span>;
    case "updated":
    default:
      return (
        <span className="text-muted-foreground">
          {event.metadata?.source === "brief" ? "cambió la nota para limpieza" : "editó la tarea"}
        </span>
      );
  }
}
