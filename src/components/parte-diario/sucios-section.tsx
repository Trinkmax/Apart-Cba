"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { CheckCheck, Loader2, Pencil, Plus, StickyNote, Wand2, UserPlus, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { CLEANING_STATUS_META } from "@/lib/constants";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SectionShell } from "./section-shell";
import {
  assignCleaningInDraft,
  autoAssignCleanings,
  createMissingCleaningTasksForDate,
} from "@/lib/actions/parte-diario";
import { createCleaningTask } from "@/lib/actions/cleaning";
import type { CleaningBriefTarget } from "@/lib/actions/cleaning-brief";
import { CleaningBriefSummary } from "@/components/cleaning/cleaning-brief-view";
import { CleaningBriefDialog } from "@/components/cleaning/cleaning-brief-dialog";
import { zonedTimeToUtc } from "@/lib/dates";
import { formatDayRelative } from "@/lib/format";
import type {
  ParteDiarioCleaningRow,
  ParteDiarioCleanerLoad,
} from "@/lib/types/database";

/** "ayer" / "lun 26/10": el día que tocaba, sin la hora. */
function overdueDayLabel(scheduledFor: string): string {
  return formatDayRelative(scheduledFor).split(" · ")[0].toLowerCase();
}

interface SuciosSectionProps {
  date: string;
  /** Hoy en la zona de la organización: para «entra mañana». */
  today: string;
  rows: ParteDiarioCleaningRow[];
  cleaners: ParteDiarioCleanerLoad[];
  canEdit: boolean;
}

