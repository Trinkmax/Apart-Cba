"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createDebt } from "@/lib/actions/cash-control";
import { PARTY_LABEL, type DebtDirection, type DebtPartyKind } from "@/lib/cash/control";
import { parseAmountInput } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AmountInput } from "./amount-input";

const KINDS: DebtPartyKind[] = ["propietario", "proveedor", "socio", "empleado", "huesped", "otro"];

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Cargar algo que se debe: quién, cuánto, por qué y para cuándo. Nada más. */
export function DebtFormDialog({
  owners,
  currencies,
  initialDirection = "cobrar",
  onClose,
}: {
  owners: Array<{ id: string; full_name: string }>;
  currencies: string[];
  initialDirection?: DebtDirection;
  onClose: () => void;
}) {
  const router = useRouter();
  const [direction, setDirection] = React.useState<DebtDirection>(initialDirection);
  const [kind, setKind] = React.useState<DebtPartyKind>("propietario");
  const [ownerId, setOwnerId] = React.useState<string | null>(null);
  const [ownerQuery, setOwnerQuery] = React.useState("");
  const [name, setName] = React.useState("");
  const [text, setText] = React.useState("");
  const [currency, setCurrency] = React.useState(currencies[0] ?? "ARS");
  const [description, setDescription] = React.useState("");
  const [dueOn, setDueOn] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  const amount = parseAmountInput(text);
  const owner = owners.find((o) => o.id === ownerId) ?? null;
  const matches = React.useMemo(() => {
    const q = fold(ownerQuery.trim());
    const list = q ? owners.filter((o) => fold(o.full_name).includes(q)) : owners;
    return list.slice(0, 6);
  }, [owners, ownerQuery]);
  const who = kind === "propietario" ? owner?.full_name ?? "" : name.trim();
  const ok = Boolean(who) && amount !== null && amount > 0;

  const submit = async () => {
    if (!ok || amount === null) return;
    setSaving(true);
    try {
      const r = await createDebt({
        direction,
        party_kind: kind,
        owner_id: kind === "propietario" ? ownerId : null,
        party_name: kind === "propietario" ? null : name.trim(),
        amount,
        currency,
        description: description.trim() || null,
        due_on: dueOn || null,
      });
      if (!r.ok) return void toast.error(r.error);
      toast.success(direction === "cobrar" ? `Anotado: ${who} te debe.` : `Anotado: le debés a ${who}.`);
      router.refresh();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>Anotar una deuda</DialogTitle>
            <DialogDescription>Para que no se olvide: aparece en Deudas hasta que se cobre o se pague.</DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1" role="radiogroup" aria-label="¿Quién le debe a quién?">
            {(["cobrar", "pagar"] as const).map((d) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={direction === d}
                onClick={() => setDirection(d)}
                className={cn(
                  "rounded-lg py-2 text-sm font-medium transition-colors",
                  direction === d ? (d === "cobrar" ? "bg-background text-emerald-700 shadow-sm dark:text-emerald-300" : "bg-background text-rose-700 shadow-sm dark:text-rose-300") : "text-muted-foreground",
                )}
              >
                {d === "cobrar" ? "Me deben" : "Debo"}
              </button>
            ))}
          </div>

          <div className="space-y-1.5">
            <Label>{direction === "cobrar" ? "¿Quién te debe?" : "¿A quién le debés?"}</Label>
            <div className="flex flex-wrap gap-1.5">
              {KINDS.map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKind(k)}
                  aria-pressed={kind === k}
                  className={cn("rounded-full border px-3 py-1 text-xs transition-colors", kind === k ? "border-foreground/40 bg-muted font-medium" : "text-muted-foreground hover:bg-muted/40")}
                >
                  {PARTY_LABEL[k]}
                </button>
              ))}
            </div>
            {kind === "propietario" ? (
              owner ? (
                <div className="flex items-center justify-between rounded-lg border bg-muted/30 px-3 py-2 text-sm">
                  <span className="font-medium">{owner.full_name}</span>
                  <button type="button" className="text-xs text-muted-foreground underline underline-offset-2" onClick={() => setOwnerId(null)}>
                    Cambiar
                  </button>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div className="relative">
                    <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                    <Input value={ownerQuery} onChange={(e) => setOwnerQuery(e.target.value)} placeholder="Buscar propietario" className="pl-8" aria-label="Buscar propietario" />
                  </div>
                  <ul className="grid gap-1">
                    {matches.map((o) => (
                      <li key={o.id}>
                        <button type="button" onClick={() => setOwnerId(o.id)} className="w-full truncate rounded-md px-3 py-1.5 text-left text-sm hover:bg-muted">
                          {o.full_name}
                        </button>
                      </li>
                    ))}
                    {!matches.length ? <li className="px-3 py-1.5 text-xs text-muted-foreground">No hay propietarios con ese nombre.</li> : null}
                  </ul>
                </div>
              )
            ) : (
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={160} placeholder={kind === "proveedor" ? "Ej.: Lavadero Sur" : kind === "socio" ? "Ej.: Mauri" : "Nombre"} aria-label="Nombre" />
            )}
          </div>

          <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-2">
            <div className="space-y-1.5">
              <Label htmlFor="debt-amount">¿Cuánto?</Label>
              <AmountInput id="debt-amount" value={text} onChange={setText} currency={currency} invalid={Boolean(text.trim()) && amount === null} placeholder="0" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="debt-currency">Moneda</Label>
              <select id="debt-currency" value={currency} onChange={(e) => setCurrency(e.target.value)} className="h-10 w-full rounded-lg border bg-background px-2 text-sm">
                {currencies.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="debt-desc">¿Por qué? (opcional)</Label>
            <Input id="debt-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} placeholder="Ej.: diferencia de la liquidación de octubre" />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="debt-due">¿Para cuándo? (opcional)</Label>
            <Input id="debt-due" type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} className="w-44" />
          </div>

          <Button type="submit" disabled={!ok || saving} className="w-full gap-2">
            {saving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
            Anotar
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
