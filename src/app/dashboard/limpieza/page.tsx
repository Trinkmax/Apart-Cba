import { Plus, Sparkles } from "lucide-react";
import { listCleaningTasks, listCleaningTasksWithStays } from "@/lib/actions/cleaning";
import { listTeamFirstNames } from "@/lib/actions/cleaning-brief";
import { DEFAULT_ORG_TIMEZONE } from "@/lib/dates";
import { isAdminLevel } from "@/lib/permissions";
import { listUnitsEnriched } from "@/lib/actions/units";
import { getCurrentOrg } from "@/lib/actions/org";
import { requireSession } from "@/lib/actions/auth";
import { Button } from "@/components/ui/button";
import { CleaningBoard } from "@/components/cleaning/cleaning-board";
import { CleaningFormDialog } from "@/components/cleaning/cleaning-form-dialog";
import { HistoryToggle } from "@/components/shared/history-toggle";
import {
  WeeklyHistoryTable,
  type HistoryRow,
} from "@/components/shared/weekly-history-table";
import { CLEANING_STATUS_META } from "@/lib/constants";
import type { CleaningTask, CleaningStatus, UnitRef } from "@/lib/types/database";

type CT = CleaningTask & { unit: UnitRef };

export default async function LimpiezaPage({
  searchParams,
}: {
  searchParams: Promise<{ historial?: string }>;
}) {
  const { historial } = await searchParams;
  const showArchived = historial === "1";

  const [session, { organization, role }, active, archived, units, memberNames] = await Promise.all([
    requireSession(),
    getCurrentOrg(),
    showArchived ? Promise.resolve([]) : listCleaningTasksWithStays(),
    showArchived ? (listCleaningTasks({ showArchived }) as Promise<CT[]>) : Promise.resolve([]),
    listUnitsEnriched(),
    listTeamFirstNames(),
  ]);
  const tasks: CT[] = showArchived ? archived : active;

  const pendientes = tasks.filter((t) => t.status === "pendiente").length;
  const unitsLite = units.map((u) => ({
    id: u.id,
    code: u.code,
    name: u.name,
    address: u.address,
    neighborhood: u.neighborhood,
    tower: u.tower,
    floor: u.floor,
    apartment: u.apartment,
    internal_extra: u.internal_extra,
  }));

  const historyRows: HistoryRow[] = showArchived
    ? tasks.map((t) => {
        const meta = CLEANING_STATUS_META[t.status as CleaningStatus];
        return {
          id: t.id,
          title: `${t.unit.code || "—"} · ${t.unit.name || ""}`.trim(),
          subtitle: t.notes ?? null,
          statusLabel: meta?.label ?? t.status,
          statusColor: meta?.color ?? "#64748b",
          archivedAt: t.archived_at!,
          primaryDate: t.scheduled_for,
        };
      })
    : [];

  return (
    <div className="page-x page-y space-y-4 sm:space-y-5 md:space-y-6 max-w-[1600px] mx-auto">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight flex items-center gap-2">
            <Sparkles className="size-5 text-cyan-500" />
            Limpieza {showArchived ? <span className="text-muted-foreground font-normal">· Historial</span> : null}
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5 sm:mt-1">
            {showArchived ? (
              <>
                {tasks.length} tareas archivadas
                <span className="hidden sm:inline"> · finalizadas en semanas anteriores</span>
              </>
            ) : (
              <>
                {tasks.length} tareas · {pendientes} pendientes
                <span className="hidden sm:inline">
                  {" "}
                  · arrastrá las cards entre columnas para cambiar el estado
                </span>
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <HistoryToggle basePath="/dashboard/limpieza" active={showArchived} />
          {!showArchived && (
            <CleaningFormDialog units={unitsLite} canEditBrief={isAdminLevel(role)}>
              <Button className="gap-2">
                <Plus size={16} /> Nueva tarea
              </Button>
            </CleaningFormDialog>
          )}
        </div>
      </div>

      {showArchived ? (
        <WeeklyHistoryTable
          rows={historyRows}
          emptyHint="Todavía no hay tareas de limpieza archivadas."
        />
      ) : (
        <CleaningBoard
          organizationId={organization.id}
          initialTasks={active}
          units={unitsLite}
          currentUserId={session.userId}
          currentUserRole={role}
          timezone={organization.timezone || DEFAULT_ORG_TIMEZONE}
          memberNames={memberNames}
        />
      )}
    </div>
  );
}