export function SuciosSection({ date, today, rows, cleaners, canEdit }: SuciosSectionProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // La nota de una limpieza, o la de una salida que todavía no tiene tarea (al
  // guardarla se crea).
  const [briefTarget, setBriefTarget] = useState<CleaningBriefTarget | null>(null);
  const [briefOpen, setBriefOpen] = useState(false);
  const openBrief = (row: ParteDiarioCleaningRow) => {
    if (row.task_id) setBriefTarget({ taskId: row.task_id });
    else if (row.booking_out_id) setBriefTarget({ bookingId: row.booking_out_id, moment: "sale" });
    else return;
    setBriefOpen(true);
  };
  const [optimistic, setOptimistic] = useState(rows);

  // Re-sync con el server ante CUALQUIER prop nueva, no sólo cuando cambia la
  // cantidad de filas: si recepción reasigna una limpieza a otra persona, el
  // set tiene el mismo tamaño y la pantalla se quedaba mostrando lo viejo —
  // con el tiempo real conectado ese router.refresh era un no-op silencioso.
  const [prevRows, setPrevRows] = useState(rows);
  if (prevRows !== rows) {
    setPrevRows(rows);
    setOptimistic(rows);
  }

  const handleAssign = (taskId: string, userId: string | null) => {
    setOptimistic((prev) =>
      prev.map((r) =>
        r.task_id === taskId
          ? {
              ...r,
              assigned_to: userId,
              assigned_to_name: userId
                ? cleaners.find((c) => c.user_id === userId)?.full_name ?? null
                : null,
            }
          : r,
      ),
    );
    startTransition(async () => {
      try {
        await assignCleaningInDraft(taskId, userId);
      } catch (err) {
        toast.error("No se pudo asignar", { description: (err as Error).message });
        setOptimistic(rows); // rollback
      }
    });
  };

  const handleAutoAssign = () => {
    startTransition(async () => {
      try {
        const res = await autoAssignCleanings(date);
        if (res.assigned > 0) {
          toast.success(`Asignadas ${res.assigned} limpieza${res.assigned > 1 ? "s" : ""}`, {
            description: "Carga balanceada entre el equipo.",
          });
        } else {
          toast.message("Todo asignado", {
            description: "No quedaba nada por repartir.",
          });
        }
      } catch (err) {
        toast.error("No se pudo auto-asignar", { description: (err as Error).message });
      }
    });
  };

  const handleCreateMissing = () => {
    startTransition(async () => {
      try {
        const res = await createMissingCleaningTasksForDate(date);
        if (res.created > 0) {
          toast.success(`Creadas ${res.created} tarea${res.created > 1 ? "s" : ""}`, {
            description: "Limpiezas pendientes de los check-outs.",
          });
        } else {
          toast.message("Sin tareas faltantes");
        }
      } catch (err) {
        toast.error("No se pudo crear", { description: (err as Error).message });
      }
    });
  };

  const handleCreateForGhost = (row: ParteDiarioCleaningRow) => {
    startTransition(async () => {
      try {
        await createCleaningTask({
          unit_id: row.unit_id,
          // Timestamp real del día del parte a la hora de check-out (un
          // date-only caería a medianoche UTC = día anterior en el tablero).
          scheduled_for: zonedTimeToUtc(
            date,
            row.check_out_time?.slice(0, 5) ?? "11:00",
          ).toISOString(),
          assigned_to: null,
          status: "pendiente",
          checklist: [],
          cost: null,
          cost_currency: "ARS",
          notes: null,
          // Atada a la salida: así el check-out no crea otra limpieza duplicada.
          booking_out_id: row.booking_out_id,
        });
        toast.success("Tarea creada");
      } catch (err) {
        toast.error("No se pudo crear", { description: (err as Error).message });
      }
    });
  };

  const ghostCount = optimistic.filter((r) => r.task_id === null).length;
  const unassignedCount = optimistic.filter((r) => r.task_id && !r.assigned_to).length;

  return (
    <SectionShell
      sectionKey="sucios"
      count={optimistic.length}
      isEmpty={optimistic.length === 0}
      emptyMessage="Sin unidades a limpiar."
      actions={
        canEdit ? (
          <>
            {ghostCount > 0 ? (
              <Button
                size="sm"
                variant="outline"
                onClick={handleCreateMissing}
                disabled={pending}
                className="h-8 gap-1.5"
              >
                {pending ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
                Crear {ghostCount} faltante{ghostCount > 1 ? "s" : ""}
              </Button>
            ) : null}
            {unassignedCount > 0 ? (
              <Button
                size="sm"
                variant="outline"
                onClick={handleAutoAssign}
                disabled={pending}
                className="h-8 gap-1.5"
              >
                {pending ? <Loader2 className="size-3.5 animate-spin" /> : <Wand2 className="size-3.5" />}
                Auto-asignar
              </Button>
            ) : null}
          </>
        ) : null
      }
    >
      <ul className="divide-y">
        {optimistic.map((row) => (
          <li
            key={row.task_id ?? `ghost-${row.unit_id}`}
            className={cn(
              "px-5 py-3 hover:bg-muted/30 transition-colors",
              row.task_id === null && "bg-amber-500/5",
              row.overdue && "bg-red-500/5",
            )}
          >
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold tabular-nums text-foreground">
                    {row.unit_code}
                  </span>
                  <span className="text-sm text-muted-foreground truncate">{row.unit_name}</span>
                  {row.overdue ? (
                    <span
                      suppressHydrationWarning
                      className="inline-flex shrink-0 items-center gap-1 text-[10px] font-bold uppercase text-red-600 dark:text-red-400"
                    >
                      <AlertCircle className="size-3" />
                      atrasada · {overdueDayLabel(row.scheduled_for)}
                    </span>
                  ) : null}
                  {row.task_id === null ? (
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase text-amber-600 dark:text-amber-400">
                      <AlertCircle className="size-3" />
                      sin tarea
                    </span>
                  ) : null}
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground truncate">
                  {row.guest_name
                    ? `Sale ${row.guest_name}${row.check_out_time ? ` · ${row.check_out_time.slice(0, 5)}` : ""}`
                    : row.check_out_time
                      ? `Check-out ${row.check_out_time.slice(0, 5)}`
                      : row.status
                        ? CLEANING_STATUS_META[row.status].label
                        : "Pendiente de creación"}
                </p>
              </div>
              {row.task_id === null ? (
                canEdit ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleCreateForGhost(row)}
                    disabled={pending}
                    className="h-8 gap-1.5 shrink-0"
                  >
                    <Plus className="size-3.5" />
                    Crear tarea
                  </Button>
                ) : null
              ) : canEdit ? (
                <Select
                  value={row.assigned_to ?? "__none__"}
                  onValueChange={(v) =>
                    handleAssign(row.task_id as string, v === "__none__" ? null : v)
                  }
                  disabled={pending}
                >
                  <SelectTrigger className="h-8 w-[180px] shrink-0 text-xs" aria-label="Asignar a">
                    <SelectValue placeholder="Sin asignar" />
                  </SelectTrigger>
                  <SelectContent align="end">
                    <SelectItem value="__none__">
                      <span className="flex items-center gap-2">
                        <UserPlus className="size-3.5 text-muted-foreground" />
                        <span className="text-muted-foreground italic">Sin asignar</span>
                      </span>
                    </SelectItem>
                    {cleaners.map((c) => (
                      <SelectItem key={c.user_id} value={c.user_id}>
                        <span className="flex items-center justify-between gap-3 w-full">
                          <span>{c.full_name}</span>
                          <span className="text-[10px] text-muted-foreground tabular-nums">
                            {c.count}
                          </span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <span className="text-xs text-muted-foreground italic shrink-0">
                  {row.assigned_to_name ?? "Sin asignar"}
                </span>
              )}
            </div>
            {row.status !== "completada" && (row.brief || canEdit) ? (
              <div className="mt-2 flex items-end justify-between gap-3">
                <div className="min-w-0 flex-1">
                  {row.brief ? (
                    <CleaningBriefSummary
                      brief={row.brief}
                      today={today}
                      voice={{
                        to: "oficina",
                        cleanerName: row.assigned_to_name?.split(" ")[0] ?? null,
                      }}
                    />
                  ) : null}
                  {row.brief_receipt === "vista" ? (
                    <p className="mt-1 flex items-center gap-1 text-xs text-cyan-800 dark:text-cyan-300">
                      <CheckCheck className="size-3.5" aria-hidden />
                      {row.assigned_to_name?.split(" ")[0] ?? "Quien limpia"} la vio
                    </p>
                  ) : null}
                </div>
                {canEdit ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => openBrief(row)}
                    aria-label={
                      row.brief?.written ? `Editar la nota de ${row.unit_code}` : `Dejar una nota para ${row.unit_code}`
                    }
                    className="h-8 shrink-0 gap-1.5 text-cyan-800 hover:text-cyan-900 dark:text-cyan-300"
                  >
                    {row.brief?.written ? <Pencil className="size-3.5" /> : <StickyNote className="size-3.5" />}
                    {row.brief?.written ? "Editar" : "Nota"}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {canEdit ? (
        <CleaningBriefDialog
          target={briefTarget}
          open={briefOpen}
          onOpenChange={setBriefOpen}
          onSaved={() => router.refresh()}
        />
      ) : null}
    </SectionShell>
  );
}
