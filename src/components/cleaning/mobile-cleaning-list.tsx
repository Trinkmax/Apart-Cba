"use client";

import { useEffect, useId, useState, useTransition } from "react";
import {
  Clock, Sparkles, CheckCircle2, ChevronDown, BadgeCheck,
} from "lucide-react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { UnitAccessInfo } from "@/components/units/unit-access-info";
import { UnitTipsInline } from "@/components/unit-tips/unit-tips-inline";
import { differenceInCalendarDays } from "date-fns";
import {
  changeCleaningStatus,
  updateCleaningChecklist,
  type CleaningTaskWithStays,
} from "@/lib/actions/cleaning";
import { briefReceipt, buildBrief } from "@/lib/cleaning/brief";
import { CLEANING_STATUS_META } from "@/lib/constants";
import { ymdInTz } from "@/lib/dates";
import { formatDayRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { UserRole } from "@/lib/types/database";
import { CleaningBriefView } from "./cleaning-brief-view";
import { useBriefSeen } from "./use-brief-seen";

type ChecklistItem = { item: string; done: boolean; note?: string };

export function MobileCleaningList({
  tasks,
  currentUserId,
  currentUserRole,
  timezone,
}: {
  tasks: CleaningTaskWithStays[];
  currentUserId: string;
  currentUserRole: UserRole;
  timezone: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [expanded, setExpanded] = useState<string | null>(tasks[0]?.id ?? null);

  // Tick por minuto para que "Hoy/Mañana/Atrasada" cruce la medianoche bien.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  function start(id: string) {
    startTransition(async () => {
      await changeCleaningStatus(id, "en_progreso");
      toast.success("Iniciaste la tarea");
      router.refresh();
    });
  }
  function complete(id: string) {
    startTransition(async () => {
      await changeCleaningStatus(id, "completada");
      toast.success("Completada — esperando verificación");
      router.refresh();
    });
  }

  function toggleItem(taskId: string, itemIdx: number, current: ChecklistItem[]) {
    const next = [...current];
    next[itemIdx] = { ...next[itemIdx], done: !next[itemIdx].done };
    startTransition(async () => {
      await updateCleaningChecklist(taskId, next);
      router.refresh();
    });
  }

  if (tasks.length === 0) {
    return (
      <Card className="p-12 text-center border-dashed">
        <Sparkles className="size-10 mx-auto text-muted-foreground/40 mb-3" />
        <p className="text-sm font-medium">¡Todo al día!</p>
        <p className="text-xs text-muted-foreground mt-1">Sin tareas asignadas</p>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      {tasks.map((t) => (
        <TaskCard
          key={t.id}
          task={t}
          nowMs={nowMs}
          timezone={timezone}
          isOpen={expanded === t.id}
          isPending={isPending}
          currentUserId={currentUserId}
          currentUserRole={currentUserRole}
          onToggle={() => setExpanded(expanded === t.id ? null : t.id)}
          onStart={() => start(t.id)}
          onComplete={() => complete(t.id)}
          onToggleItem={(idx, list) => toggleItem(t.id, idx, list)}
        />
      ))}
    </div>
  );
}

function TaskCard({
  task: t,
  nowMs,
  timezone,
  isOpen,
  isPending,
  currentUserId,
  currentUserRole,
  onToggle,
  onStart,
  onComplete,
  onToggleItem,
}: {
  task: CleaningTaskWithStays;
  nowMs: number;
  timezone: string;
  isOpen: boolean;
  isPending: boolean;
  currentUserId: string;
  currentUserRole: UserRole;
  onToggle: () => void;
  onStart: () => void;
  onComplete: () => void;
  onToggleItem: (idx: number, list: ChecklistItem[]) => void;
}) {
  const panelId = useId();
  const meta = CLEANING_STATUS_META[t.status];
  const checklist = (t.checklist as ChecklistItem[]) ?? [];
  const done = checklist.filter((i) => i.done).length;
  const total = checklist.length;
  const active = t.status === "pendiente" || t.status === "en_progreso";
  const dayDiff = differenceInCalendarDays(new Date(t.scheduled_for), new Date(nowMs));
  const overdue = active && dayDiff < 0;
  const isDueToday = active && dayDiff === 0;

  const unseen = active && t.assigned_to === currentUserId && briefReceipt(t).state === "sin_ver";
  const briefRef = useBriefSeen<HTMLDivElement>(t.id, unseen);
  // «Nota nueva» se queda mientras se mira: marcarla vista refresca la pantalla, y
  // el cartel no puede desaparecer en la cara de quien la está leyendo.
  const [freshVersion, setFreshVersion] = useState<string | null>(
    unseen ? (t.brief_updated_at ?? "") : null,
  );
  if (unseen && freshVersion !== (t.brief_updated_at ?? "")) setFreshVersion(t.brief_updated_at ?? "");
  const isFresh = active && freshVersion !== null && freshVersion === (t.brief_updated_at ?? "");

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        aria-controls={panelId}
        className="w-full px-4 pb-3 pt-4 text-left transition-colors hover:bg-accent/30"
      >
        <span className="flex items-start justify-between gap-3">
          <span className="min-w-0 flex-1">
            <span className="block text-lg font-semibold leading-tight">
              <span className="font-mono">{t.unit.code}</span>{" "}
              <span className="font-medium text-muted-foreground">{t.unit.name}</span>
            </span>
            <span
              className={cn(
                "mt-1 flex items-center gap-1.5 text-sm",
                overdue
                  ? "font-medium text-red-700 dark:text-red-400"
                  : isDueToday
                    ? "font-medium text-cyan-800 dark:text-cyan-300"
                    : "text-muted-foreground",
              )}
              suppressHydrationWarning
            >
              <Clock size={13} aria-hidden />
              {formatDayRelative(t.scheduled_for)}
              {overdue && " · Atrasada"}
            </span>
          </span>
          <span className="flex shrink-0 flex-col items-end gap-1.5">
            <Badge
              className="gap-1 text-xs font-normal"
              style={{ color: meta.color, backgroundColor: meta.color + "15", borderColor: meta.color + "30" }}
            >
              {meta.label}
            </Badge>
            {isFresh && (
              <span className="rounded-full bg-amber-400 px-2 py-0.5 text-xs font-semibold text-amber-950">
                Nota nueva
              </span>
            )}
          </span>
        </span>
      </button>

      {active && (
        <div ref={briefRef} className="px-4 pb-4 pt-1">
          <CleaningBriefView
            brief={buildBrief(t, t.stays)}
            date={ymdInTz(new Date(t.scheduled_for), timezone)}
            today={ymdInTz(new Date(nowMs), timezone)}
            voice={{ to: "limpieza" }}
          />
        </div>
      )}

      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        aria-controls={panelId}
        className="flex min-h-11 w-full items-center gap-3 border-t px-4 text-left text-sm text-muted-foreground transition-colors hover:bg-accent/30"
      >
        {total > 0 ? (
          <>
            <span className="shrink-0 tabular-nums">
              Checklist {done}/{total}
            </span>
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden>
              <span
                className="block h-full bg-cyan-600 transition-[width] duration-500"
                style={{ width: `${(done / total) * 100}%` }}
              />
            </span>
          </>
        ) : (
          <span className="flex-1">Dirección y consejos</span>
        )}
        <ChevronDown
          size={18}
          aria-hidden
          className={cn("shrink-0 transition-transform duration-200", isOpen && "rotate-180")}
        />
      </button>

      {isOpen && (
        <div id={panelId} className="border-t p-4 space-y-3 bg-muted/20 animate-fade-up">
          <UnitAccessInfo unit={t.unit} />

          {checklist.length > 0 && (
            <div className="space-y-2">
              {checklist.map((item, idx) => (
                <label
                  key={idx}
                  className={cn(
                    "flex items-center gap-3 p-2 rounded-lg cursor-pointer hover:bg-accent/30 transition-colors",
                    item.done && "opacity-50 line-through"
                  )}
                >
                  <Checkbox
                    checked={item.done}
                    onCheckedChange={() => onToggleItem(idx, checklist)}
                    disabled={isPending || t.status === "verificada"}
                  />
                  <span className="text-sm flex-1">{item.item}</span>
                </label>
              ))}
            </div>
          )}

          <UnitTipsInline
            unit={t.unit}
            currentUserId={currentUserId}
            currentUserRole={currentUserRole}
            defaultOpen={t.status === "pendiente" || (total > 0 && done >= Math.ceil(total / 2))}
          />

          <div className="flex gap-2 pt-2">
            {t.status === "pendiente" && (
              <Button onClick={onStart} disabled={isPending} className="flex-1 gap-2 bg-blue-600 text-white hover:bg-blue-700">
                <Sparkles size={14} /> Iniciar
              </Button>
            )}
            {t.status === "en_progreso" && (
              <Button onClick={onComplete} disabled={isPending} className="flex-1 gap-2 bg-cyan-700 text-white hover:bg-cyan-800">
                <CheckCircle2 size={14} /> Marcar completada
              </Button>
            )}
            {t.status === "completada" && (
              <div className="flex-1 text-center text-xs text-muted-foreground py-2">
                <BadgeCheck className="inline size-4 text-cyan-500 mr-1" />
                Esperando verificación
              </div>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
