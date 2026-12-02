"use client";

import { useRouter } from "next/navigation";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { differenceInCalendarDays } from "date-fns";
import { BadgeCheck, Building2, Calendar, CheckCheck, CheckCircle2, Clock, Plus, Sparkles, TriangleAlert, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CLEANING_STATUS_META } from "@/lib/constants";
import { isAdminLevel } from "@/lib/permissions";
import { formatDayRelative } from "@/lib/format";
import { changeCleaningStatus, type CleaningTaskWithStays } from "@/lib/actions/cleaning";
import { NO_STAYS, briefReceipt, buildBrief, type BriefVoice } from "@/lib/cleaning/brief";
import { ymdInTz } from "@/lib/dates";
import { cn } from "@/lib/utils";
import type { CleaningStatus, CleaningTask, UnitRef, UserRole } from "@/lib/types/database";
import { KanbanBoard, type KanbanColumn } from "@/components/kanban/kanban-board";
import { useRealtimeRows } from "@/hooks/use-realtime-rows";
import { CleaningBriefSummary } from "./cleaning-brief-view";
import { CleaningDetailDialog } from "./cleaning-detail-dialog";
import { CleaningFormDialog } from "./cleaning-form-dialog";

type CT = CleaningTaskWithStays;

const COLUMNS: KanbanColumn<CleaningStatus>[] = [
  { key: "pendiente", label: CLEANING_STATUS_META.pendiente.label, color: CLEANING_STATUS_META.pendiente.color, icon: Clock, emptyText: "Sin tareas pendientes" },
  { key: "en_progreso", label: CLEANING_STATUS_META.en_progreso.label, color: CLEANING_STATUS_META.en_progreso.color, icon: Sparkles, emptyText: "Soltá tareas aquí" },
  { key: "completada", label: CLEANING_STATUS_META.completada.label, color: CLEANING_STATUS_META.completada.color, icon: CheckCircle2, emptyText: "Soltá tareas aquí" },
  { key: "verificada", label: CLEANING_STATUS_META.verificada.label, color: CLEANING_STATUS_META.verificada.color, icon: BadgeCheck, emptyText: "Soltá tareas aquí" },
  { key: "cancelada", label: CLEANING_STATUS_META.cancelada.label, color: CLEANING_STATUS_META.cancelada.color, icon: X, emptyText: "Canceladas" },
];

interface Props {
  organizationId: string;
  initialTasks: CT[];
  units: UnitRef[];
  currentUserId: string;
  currentUserRole: UserRole;
  timezone: string;
  /** Nombre de pila de cada persona del equipo, por id. Vacío para quien no administra. */
  memberNames: Record<string, string>;
}

// Afuera del componente: una referencia nueva por render re-sincronizaría el tablero.
const cardStatus = (t: CT) => t.status as CleaningStatus;
// Con las estadías: cambian sin que cambie la fila (se movió la reserva que entra).
const cardVersion = (t: CT) => `${t.updated_at}${JSON.stringify(t.stays)}`;

