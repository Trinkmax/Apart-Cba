import { redirect } from "next/navigation";
import { HandCoins } from "lucide-react";
import { getCurrentOrg } from "@/lib/actions/org";
import { getDebtsOverview } from "@/lib/actions/cash-control";
import { can } from "@/lib/permissions";
import { LiveRefresh } from "@/components/realtime/live-refresh";
import { DebtsView } from "@/components/cash/control/debts-view";

export default async function DeudasPage() {
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "cash", "view")) redirect("/dashboard");
  // Va con el módulo Administración (encendido por organización desde /superadmin).
  if (!organization.admin_enabled) redirect("/dashboard/caja");
  const data = await getDebtsOverview();

  return (
    <div className="page-x page-y mx-auto max-w-[1100px] space-y-5">
      <LiveRefresh tables={["cash_movements", "bookings"]} label="movimiento" labelPlural="movimientos" throttleMs={5_000} />
      <header>
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight sm:text-2xl">
          <HandCoins className="size-5 text-primary" /> Deudas
        </h1>
        <p className="mt-0.5 text-sm text-muted-foreground">Lo que te deben y lo que debés, en un solo lugar: lo que el sistema ya sabe y lo que anotás vos.</p>
      </header>
      <DebtsView data={data} />
    </div>
  );
}
