"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Building2, Plus, Trash2, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { setupAdminModule } from "@/lib/actions/admin";
import { toastActionFailure } from "@/lib/action-failure";
import { holderColor } from "@/lib/admin/holders";
import { ACCOUNT_TYPE_LABEL } from "@/lib/admin/labels";
import type { EntityKind } from "@/lib/admin/types";

type Holder = { key: string; name: string; kind: EntityKind };
type Account = { id: string; name: string; type: string; currency: string };

const NONE = "__none__";

/**
 * El primer paso del módulo: quiénes manejan la plata y de quién es cada
 * cuenta. Llega con una propuesta armada a partir de los nombres de las
 * cuentas; la persona corrige y confirma. De paso se crean los rubros de gasto.
 */
export function SetupWizard({
  accounts,
  initialHolders,
  initialAssignment,
  categoryCount,
}: {
  accounts: Account[];
  initialHolders: Holder[];
  initialAssignment: Record<string, string>;
  categoryCount: number;
}) {
  const router = useRouter();
  const [holders, setHolders] = React.useState<Holder[]>(initialHolders);
  const [assignment, setAssignment] = React.useState<Record<string, string>>(initialAssignment);
  const [pending, startTransition] = React.useTransition();
  const seq = React.useRef(0);

  const update = (key: string, patch: Partial<Holder>) => setHolders((hs) => hs.map((h) => (h.key === key ? { ...h, ...patch } : h)));
  const remove = (key: string) => {
    setHolders((hs) => hs.filter((h) => h.key !== key));
    setAssignment((a) => Object.fromEntries(Object.entries(a).filter(([, v]) => v !== key)));
  };
  const add = (kind: EntityKind) => {
    seq.current += 1;
    setHolders((hs) => [...hs, { key: `nuevo-${seq.current}`, name: "", kind }]);
  };

  const unassigned = accounts.filter((a) => !assignment[a.id]).length;
  const submit = () => {
    const named = holders.filter((h) => h.name.trim());
    if (named.length === 0) {
      toast.error("Cargá al menos un titular (la sociedad o una persona).");
      return;
    }
    startTransition(async () => {
      try {
        const r = await setupAdminModule({
          holders: named.map((h) => ({
            name: h.name.trim(),
            kind: h.kind,
            accountIds: accounts.filter((a) => assignment[a.id] === h.key).map((a) => a.id),
          })),
        });
        if (!r.ok) {
          toast.error(r.error);
          return;
        }
        toast.success("Listo: ya podés cargar gastos y comprobantes.");
        router.refresh();
      } catch (e) {
        toastActionFailure(e, "No se pudo guardar");
      }
    });
  };

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border bg-card p-4 sm:p-5">
        <h2 className="text-[15px] font-semibold tracking-tight">1 · ¿Quiénes manejan la plata del negocio?</h2>
        <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-muted-foreground">
          La sociedad y cada persona que tiene una cuenta donde entra o sale plata del negocio. Lo armé mirando cómo se llaman tus cuentas: corregí lo que haga falta.
        </p>
        <ul className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {holders.map((h, i) => (
            <li key={h.key} className="flex items-center gap-2 rounded-xl border bg-background p-2">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full text-white" style={{ backgroundColor: holderColor(i) }}>
                {h.kind === "sociedad" ? <Building2 size={16} /> : <UserRound size={16} />}
              </span>
              <Input value={h.name} onChange={(e) => update(h.key, { name: e.target.value })} placeholder={h.kind === "sociedad" ? "Nombre de la sociedad" : "Nombre"} className="h-9 min-w-0 flex-1" maxLength={80} aria-label="Nombre del titular" />
              <button
                type="button"
                onClick={() => update(h.key, { kind: h.kind === "sociedad" ? "persona" : "sociedad" })}
                className="shrink-0 rounded-full border px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                title="Cambiar entre sociedad y persona"
              >
                {h.kind === "sociedad" ? "Sociedad" : "Persona"}
              </button>
              <button type="button" onClick={() => remove(h.key)} className="shrink-0 rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-rose-600" aria-label={`Quitar ${h.name || "titular"}`}>
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => add("persona")}>
            <Plus size={14} /> Persona
          </Button>
          <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => add("sociedad")}>
            <Plus size={14} /> Sociedad
          </Button>
        </div>
      </section>

      <section className="rounded-2xl border bg-card p-4 sm:p-5">
        <h2 className="text-[15px] font-semibold tracking-tight">2 · ¿De quién es cada cuenta?</h2>
        <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-muted-foreground">
          Así vas a ver cuánta plata del negocio está a nombre de la sociedad y cuánta en cuentas personales. Las que no sepas, dejalas sin titular y las completás después.
        </p>
        <ul className="mt-4 divide-y rounded-xl border">
          {accounts.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-[13.5px] font-medium">{a.name}</p>
                <p className="text-[11.5px] text-muted-foreground">
                  {ACCOUNT_TYPE_LABEL[a.type] ?? a.type} · {a.currency}
                </p>
              </div>
              <Select value={assignment[a.id] ?? NONE} onValueChange={(v) => setAssignment((s) => ({ ...s, [a.id]: v === NONE ? "" : v }))}>
                <SelectTrigger className={cn("h-9 w-[11.5rem] shrink-0", !assignment[a.id] && "text-muted-foreground")} aria-label={`Titular de ${a.name}`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Sin titular</SelectItem>
                  {holders
                    .filter((h) => h.name.trim())
                    .map((h) => (
                      <SelectItem key={h.key} value={h.key}>
                        {h.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </li>
          ))}
        </ul>
      </section>

      <div className="sticky-above-bar flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-card p-4">
        <p className="text-[13px] text-muted-foreground">
          Se van a crear <strong className="text-foreground">{categoryCount} rubros de gasto</strong> para ordenar todo (los podés cambiar después)
          {unassigned > 0 ? ` · ${unassigned} ${unassigned === 1 ? "cuenta queda" : "cuentas quedan"} sin titular` : ""}.
        </p>
        <Button onClick={submit} disabled={pending} className="gap-2 bg-indigo-600 text-white hover:bg-indigo-700">
          {pending ? "Guardando…" : "Dejar lista la Administración"}
        </Button>
      </div>
    </div>
  );
}