export function CleaningBoard({
  organizationId,
  initialTasks,
  units,
  currentUserId,
  currentUserRole,
  timezone,
  memberNames,
}: Props) {
  const router = useRouter();
  const [tasks, setTasks] = useState<CT[]>(initialTasks);
  // Re-siembra desde el server. Sin esto el tablero quedaba clavado en la foto
  // del primer render: ni el router.refresh() del re-sync ni un revalidatePath
  // cambiaban nada, y el equipo concluía que "el tiempo real no anda".
  const [prevInitial, setPrevInitial] = useState(initialTasks);
  if (prevInitial !== initialTasks) {
    setPrevInitial(initialTasks);
    setTasks(initialTasks);
  }
  const [openId, setOpenId] = useState<string | null>(null);

  // Visibilidad por fila: admin/recepción ven todo; limpieza solo lo asignado.
  const restrictToUserId = isAdminLevel(currentUserRole) ? null : currentUserId;

  // Tick por minuto: los chips "Hoy/Mañana/Atrasada" cruzan la medianoche
  // correctamente en tableros que quedan abiertos toda la noche.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const unitsById = useMemo(() => {
    const m = new Map<string, UnitRef>();
    for (const u of units) m.set(u.id, u);
    return m;
  }, [units]);

  // Una fila que llega por el canal no trae quién sale ni quién entra: se vuelve a
  // pedir al servidor, una sola vez por ráfaga.
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleRefresh = useCallback(() => {
    refreshTimer.current ??= setTimeout(() => {
      refreshTimer.current = null;
      router.refresh();
    }, 1_500);
  }, [router]);
  useEffect(
    () => () => {
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    },
    []
  );

  const enrich = useCallback(
    (row: CleaningTask): CT => ({
      ...row,
      stays: NO_STAYS,
      unit: unitsById.get(row.unit_id) ?? {
        id: row.unit_id,
        code: "",
        name: "",
        address: null,
        neighborhood: null,
        tower: null,
        floor: null,
        apartment: null,
        internal_extra: null,
      },
    }),
    [unitsById]
  );

  const onInsert = useCallback(
    (row: CleaningTask) => {
      if (restrictToUserId && row.assigned_to !== restrictToUserId) return;
      setTasks((cur) => (cur.some((t) => t.id === row.id) ? cur : [enrich(row), ...cur]));
      scheduleRefresh();
    },
    [enrich, restrictToUserId, scheduleRefresh]
  );
  const onUpdate = useCallback(
    (row: CleaningTask) => {
      // En vista restringida: si la tarea se reasignó a otra persona, sacarla;
      // si se reasignó a este usuario, incorporarla aunque no estuviera.
      if (restrictToUserId && row.assigned_to !== restrictToUserId) {
        setTasks((cur) => cur.filter((t) => t.id !== row.id));
        return;
      }
      setTasks((cur) => {
        if (cur.some((t) => t.id === row.id)) {
          return cur.map((t) => (t.id === row.id ? { ...t, ...row, unit: t.unit ?? enrich(row).unit } : t));
        }
        return restrictToUserId ? [enrich(row), ...cur] : cur;
      });
      // Cambió la nota: puede ser otro contacto, o un teléfono recién cargado.
      if (row.brief_updated_at && Date.now() - Date.parse(row.brief_updated_at) < 60_000) {
        scheduleRefresh();
      }
    },
    [enrich, restrictToUserId, scheduleRefresh]
  );
  const onDelete = useCallback((id: string) => {
    setTasks((cur) => cur.filter((t) => t.id !== id));
  }, []);

  useRealtimeRows<CleaningTask>({
    table: "cleaning_tasks",
    organizationId,
    // El filtro de visibilidad viaja al SERVER para el rol restringido: antes
    // llegaba toda la operación de la organización por el cable y el descarte
    // era cosmético, en el navegador. La RLS sigue acotando por organización.
    filter: restrictToUserId ? `assigned_to=eq.${restrictToUserId}` : undefined,
    onInsert,
    onUpdate,
    onDelete,
    // Volvimos de un corte: los eventos perdidos no se reenvían, así que la
    // única forma de no quedar con un tablero de hace media hora es re-pedirlo.
    onResync: () => router.refresh(),
  });

  // El filtro por asignado no puede avisarle a quien PIERDE una fila (el
  // evento ya no matchea su filtro). Un refresco corto tapa ese hueco sin
  // volver a mandarle por el cable la operación entera.
  useEffect(() => {
    if (!restrictToUserId) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 60_000);
    return () => clearInterval(id);
  }, [restrictToUserId, router]);

  const open = openId ? tasks.find((t) => t.id === openId) ?? null : null;
  const canEditBrief = isAdminLevel(currentUserRole);
  const voiceFor = (t: CT): BriefVoice =>
    canEditBrief
      ? { to: "oficina", cleanerName: t.assigned_to ? (memberNames[t.assigned_to] ?? null) : null }
      : { to: "limpieza" };

  return (
    <>
      <KanbanBoard<CT, CleaningStatus>
        columns={COLUMNS}
        items={tasks}
        getStatus={cardStatus}
        getVersion={cardVersion}
        setItemStatus={(t, s) => ({ ...t, status: s })}
        onMove={async (id, status) => {
          await changeCleaningStatus(id, status);
          setTasks((cur) => cur.map((t) => (t.id === id ? { ...t, status } : t)));
        }}
        onCardClick={(t) => setOpenId(t.id)}
        renderCard={(t, { dragging }) => (
          <CleaningCard
            task={t}
            dragging={dragging}
            nowMs={nowMs}
            timezone={timezone}
            voice={voiceFor(t)}
            assigneeName={t.assigned_to ? (memberNames[t.assigned_to] ?? null) : null}
            showAssignee={canEditBrief}
          />
        )}
        sortFn={(a, b) => new Date(a.scheduled_for).getTime() - new Date(b.scheduled_for).getTime()}
        xlCols={5}
      />

      <CleaningDetailDialog
        task={open}
        open={!!open}
        onOpenChange={(o) => !o && setOpenId(null)}
        currentUserId={currentUserId}
        currentUserRole={currentUserRole}
        date={open ? ymdInTz(new Date(open.scheduled_for), timezone) : ""}
        today={ymdInTz(new Date(nowMs), timezone)}
        voice={open ? voiceFor(open) : { to: "limpieza" }}
        canEditBrief={canEditBrief}
        onUpdated={(updated) =>
          setTasks((cur) =>
            cur.map((t) => (t.id === updated.id ? { ...t, ...updated, unit: t.unit } : t))
          )
        }
        onDeleted={(id) => {
          setTasks((cur) => cur.filter((t) => t.id !== id));
          setOpenId(null);
        }}
      />

      {/* FAB siempre visible — vía garantizada para crear tickets de limpieza */}
      <CleaningFormDialog units={units} canEditBrief={canEditBrief}>
        <Button
          size="lg"
          className="above-bar fixed bottom-6 right-6 z-40 h-14 rounded-full shadow-lg hover:shadow-xl gap-2 px-5"
        >
          <Plus size={18} /> Nuevo ticket
        </Button>
      </CleaningFormDialog>
    </>
  );
}

