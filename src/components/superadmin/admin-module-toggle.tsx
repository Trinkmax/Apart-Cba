"use client";

import * as React from "react";
import { Landmark } from "lucide-react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { setOrgAdminEnabled } from "@/lib/actions/admin";

/** Encender el módulo Administración (gastos, comprobantes, ARCA, Mercado Pago) para una organización. Sólo superadmin. */
export function AdminModuleToggle({ orgId, enabled }: { orgId: string; enabled: boolean }) {
  const [on, setOn] = React.useState(enabled);
  const [pending, startTransition] = React.useTransition();
  return (
    <label className="mt-2 flex items-center gap-2 rounded-xl bg-indigo-50 px-2.5 py-2 text-[12.5px] dark:bg-indigo-950/40">
      <span className="flex size-6 items-center justify-center rounded-lg bg-indigo-600 text-white">
        <Landmark size={13} />
      </span>
      <span className="flex-1 font-medium text-indigo-950 dark:text-indigo-100">Administración</span>
      <Switch
        checked={on}
        disabled={pending}
        onCheckedChange={(next) => {
          setOn(next);
          startTransition(async () => {
            const r = await setOrgAdminEnabled(orgId, next);
            if (!r.ok) {
              setOn(!next);
              toast.error(r.error);
            } else toast.success(next ? "Administración encendida para esta organización." : "Administración apagada.");
          });
        }}
        aria-label="Administración para esta organización"
      />
    </label>
  );
}
