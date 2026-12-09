"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Loader2, Lock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { toastActionFailure } from "@/lib/action-failure";
import { grantFinanceAccess, revokeFinanceAccess } from "@/lib/actions/admin-finance";

export type TeamMember = { userId: string; name: string; role: string; hasAccess: boolean; isYou: boolean };

const ROLE: Record<string, string> = { admin: "Administración", recepcion: "Recepción", mantenimiento: "Mantenimiento", limpieza: "Limpieza" };

/** Quién ve Finanzas: por persona. Sólo lo cambia un administrador que ya tiene acceso. */
export function FinanceAccessDialog({ team, canEdit }: { team: TeamMember[]; canEdit: boolean }) {
  const router = useRouter();
  const [rows, setRows] = React.useState(team);
  const [busy, setBusy] = React.useState<string | null>(null);
  const count = rows.filter((r) => r.hasAccess).length;

  const toggle = async (m: TeamMember, on: boolean) => {
    setBusy(m.userId);
    try {
      const r = on ? await grantFinanceAccess(m.userId) : await revokeFinanceAccess(m.userId);
      if (!r.ok) return void toast.error(r.error);
      setRows((prev) => prev.map((x) => (x.userId === m.userId ? { ...x, hasAccess: on } : x)));
      toast.success(on ? `${m.name} ya ve Finanzas.` : `${m.name} ya no ve Finanzas.`);
      router.refresh();
    } catch (e) {
      toastActionFailure(e, "No se pudo cambiar el acceso");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="h-9 gap-1.5 rounded-full">
          <Lock size={14} /> {count === 1 ? "La ve 1 persona" : `La ven ${count} personas`}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Quién ve Finanzas</DialogTitle>
          <DialogDescription>El resultado del mes, los gastos fijos y los sueldos los ven sólo las personas marcadas. Los gastos y las etiquetas los sigue viendo todo el equipo que carga.</DialogDescription>
        </DialogHeader>
        <ul className="divide-y">
          {rows.map((m) => (
            <li key={m.userId} className="flex items-center justify-between gap-3 py-2.5">
              <span className="min-w-0">
                <span className="block truncate text-[13.5px] font-medium">
                  {m.name}
                  {m.isYou ? <span className="font-normal text-muted-foreground"> (vos)</span> : null}
                </span>
                <span className="block text-[11.5px] text-muted-foreground">{ROLE[m.role] ?? m.role}</span>
              </span>
              <span className="flex items-center gap-2">
                {busy === m.userId ? <Loader2 size={14} className="animate-spin text-muted-foreground" /> : null}
                <Switch checked={m.hasAccess} disabled={!canEdit || busy !== null || (m.hasAccess && count <= 1)} onCheckedChange={(v) => void toggle(m, v)} aria-label={`Acceso de ${m.name} a Finanzas`} />
              </span>
            </li>
          ))}
        </ul>
        {!canEdit ? <p className="text-[12px] text-muted-foreground">El acceso lo cambia un administrador con acceso a Finanzas.</p> : null}
      </DialogContent>
    </Dialog>
  );
}