function CleaningCard({
  task,
  dragging,
  nowMs,
  timezone,
  voice,
  assigneeName,
  showAssignee,
}: {
  task: CT;
  dragging: boolean;
  nowMs: number;
  timezone: string;
  voice: BriefVoice;
  assigneeName: string | null;
  showAssignee: boolean;
}) {
  const meta = CLEANING_STATUS_META[task.status as CleaningStatus];
  const cl = (task.checklist as { item: string; done: boolean }[]) ?? [];
  const done = cl.filter((c) => c.done).length;
  const total = cl.length;

  // Día relativo en la tz del navegador (el staff opera en la misma ciudad).
  const active = task.status === "pendiente" || task.status === "en_progreso";
  const dayDiff = differenceInCalendarDays(new Date(task.scheduled_for), new Date(nowMs));
  const overdue = active && dayDiff < 0;
  const isDueToday = active && dayDiff === 0;

  return (
    <div
      className={cn(
        "relative bg-card rounded-lg border shadow-sm overflow-hidden transition-all",
        dragging
          ? "shadow-2xl rotate-1 scale-[1.02] border-primary/40"
          : "border-border hover:border-primary/40 hover:shadow-md"
      )}
    >
      <span
        className="absolute left-0 top-0 bottom-0 w-1"
        style={{ backgroundColor: meta.color }}
        aria-hidden
      />
      <div className="p-3 pl-4">
        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Building2 size={11} />
          <span className="font-mono font-medium text-foreground">{task.unit.code}</span>
          <span className="truncate">· {task.unit.name}</span>
        </div>
        <div className="mt-2">
          <span
            className={cn(
              "inline-flex items-center gap-1 text-[10px] rounded-md",
              overdue
                ? "px-1.5 py-0.5 font-medium text-red-700 dark:text-red-400 bg-red-500/10 border border-red-500/25"
                : isDueToday
                  ? "px-1.5 py-0.5 font-medium text-cyan-700 dark:text-cyan-300 bg-cyan-500/10 border border-cyan-500/25"
                  : "text-muted-foreground"
            )}
            title={overdue ? "Limpieza atrasada" : undefined}
          >
            {overdue ? <TriangleAlert size={10} /> : <Calendar size={10} />}
            {formatDayRelative(task.scheduled_for)}
            {overdue && " · Atrasada"}
          </span>
        </div>
        {active && (
          <CleaningBriefSummary
            brief={buildBrief(task, task.stays)}
            today={ymdInTz(new Date(nowMs), timezone)}
            voice={voice}
            className="mt-2.5"
          />
        )}
        {active && showAssignee && (
          <p className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
            <span className="truncate">{task.assigned_to ? (assigneeName ?? "Asignada") : "Sin asignar"}</span>
            {briefReceipt(task).state === "vista" && (
              <CheckCheck size={13} className="shrink-0 text-cyan-700 dark:text-cyan-300" aria-label="Vio la nota" />
            )}
          </p>
        )}
        {total > 0 && (
          <div className="mt-2.5">
            <div className="flex items-center justify-between text-[10px] text-muted-foreground mb-1">
              <span>Checklist</span>
              <span className="tabular-nums">{done}/{total}</span>
            </div>
            <div className="h-1 rounded-full bg-muted overflow-hidden">
              <div
                className="h-full transition-all duration-500"
                style={{ width: `${(done / total) * 100}%`, backgroundColor: meta.color }}
              />
            </div>
          </div>
        )}
        {task.cost !== null && task.cost !== undefined && (
          <div className="mt-2 pt-2 border-t border-border/50 flex items-center justify-end">
            <Badge variant="outline" className="text-[10px] tabular-nums">
              ${Number(task.cost).toLocaleString("es-AR")}
            </Badge>
          </div>
        )}
      </div>
    </div>
  );
}
