import { Sparkles } from "lucide-react";
import { getSession } from "@/lib/actions/auth";
import { getCurrentOrg } from "@/lib/actions/org";
import { listCleaningTasksWithStays } from "@/lib/actions/cleaning";
import { MobileCleaningList } from "@/components/cleaning/mobile-cleaning-list";
import { LiveRefresh } from "@/components/realtime/live-refresh";
import { DEFAULT_ORG_TIMEZONE } from "@/lib/dates";

export default async function MobileLimpiezaPage() {
  const session = await getSession();
  if (!session) return null;
  const { organization, role } = await getCurrentOrg();
  const assigned = await listCleaningTasksWithStays({ assignedTo: session.userId });
  const mine = assigned.filter((c) =>
    ["pendiente", "en_progreso", "completada"].includes(c.status)
  );

  return (
    <div className="p-4 space-y-4">
      <LiveRefresh tables={["cleaning_tasks"]} assigneeScoped label="limpieza" labelPlural="limpiezas" />
      <div className="flex items-center gap-2 mb-2">
        <Sparkles className="size-5 text-cyan-500" />
        <h1 className="text-xl font-semibold">Limpieza</h1>
      </div>
      <MobileCleaningList
        tasks={mine}
        currentUserId={session.userId}
        currentUserRole={role}
        timezone={organization.timezone || DEFAULT_ORG_TIMEZONE}
      />
    </div>
  );
}
