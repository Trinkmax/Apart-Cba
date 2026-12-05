"use client";

import { useMemo, useState, useTransition } from "react";
import { Loader2, Wallet, Plus, Trash2, Check, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { registerSettlementPayment } from "@/lib/actions/settlements";
import { toastActionFailure } from "@/lib/action-failure";
import { SETTLEMENT_PAYMENT_NOTES_MAX } from "@/lib/settlements/payment-input";
import { formatMoney, parseAmountInput } from "@/lib/format";
import { todayYmdInTz, zonedTimeToUtc } from "@/lib/dates";
import { cn } from "@/lib/utils";
import type { CashAccount } from "@/lib/types/database";
import { SettlementNoteReminder } from "./settlement-note";

type Split = { key: string; account_id: string; amount: string };

let splitSeq = 0;
function newSplit(amount = ""): Split {
  splitSeq += 1;
  return { key: `s${splitSeq}`, account_id: "", amount };
}

function round2(n: number) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function RecordPaymentDialog({
  settlementId,
  currency,
  netPayable,
  accounts,
  children,
}: {
  settlementId: string;
  currency: string;
  netPayable: number;
  accounts: CashAccount[];
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const router = useRouter();

  const eligible = useMemo(
    () => accounts.filter((a) => a.currency === currency && a.active),
    [accounts, currency],
  );
  const net = round2(Number(netPayable));
  // Neto negativo: el propietario cobró él y le paga la diferencia a la
  // administración. Mismo diálogo, al revés: ingresos en vez de egresos.
  const collect = net < 0;
  const target = round2(Math.abs(net));
  const what = collect ? "el cobro" : "el pago";

  const [splits, setSplits] = useState<Split[]>([
    { ...newSplit(target > 0 ? target.toFixed(2) : ""), account_id: "" },
  ]);
  const [paidAt, setPaidAt] = useState(todayYmdInTz());
  const [notes, setNotes] = useState("");

  const total = round2(
    splits.reduce((s, r) => s + (parseAmountInput(r.amount) ?? 0), 0),
  );
  const remaining = round2(target - total);
  const sumBalanced = target > 0 && Math.abs(remaining) < 0.01;
  // Toda línea con importe > 0 debe tener cuenta elegida (si no, el verde de
  // "cuadra" sería engañoso). El botón se habilita solo si además cuadra.
  const positiveRows = splits.filter((s) => (parseAmountInput(s.amount) ?? 0) > 0);
  const allPositiveHaveAccount = positiveRows.every((s) => s.account_id);
  const balanced = sumBalanced && positiveRows.length > 0 && allPositiveHaveAccount;

  function reset() {
    setSplits([{ ...newSplit(target > 0 ? target.toFixed(2) : ""), account_id: "" }]);
    setPaidAt(todayYmdInTz());
    setNotes("");
  }

  function updateSplit(key: string, patch: Partial<Split>) {
    setSplits((prev) => prev.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  }

  function addSplit() {
    // La nueva fila arranca con el resto pendiente (si es positivo).
    setSplits((prev) => [
      ...prev,
      newSplit(remaining > 0.005 ? remaining.toFixed(2) : ""),
    ]);
  }

  function removeSplit(key: string) {
    setSplits((prev) => (prev.length <= 1 ? prev : prev.filter((s) => s.key !== key)));
  }

  function submit() {
    // Un importe ilegible ("1.2.3") suma 0 y su línea se filtra abajo: si el
    // resto cuadra, el pago salía sin esa cuenta y nadie se enteraba.
    if (splits.some((s) => s.amount.trim() !== "" && parseAmountInput(s.amount) === null)) {
      toast.error("Hay un importe que no se entiende", {
        description: "Escribilo como 150.000 o 150000,50.",
      });
      return;
    }
    const rows = splits
      .map((s) => ({ account_id: s.account_id, amount: parseAmountInput(s.amount) ?? 0 }))
      .filter((s) => s.account_id && s.amount > 0);
    if (rows.length === 0) {
      toast.error("Cargá al menos una cuenta con importe");
      return;
    }
    if (splits.some((s) => (parseAmountInput(s.amount) ?? 0) > 0 && !s.account_id)) {
      toast.error("Elegí la cuenta de cada línea");
      return;
    }
    if (!sumBalanced) {
      toast.error("La suma no coincide con el neto", {
        description:
          remaining > 0
            ? `Faltan ${formatMoney(remaining, currency)}`
            : `Te pasaste ${formatMoney(Math.abs(remaining), currency)}`,
      });
      return;
    }
    start(async () => {
      try {
        const res = await registerSettlementPayment({
          settlement_id: settlementId,
          splits: rows,
          paid_at: paidAt ? zonedTimeToUtc(paidAt, "12:00").toISOString() : undefined,
          notes: notes.trim() || undefined,
        });
        if (!res.ok) {
          toast.error(`No se pudo registrar ${what}`, { description: res.error });
          return;
        }
        const mov = collect ? "ingreso" : "egreso";
        toast.success(collect ? "Cobro registrado" : "Pago registrado", {
          description:
            rows.length > 1
              ? `Se crearon ${rows.length} ${mov}s en Caja y la liquidación quedó saldada.`
              : `Se creó el ${mov} en Caja y la liquidación quedó saldada.`,
        });
        setOpen(false);
        router.refresh();
      } catch (e) {
        // Sin respuesta no sabemos si llegó a registrarse. Reintentar no
        // duplica (el servidor rechaza un segundo pago), pero conviene mirar.
        toastActionFailure(e, `No se pudo registrar ${what}`, {
          retry:
            "Revisá la conexión. Antes de reintentar, recargá la página y fijate si la liquidación quedó pagada.",
        });
      }
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) reset();
      }}
    >
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Wallet size={18} className="text-primary" />{" "}
            {collect ? "Registrar cobro" : "Registrar pago"}
          </DialogTitle>
          <DialogDescription>
            {collect
              ? "El propietario cobró él y te paga la diferencia. Crea un ingreso en Caja por cada cuenta y deja la liquidación saldada."
              : "Crea un egreso en Caja por cada cuenta y marca la liquidación como pagada."}
          </DialogDescription>
        </DialogHeader>

        <SettlementNoteReminder settlementId={settlementId} />

        {eligible.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4">
            No hay cuentas de Caja activas en {currency}. Creá una en Caja antes
            de registrar {what}.
          </p>
        ) : (
          <div className="space-y-4 mt-1">
            {/* Neto objetivo */}
            <div className="flex items-center justify-between rounded-lg border bg-muted/40 px-3 py-2">
              <span className="text-xs uppercase tracking-wider text-muted-foreground">
                {collect ? "Te paga el propietario" : "Neto a pagar"}
              </span>
              <span className="font-semibold tabular-nums">
                {formatMoney(target, currency)}
              </span>
            </div>

            {/* Líneas de cuentas */}
            <div className="space-y-2">
              {splits.map((s, idx) => (
                <div key={s.key} className="flex items-end gap-2">
                  <div className="flex-1 min-w-0 space-y-1">
                    {idx === 0 && (
                      <Label className="text-[10px] text-muted-foreground">Cuenta</Label>
                    )}
                    <Select
                      value={s.account_id}
                      onValueChange={(v) => updateSplit(s.key, { account_id: v })}
                    >
                      <SelectTrigger className="h-9">
                        <SelectValue placeholder="Elegir cuenta…" />
                      </SelectTrigger>
                      <SelectContent>
                        {eligible.map((a) => (
                          <SelectItem key={a.id} value={a.id}>
                            {a.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="w-28 space-y-1">
                    {idx === 0 && (
                      <Label className="text-[10px] text-muted-foreground">
                        Importe
                      </Label>
                    )}
                    <Input
                      type="text"
                      inputMode="decimal"
                      value={s.amount}
                      onChange={(e) => updateSplit(s.key, { amount: e.target.value })}
                      placeholder="0,00"
                      className="h-9 tabular-nums"
                    />
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 shrink-0 text-muted-foreground hover:text-rose-600"
                    disabled={splits.length <= 1}
                    onClick={() => removeSplit(s.key)}
                    aria-label="Quitar cuenta"
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={addSplit}
                className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline"
              >
                <Plus size={13} /> Agregar cuenta
              </button>
              <div
                className={cn(
                  "inline-flex items-center gap-1.5 text-xs tabular-nums",
                  balanced
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-amber-600 dark:text-amber-400",
                )}
              >
                {balanced ? <Check size={13} /> : <AlertTriangle size={13} />}
                {balanced ? (
                  <span>Total {formatMoney(total, currency)}</span>
                ) : !sumBalanced ? (
                  remaining > 0 ? (
                    <span>Faltan {formatMoney(remaining, currency)}</span>
                  ) : (
                    <span>Excede {formatMoney(Math.abs(remaining), currency)}</span>
                  )
                ) : (
                  <span>Elegí la cuenta de cada línea</span>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Fecha</Label>
              <Input
                type="date"
                value={paidAt}
                onChange={(e) => setPaidAt(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Nota (opcional)</Label>
              <Textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                maxLength={SETTLEMENT_PAYMENT_NOTES_MAX}
                placeholder="Referencia de la transferencia…"
              />
              {/* El navegador corta al tope sin avisar (p. ej. al pegar un
                  comprobante entero): el contador aparece cerca del tope y
                  muestra cuándo se llegó. */}
              {notes.length >= SETTLEMENT_PAYMENT_NOTES_MAX - 50 && (
                <p className="text-right text-[11px] tabular-nums text-muted-foreground">
                  {notes.length}/{SETTLEMENT_PAYMENT_NOTES_MAX}
                </p>
              )}
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancelar
          </Button>
          <Button
            onClick={submit}
            disabled={pending || eligible.length === 0 || !balanced}
            className="gap-2 bg-emerald-600 hover:bg-emerald-700"
          >
            {pending ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Wallet size={14} />
            )}
            {collect ? "Registrar cobro" : "Registrar pago"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
