import { redirect } from "next/navigation";
import { ClipboardCheck } from "lucide-react";
import { getCurrentOrg } from "@/lib/actions/org";
import { getCashControl } from "@/lib/actions/cash-control";
import { can } from "@/lib/permissions";
import { LiveRefresh } from "@/components/realtime/live-refresh";
import { ArqueoView } from "@/components/cash/control/arqueo-view";

export default async function ArqueoPage() {
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "cash", "view")) redirect("/dashboard");
  // Va con el módulo Administración (encendido por organización desde /superadmin).
  if (!organization.admin_enabled) redirect("/dashboard/caja");
  const control = await getCashControl();

  return (
    <div className="page-x page-y mx-auto max-w-[1100px] space-y-5">
      <LiveRefresh tables={["cash_movements"]} label="movimiento" labelPlural="movimientos" throttleMs={5_000} />
      <header>
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight sm:text-2xl">
          <ClipboardCheck className="size-5 text-primary" /> Arqueo
        </h1>
        <p className="mt-0.5 text-sm text-muted-foreground">Contá lo que hay en cada cuenta y compará con lo que dice el sistema. Si no coincide, lo ajustás en un paso.</p>
      </header>
      {control.accounts.length === 0 ? (
        <p className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">Todavía no hay cuentas en Caja. Creá la primera desde Caja.</p>
      ) : (
        <ArqueoView control={control} />
      )}
    </div>
  );
}
