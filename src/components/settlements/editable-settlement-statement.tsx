"use client";

import { createContext, useContext, useId, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Pencil,
  Plus,
  Trash2,
  Loader2,
  History,
  Wallet,
  Info,
  Clock,
  ArrowRight,
  ArrowRightLeft,
  GripVertical,
  RefreshCw,
  AlertTriangle,
} from "lucide-react";
import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  closestCenter,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { UnitCombobox } from "@/components/ui/unit-combobox";
import { formatMoney, formatDate, formatTimeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  managementCommissionAmount,
  type CommissionBase,
} from "@/lib/finance/booking-economics";
import {
  SETTLEMENT_LINE_META,
  describeAuditChange,
  settlementNetLabel,
  settlementPaidCaption,
} from "@/lib/settlements/labels";
import {
  updateSettlementBookingRow,
  removeSettlementBookingRow,
  refreshSettlementBookingRow,
  addSettlementLine,
  updateSettlementLine,
  deleteSettlementLine,
  reorderSettlementLines,
  reorderSettlementBookings,
  reorderSettlementUnits,
  moveSettlementBookingRow,
  setSettlementExchangeRate,
} from "@/lib/actions/settlements";
import type { StatementModel } from "@/lib/settlements/statement-model";
import type { PeriodSuggestion } from "@/lib/settlements/labels";
import type { SettlementLine, SettlementAuditEntry } from "@/lib/types/database";
import { AddBookingRowDialog } from "./add-booking-row-dialog";
import {
  PeriodCycleEditor,
  UnitPeriodChip,
  type PeriodEditorUnit,
} from "./period-cycle-editor";
import { UndoRedoButtons, type UndoState } from "./undo-redo-buttons";
import { SettlementStatusMenu } from "./settlement-status-menu";
import { OwnerEarningsStrip } from "./owner-earnings-strip";

type LineType = SettlementLine["line_type"];
type Unit = { id: string; code: string; name: string };

/**
 * Monedas disponibles para asignar a una línea / reserva manual. Las que
 * difieran de la base del documento sumarán al total convirtiendo por el TC
 * que carga el usuario; mantenelo alineado con `period-batch-panel.tsx` y
 * `add-booking-row-dialog.tsx`.
 */
const LINE_CURRENCIES = ["ARS", "USD", "EUR", "USDT"] as const;

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const num = (s: string) => {
  const n = Number(String(s).replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};

/**
 * Reservas cuya fila quedó desactualizada (ref_id → motivos), calculado en el
 * server por listSettlementBookingDrift. Contexto para no pasar la prop por
 * cada bloque de unidad.
 */
const DriftContext = createContext<Record<string, string[]>>({});

function Money({ n, c, neg }: { n: number; c: string; neg?: boolean }) {
  if (!n) return <span className="text-muted-foreground">—</span>;
  return (
    <span
      className={cn(
        "tabular-nums",
        neg && "text-rose-600 dark:text-rose-400",
      )}
    >
      {neg ? "−" : ""}
      {formatMoney(n, c)}
    </span>
  );
}

/**
 * Selector "¿este cambio impacta en Caja?". Siempre visible al editar.
 *   • Pagada  + ON  → postea un asiento de ajuste por la diferencia.
 *   • Pagada  + OFF → solo visual: el documento cambia, el egreso queda intacto.
 *   • Sin pagar + ON  → se refleja en Caja al registrar el pago.
 *   • Sin pagar + OFF → solo visual: no genera ningún movimiento de Caja.
 */
function CajaImpactToggle({
  value,
  onChange,
  currency,
  delta,
  paid,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  currency: string;
  delta: number;
  paid: boolean;
}) {
  const id = useId();
  return (
    <div
      className={cn(
        "rounded-lg border p-3 flex items-start gap-3 transition-colors",
        value
          ? "bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900"
          : "bg-muted/40",
      )}
    >
      <Switch
        id={id}
        checked={value}
        onCheckedChange={onChange}
        className="mt-0.5"
      />
      <div className="space-y-0.5 min-w-0">
        <Label htmlFor={id} className="text-sm cursor-pointer">
          {value ? "Impacta en Caja" : "Solo visual"}
        </Label>
        <p className="text-xs text-muted-foreground">
          {value ? (
            paid ? (
              <>
                Genera un asiento de ajuste en Caja
                {delta !== 0 && (
                  <>
                    {" "}
                    de{" "}
                    <span className="font-medium text-foreground">
                      {delta > 0 ? "+" : "−"}
                      {formatMoney(Math.abs(delta), currency)}
                    </span>
                  </>
                )}
                .
              </>
            ) : (
              <>Se refleja en Caja al registrar el pago.</>
            )
          ) : paid ? (
            <>
              Actualiza solo el documento (PDF / planilla). No mueve Caja: el
              egreso ya pagado queda intacto.
            </>
          ) : (
            <>
              Actualiza solo el documento (PDF / planilla). No genera ningún
              movimiento de Caja.
            </>
          )}
        </p>
      </div>
    </div>
  );
}

/* ─────────────────────────── Editor de fila ─────────────────────────── */

function RowEditor({
  open,
  onOpenChange,
  settlementId,
  currency,
  paid,
  currentNet,
  row,
  units,
  currentUnitId,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  settlementId: string;
  currency: string;
  paid: boolean;
  currentNet: number;
  row: StatementModel["units"][number]["rows"][number];
  /** Todas las unidades del propietario — para el selector "Mover a otra unidad". */
  units: Unit[];
  /** Unidad actual de la reserva (la que se está editando). */
  currentUnitId: string | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const driftReasons = useContext(DriftContext)[row.ref_id ?? ""];

  const [guest, setGuest] = useState(row.guest === "—" ? "" : row.guest);
  const [checkIn, setCheckIn] = useState(row.check_in ?? "");
  const [checkOut, setCheckOut] = useState(row.check_out ?? "");
  const [nights, setNights] = useState(String(row.nights ?? 0));
  const [gross, setGross] = useState(String(row.gross));
  const [pct, setPct] = useState(
    String(
      row.commissionPct ??
        (row.gross > 0 ? round2((row.commission / row.gross) * 100) : 0),
    ),
  );
  const [commission, setCommission] = useState(String(row.commission));
  const [channel, setChannel] = useState(String(row.channelCommission));
  const [expenses, setExpenses] = useState(String(row.expenses));
  const [rowCurrency, setRowCurrency] = useState<string>(row.currency);
  const [impactCaja, setImpactCaja] = useState(true);
  const [targetUnitId, setTargetUnitId] = useState<string>(
    currentUnitId ?? "",
  );
  const unitChanged =
    !!targetUnitId && !!currentUnitId && targetUnitId !== currentUnitId;
  const currencyChanged = rowCurrency !== row.currency;
  const isForeign = rowCurrency !== currency;

  const oldNet = round2(
    row.gross - row.commission - row.channelCommission - row.expenses,
  );
  const newNet = round2(
    num(gross) - num(commission) - num(channel) - num(expenses),
  );
  const delta = round2(newNet - oldNet);
  const projected = round2(currentNet + delta);

  // La comisión se recalcula con la MISMA regla que la generación
  // (booking-economics): sobre el bruto o sobre bruto − canal según la base
  // con la que se liquidó la fila. Filas viejas (sin base en el meta) siguen
  // como siempre: sobre el bruto.
  const commissionBase = row.commissionBase ?? "gross";
  function recomputeCommission(g: number, p: number, ch: number): string {
    const channelPct = g > 0 ? (ch / g) * 100 : 0;
    const c = managementCommissionAmount({
      total: g,
      commissionPct: p,
      channelPct,
      commissionBase,
    });
    return String(c ?? 0);
  }
  function baseAmount(g: number, ch: number): number {
    return commissionBase === "net_of_channel" ? round2(g - ch) : g;
  }

  function onGross(v: string) {
    setGross(v);
    setCommission(recomputeCommission(num(v), num(pct), num(channel)));
  }
  function onPct(v: string) {
    setPct(v);
    setCommission(recomputeCommission(num(gross), num(v), num(channel)));
  }
  function onChannel(v: string) {
    setChannel(v);
    setCommission(recomputeCommission(num(gross), num(pct), num(v)));
  }
  function onCommission(v: string) {
    setCommission(v);
    const b = baseAmount(num(gross), num(channel));
    setPct(b > 0 ? String(round2((num(v) / b) * 100)) : "0");
  }

  function save() {
    if (num(gross) < 0) {
      toast.error("El bruto no puede ser negativo");
      return;
    }
    start(async () => {
      try {
        // Si la unidad cambió, mover primero — así si falla no aplicamos un
        // update parcial sobre la unidad equivocada. El move no toca totales,
        // así que el orden importa para el audit, no para la consistencia.
        if (unitChanged) {
          await moveSettlementBookingRow({
            settlement_id: settlementId,
            ref_id: row.ref_id!,
            new_unit_id: targetUnitId,
          });
        }
        const res = await updateSettlementBookingRow({
          settlement_id: settlementId,
          ref_id: row.ref_id!,
          nights: Math.max(0, Math.round(num(nights))),
          gross: round2(num(gross)),
          commission: round2(num(commission)),
          channel_commission: round2(num(channel)),
          expenses: round2(num(expenses)),
          guest_name: guest.trim() || null,
          check_in: checkIn || null,
          check_out: checkOut || null,
          currency: currencyChanged ? rowCurrency : undefined,
          impact_caja: impactCaja,
        });
        toast.success("Reserva actualizada", {
          description:
            res.adjustmentId != null
              ? `Asiento de ajuste en Caja de ${formatMoney(Math.abs(res.delta), currency)}`
              : res.visualOnly && paid
                ? "Solo visual — Caja sin cambios"
                : undefined,
        });
        onOpenChange(false);
        router.refresh();
      } catch (e) {
        toast.error("No se pudo guardar", {
          description: (e as Error).message,
        });
      }
    });
  }

  function refreshFromBooking() {
    start(async () => {
      const res = await refreshSettlementBookingRow({
        settlement_id: settlementId,
        ref_id: row.ref_id!,
        impact_caja: impactCaja,
      });
      if (!res.ok) {
        toast.error("No se pudo actualizar", { description: res.error });
        return;
      }
      toast.success("Fila actualizada con los datos de la reserva", {
        description:
          res.adjustmentId != null
            ? `Asiento de ajuste en Caja de ${formatMoney(Math.abs(res.delta), currency)}`
            : res.keptExpenses
              ? "Se mantuvieron los gastos que habías cargado."
              : undefined,
      });
      onOpenChange(false);
      router.refresh();
    });
  }

  function remove() {
    start(async () => {
      try {
        const res = await removeSettlementBookingRow({
          settlement_id: settlementId,
          ref_id: row.ref_id!,
          impact_caja: impactCaja,
        });
        toast.success("Reserva quitada de la liquidación", {
          description:
            res.adjustmentId != null
              ? `Asiento de ajuste en Caja de ${formatMoney(Math.abs(res.delta), currency)}`
              : res.visualOnly && paid
                ? "Solo visual — Caja sin cambios"
                : undefined,
        });
        onOpenChange(false);
        router.refresh();
      } catch (e) {
        toast.error("No se pudo quitar", {
          description: (e as Error).message,
        });
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Editar reserva</DialogTitle>
          <DialogDescription>
            Ajustá noches o importes (por común acuerdo). El neto se recalcula
            solo.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {row.ref_id && (
            <div
              className={cn(
                "rounded-lg border p-3 space-y-2 text-sm",
                driftReasons
                  ? "border-amber-500/40 bg-amber-500/10"
                  : "bg-muted/40",
              )}
            >
              {driftReasons ? (
                <div className="space-y-1">
                  <p className="flex items-center gap-1.5 font-medium text-amber-800 dark:text-amber-200">
                    <AlertTriangle size={14} className="shrink-0" />
                    La reserva cambió después de armar esta fila
                  </p>
                  <ul className="text-xs text-amber-900/80 dark:text-amber-100/80 list-disc pl-5">
                    {driftReasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  ¿Cambiaste la reserva (total, comisión, canal, limpieza)?
                  Traé sus datos de nuevo. Los gastos que cargaste acá se
                  mantienen.
                </p>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                disabled={pending}
                onClick={refreshFromBooking}
              >
                <RefreshCw size={13} />
                Traer datos de la reserva
              </Button>
            </div>
          )}

          <div className="space-y-1.5">
            <Label>Huésped</Label>
            <Input value={guest} onChange={(e) => setGuest(e.target.value)} />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label>Ingreso</Label>
              <Input
                type="date"
                value={checkIn}
                onChange={(e) => setCheckIn(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Egreso</Label>
              <Input
                type="date"
                value={checkOut}
                onChange={(e) => setCheckOut(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Noches</Label>
              <Input
                type="number"
                inputMode="numeric"
                value={nights}
                onChange={(e) => setNights(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label>Bruto</Label>
              <Input
                type="number"
                step="0.01"
                value={gross}
                onChange={(e) => onGross(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>% comisión</Label>
              <Input
                type="number"
                step="0.01"
                value={pct}
                onChange={(e) => onPct(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Comisión</Label>
              <Input
                type="number"
                step="0.01"
                value={commission}
                onChange={(e) => onCommission(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Comisión del canal</Label>
              <Input
                type="number"
                step="0.01"
                value={channel}
                onChange={(e) => onChannel(e.target.value)}
                placeholder="Booking / Airbnb"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Gastos (limpieza / expensas)</Label>
              <Input
                type="number"
                step="0.01"
                value={expenses}
                onChange={(e) => setExpenses(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="flex items-center gap-1.5">
              Moneda
              {isForeign && (
                <span className="text-[10px] text-muted-foreground font-normal">
                  · se convierte a {currency} con el TC del documento
                </span>
              )}
            </Label>
            <Select value={rowCurrency} onValueChange={setRowCurrency}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LINE_CURRENCIES.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                    {c === currency && (
                      <span className="ml-1 text-[10px] text-muted-foreground">
                        base
                      </span>
                    )}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {currencyChanged && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300">
                Aplicamos {rowCurrency} a todas las líneas de la reserva
                (ingreso, comisiones y gastos).
              </p>
            )}
          </div>

          {units.length > 1 && row.ref_id && (
            <div className="space-y-1.5">
              <Label className="flex items-center gap-1.5">
                <ArrowRightLeft size={12} className="text-muted-foreground" />
                Unidad
              </Label>
              <UnitCombobox
                units={units}
                value={targetUnitId}
                onChange={(id) => setTargetUnitId(id ?? "")}
                placeholder="Elegí una unidad"
              />
              {unitChanged && (
                <p className="text-[11px] text-amber-700 dark:text-amber-300">
                  La reserva se moverá al bloque de la nueva unidad.
                </p>
              )}
            </div>
          )}

          <div className="rounded-lg border bg-muted/40 p-3 space-y-1.5 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Neto de esta fila</span>
              <span className="font-semibold tabular-nums">
                {formatMoney(newNet, rowCurrency)}
              </span>
            </div>
            {isForeign && (
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>Suma al neto del documento en {currency}</span>
                <span className="tabular-nums">
                  cuando carguemos el TC {rowCurrency}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">Neto liquidación</span>
              <span className="tabular-nums flex items-center gap-1.5">
                <span className="text-muted-foreground">
                  {formatMoney(currentNet, currency)}
                </span>
                {!isForeign && !currencyChanged && (
                  <>
                    <ArrowRight size={11} className="text-muted-foreground" />
                    <span
                      className={cn(
                        "font-medium",
                        delta > 0
                          ? "text-emerald-600 dark:text-emerald-400"
                          : delta < 0
                            ? "text-rose-600 dark:text-rose-400"
                            : "",
                      )}
                    >
                      {formatMoney(projected, currency)}
                    </span>
                  </>
                )}
              </span>
            </div>
          </div>

          <CajaImpactToggle
            value={impactCaja}
            onChange={setImpactCaja}
            currency={currency}
            delta={delta}
            paid={paid}
          />
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                variant="ghost"
                className="text-rose-600 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40 gap-2"
                disabled={pending}
              >
                <Trash2 size={14} /> Quitar reserva
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>¿Quitar la reserva?</AlertDialogTitle>
                <AlertDialogDescription>
                  Se eliminan todas sus líneas de la liquidación
                  {paid &&
                    (impactCaja
                      ? " y se genera el ajuste correspondiente en Caja"
                      : " (solo visual: Caja queda intacta)")}
                  . Queda registrado en el historial.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancelar</AlertDialogCancel>
                <AlertDialogAction
                  onClick={remove}
                  className="bg-rose-600 hover:bg-rose-700"
                >
                  Quitar
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <div className="flex gap-2">
            <Button
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={pending}
            >
              Cancelar
            </Button>
            <Button onClick={save} disabled={pending} className="gap-2">
              {pending && <Loader2 size={14} className="animate-spin" />}
              Guardar
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ─────────────────────── Tipos de cambio (TC USD/EUR/…) ──────────────────
 * Aparece arriba de la planilla cuando el documento tiene líneas en otra
 * moneda distinta a la base. El usuario carga el TC y la liquidación
 * recalcula totales — si está pagada, postea el asiento de ajuste por la
 * diferencia automáticamente (vía reconcileAfterEdit). Cada input se
 * confirma con blur o Enter; no hay botón "Aplicar" por moneda para evitar
 * fricción.
 * ──────────────────────────────────────────────────────────────────────── */

function ExchangeRateBar({
  settlementId,
  baseCurrency,
  foreignCurrencies,
  exchangeRates,
  missingRates,
  editable,
}: {
  settlementId: string;
  baseCurrency: string;
  foreignCurrencies: string[];
  exchangeRates: Record<string, number>;
  missingRates: string[];
  editable: boolean;
}) {
  if (foreignCurrencies.length === 0) return null;
  const hasMissing = missingRates.length > 0;
  return (
    <div
      className={cn(
        "rounded-lg border p-3 sm:p-4 space-y-2",
        hasMissing
          ? "bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900"
          : "bg-muted/40",
      )}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="h-4 w-1 rounded-full bg-primary" />
          <h3 className="text-sm font-semibold">Tipos de cambio</h3>
        </div>
        <p className="text-[11px] text-muted-foreground">
          1 unidad de la moneda extranjera = X {baseCurrency}.
        </p>
      </div>
      {hasMissing && (
        <p className="text-[11px] text-amber-700 dark:text-amber-300">
          Cargá el TC de {missingRates.join(", ")} para que las reservas en esa
          moneda se sumen al total en {baseCurrency}.
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        {foreignCurrencies.map((cur) => (
          <ExchangeRateInput
            key={cur}
            settlementId={settlementId}
            baseCurrency={baseCurrency}
            currency={cur}
            currentRate={Number(exchangeRates[cur] ?? 0)}
            editable={editable}
          />
        ))}
      </div>
    </div>
  );
}

function ExchangeRateInput({
  settlementId,
  baseCurrency,
  currency,
  currentRate,
  editable,
}: {
  settlementId: string;
  baseCurrency: string;
  currency: string;
  currentRate: number;
  editable: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  // Edit-in-place: el value local sincroniza con el prop cuando router.refresh
  // trae un valor nuevo (otra pestaña, otra acción, etc.).
  const [draft, setDraft] = useState<string>(
    currentRate > 0 ? String(currentRate) : "",
  );
  const [prevPropRate, setPrevPropRate] = useState(currentRate);
  if (prevPropRate !== currentRate) {
    setPrevPropRate(currentRate);
    setDraft(currentRate > 0 ? String(currentRate) : "");
  }

  function commit() {
    const next = num(draft);
    if (Math.abs(next - currentRate) < 0.001) return; // sin cambios
    start(async () => {
      try {
        await setSettlementExchangeRate({
          settlement_id: settlementId,
          currency,
          rate: next,
        });
        toast.success(`TC ${currency} actualizado`);
        router.refresh();
      } catch (e) {
        toast.error("No se pudo actualizar el TC", {
          description: (e as Error).message,
        });
        setDraft(currentRate > 0 ? String(currentRate) : "");
      }
    });
  }

  return (
    <div className="flex items-center gap-2 min-w-[220px]">
      <span className="font-mono text-xs font-semibold w-10">{currency}</span>
      <span className="text-xs text-muted-foreground">→</span>
      <div className="relative flex-1">
        <Input
          type="number"
          step="0.01"
          inputMode="decimal"
          value={draft}
          placeholder="0,00"
          disabled={!editable || pending}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              (e.target as HTMLInputElement).blur();
            }
          }}
          className="h-8 pr-12 text-sm"
        />
        <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground">
          {baseCurrency}
        </span>
      </div>
      {pending && <Loader2 size={12} className="animate-spin" />}
    </div>
  );
}

/* ─────────────────────────── Sortables (DnD) ──────────────────────────
 * Tres wrappers ligeros sobre @dnd-kit/sortable:
 *   • SortableUnitBlock   → un bloque de unidad completo (Reservas)
 *   • SortableBookingRow  → una fila de reserva dentro de la tabla
 *   • SortableChargeRow   → una fila de "otros cargos"
 *
 * El handle (icono GripVertical) recibe `attributes` + `listeners` del hook;
 * el resto de la fila NO los recibe → así el click de "editar" sigue
 * funcionando sin colisionar con el drag (`activationConstraint: distance 8`).
 * ──────────────────────────────────────────────────────────────────────── */

type StatementUnit = StatementModel["units"][number];
type StatementBookingRowT = StatementUnit["rows"][number];
type StatementOtherRowT = StatementModel["otros"][number] & { key: string };

function SortableUnitBlock({
  unit,
  unitDndId,
  editable,
  currency,
  hasChannel,
  pending,
  sensors,
  reorderableBookings,
  periodSlot,
  onAddBooking,
  onRowClick,
  onRowDelete,
  onReorderRows,
}: {
  unit: StatementUnit;
  unitDndId: string;
  editable: boolean;
  currency: string;
  /** Columna "Canal" (comisión de la plataforma). Sólo si el documento la tiene. */
  hasChannel: boolean;
  pending: boolean;
  sensors: ReturnType<typeof useSensors>;
  /** true → drag entre filas de esta unidad; false → solo lectura. */
  reorderableBookings: boolean;
  /** Período del ciclo de ESTA unidad (documento por departamento, 074). */
  periodSlot?: React.ReactNode;
  onAddBooking: () => void;
  onRowClick: (b: StatementBookingRowT) => void;
  onRowDelete: (b: StatementBookingRowT) => void;
  onReorderRows: (e: DragEndEvent) => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: unitDndId,
    disabled: !editable,
  });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    position: "relative",
    zIndex: isDragging ? 30 : undefined,
  };

  const bookingDndIds = unit.rows
    .filter((r) => r.ref_id)
    .map((r) => r.ref_id as string);

  return (
    <div ref={setNodeRef} style={style} className="space-y-0">
      <div className="flex items-center gap-2 mb-2">
        {editable && (
          <button
            type="button"
            aria-label="Reordenar unidad"
            className="touch-none -ml-1 px-1 py-1 text-muted-foreground hover:text-foreground cursor-grab active:cursor-grabbing"
            {...attributes}
            {...listeners}
          >
            <GripVertical size={14} />
          </button>
        )}
        <span className="h-4 w-1 rounded-full bg-primary" />
        <h3 className="text-sm font-semibold flex-1 min-w-0 truncate">
          {unit.code}{" "}
          <span className="text-muted-foreground font-normal">
            · {unit.name}
          </span>
        </h3>
        {periodSlot}
        {editable && unit.unit_id && (
          <Button
            size="sm"
            variant="ghost"
            className="h-7 gap-1 text-xs"
            onClick={onAddBooking}
          >
            <Plus size={12} /> Agregar
          </Button>
        )}
      </div>
      <div className="rounded-lg border overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              {editable && reorderableBookings && (
                <TableHead className="h-9 w-7" aria-label="Reordenar" />
              )}
              <TableHead className="h-9">Ingreso</TableHead>
              <TableHead className="h-9">Egreso</TableHead>
              <TableHead className="h-9">Huésped</TableHead>
              <TableHead className="h-9 text-center">Noches</TableHead>
              <TableHead className="h-9 text-right">Bruto</TableHead>
              {hasChannel && (
                <TableHead className="h-9 text-right">Canal</TableHead>
              )}
              <TableHead className="h-9 text-right">Comisión</TableHead>
              <TableHead className="h-9 text-right">Gastos</TableHead>
              <TableHead className="h-9 text-right">Neto</TableHead>
              {editable && (
                <TableHead className="h-9 w-14" aria-label="Acciones" />
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={onReorderRows}
            >
              <SortableContext
                items={bookingDndIds}
                strategy={verticalListSortingStrategy}
              >
                {unit.rows.map((b) => (
                  <SortableBookingRow
                    key={b.ref_id ?? `unkn-${b.guest}-${b.check_in}`}
                    b={b}
                    editable={editable}
                    currency={currency}
                    hasChannel={hasChannel}
                    pending={pending}
                    canReorder={reorderableBookings && !!b.ref_id}
                    onRowClick={onRowClick}
                    onRowDelete={onRowDelete}
                  />
                ))}
              </SortableContext>
            </DndContext>
          </TableBody>
          <TableFooter>
            <TableRow className="bg-muted/40 font-semibold">
              <TableCell
                colSpan={editable && reorderableBookings ? 5 : 4}
                className="text-right"
              >
                Subtotal {unit.code}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatMoney(unit.subtotal.gross, currency)}
              </TableCell>
              {hasChannel && (
                <TableCell className="text-right">
                  <Money n={unit.subtotal.channelCommission} c={currency} neg />
                </TableCell>
              )}
              <TableCell className="text-right">
                <Money n={unit.subtotal.commission} c={currency} neg />
              </TableCell>
              <TableCell className="text-right">
                <Money n={unit.subtotal.expenses} c={currency} neg />
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatMoney(unit.subtotal.net, currency)}
              </TableCell>
              {editable && <TableCell className="w-14" />}
            </TableRow>
          </TableFooter>
        </Table>
      </div>
    </div>
  );
}

function SortableBookingRow({
  b,
  editable,
  currency,
  hasChannel,
  pending,
  canReorder,
  onRowClick,
  onRowDelete,
}: {
  b: StatementBookingRowT;
  editable: boolean;
  currency: string;
  hasChannel: boolean;
  pending: boolean;
  canReorder: boolean;
  onRowClick: (b: StatementBookingRowT) => void;
  onRowDelete: (b: StatementBookingRowT) => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: b.ref_id ?? `unkn-${b.guest}-${b.check_in}`,
    disabled: !canReorder,
  });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    position: "relative",
    zIndex: isDragging ? 20 : undefined,
  };
  const driftReasons = useContext(DriftContext)[b.ref_id ?? ""];
  return (
    <TableRow
      ref={setNodeRef}
      style={style}
      className={cn(
        "text-sm group/row",
        editable && b.ref_id && "cursor-pointer hover:bg-accent/40",
      )}
      onClick={
        editable && b.ref_id ? () => onRowClick(b) : undefined
      }
    >
      {editable && canReorder && (
        <TableCell
          className="w-7 p-0 align-middle"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            aria-label="Reordenar reserva"
            className="flex items-center justify-center w-7 h-9 touch-none text-muted-foreground hover:text-foreground cursor-grab active:cursor-grabbing"
            {...attributes}
            {...listeners}
          >
            <GripVertical size={13} />
          </button>
        </TableCell>
      )}
      {editable && !canReorder && (
        <TableCell className="w-7 p-0" aria-hidden />
      )}
      <TableCell className="whitespace-nowrap">
        {b.check_in ? formatDate(b.check_in) : "—"}
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {b.check_out ? formatDate(b.check_out) : "—"}
      </TableCell>
      <TableCell className="max-w-[180px] truncate">
        {b.guest}
        {b.mode === "mensual" && (
          <span className="ml-1 text-[10px] text-muted-foreground">
            mensual
          </span>
        )}
        {driftReasons && (
          <span
            className="mt-0.5 flex items-center gap-1 text-[10px] font-medium text-amber-700 dark:text-amber-300"
            title={driftReasons.join("\n")}
          >
            <AlertTriangle size={10} className="shrink-0" />
            La reserva cambió
          </span>
        )}
      </TableCell>
      <TableCell className="text-center tabular-nums">
        {b.nights ?? "—"}
      </TableCell>
      <TableCell className="text-right tabular-nums font-medium">
        {formatMoney(b.gross, b.currency)}
      </TableCell>
      {hasChannel && (
        <TableCell className="text-right">
          <Money n={b.channelCommission} c={b.currency} neg />
        </TableCell>
      )}
      <TableCell className="text-right">
        <Money n={b.commission} c={b.currency} neg />
      </TableCell>
      <TableCell className="text-right">
        <Money n={b.expenses} c={b.currency} neg />
      </TableCell>
      <TableCell className="text-right tabular-nums font-semibold">
        <div>{formatMoney(b.net, b.currency)}</div>
        {b.needsConversion && (
          <div
            className={cn(
              "text-[10px] font-normal mt-0.5",
              b.missingRate
                ? "text-rose-600 dark:text-rose-400"
                : "text-muted-foreground",
            )}
            title={
              b.missingRate
                ? `Falta cargar el TC ${b.currency} para sumar al total`
                : `Convertido a ${currency}`
            }
          >
            {b.missingRate
              ? `falta TC ${b.currency}`
              : `≈ ${formatMoney(b.netInBase, currency)}`}
          </div>
        )}
      </TableCell>
      {editable && (
        <TableCell className="w-14 p-0">
          {b.ref_id && (
            <div className="flex items-center justify-center gap-0.5 pr-1 opacity-100 sm:opacity-0 sm:group-hover/row:opacity-100 transition-opacity">
              <Pencil
                size={13}
                className="hidden sm:block text-muted-foreground"
              />
              <Button
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground hover:text-rose-600"
                aria-label="Quitar reserva"
                disabled={pending}
                onClick={(e) => {
                  e.stopPropagation();
                  onRowDelete(b);
                }}
              >
                <Trash2 size={13} />
              </Button>
            </div>
          )}
        </TableCell>
      )}
    </TableRow>
  );
}

function SortableChargeRow({
  o,
  editable,
  pending,
  currency,
  onEdit,
  onDelete,
}: {
  o: StatementOtherRowT;
  editable: boolean;
  pending: boolean;
  currency: string;
  onEdit: (o: StatementOtherRowT) => void;
  onDelete: (o: StatementOtherRowT) => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: o.id, disabled: !editable });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    position: "relative",
    zIndex: isDragging ? 20 : undefined,
  };
  const lm = SETTLEMENT_LINE_META[o.line_type];
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "flex items-center gap-3 px-4 py-2.5 text-sm group/charge bg-card",
        editable && "hover:bg-accent/30",
      )}
    >
      {editable && (
        <button
          type="button"
          aria-label="Reordenar cargo"
          className="touch-none -ml-1 px-1 text-muted-foreground hover:text-foreground cursor-grab active:cursor-grabbing"
          {...attributes}
          {...listeners}
        >
          <GripVertical size={13} />
        </button>
      )}
      <span
        className="size-1.5 rounded-full shrink-0"
        style={{ backgroundColor: lm?.color ?? "#64748b" }}
      />
      <span className="flex-1 min-w-0 truncate">
        {o.description}
        {o.unitCode && (
          <span className="ml-1.5 text-[11px] text-muted-foreground font-mono">
            {o.unitCode}
          </span>
        )}
      </span>
      <div className="flex flex-col items-end shrink-0">
        <span
          className={cn(
            "tabular-nums font-medium",
            o.sign === "+"
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-rose-600 dark:text-rose-400",
          )}
        >
          {o.sign === "+" ? "+" : "−"}
          {formatMoney(o.amount, o.currency)}
        </span>
        {o.needsConversion && (
          <span
            className={cn(
              "text-[10px] mt-0.5",
              o.missingRate
                ? "text-rose-600 dark:text-rose-400"
                : "text-muted-foreground",
            )}
            title={
              o.missingRate
                ? `Falta cargar el TC ${o.currency}`
                : `Convertido a ${currency}`
            }
          >
            {o.missingRate
              ? `falta TC ${o.currency}`
              : `≈ ${o.sign === "+" ? "+" : "−"}${formatMoney(o.amountInBase, currency)}`}
          </span>
        )}
      </div>
      {editable && (
        <div className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover/charge:opacity-100 transition-opacity">
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label="Editar cargo"
            onClick={() => onEdit(o)}
          >
            <Pencil size={13} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground hover:text-rose-600"
            aria-label="Eliminar cargo"
            disabled={pending}
            onClick={() => onDelete(o)}
          >
            <Trash2 size={13} />
          </Button>
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────── Otros cargos ─────────────────────────── */

const CHARGE_TYPES: { value: LineType; label: string }[] = [
  { value: "adjustment", label: "Ajuste" },
  { value: "owner_collected", label: "Cobrado por el propietario" },
  { value: "cleaning_charge", label: "Limpieza" },
  { value: "maintenance_charge", label: "Mantenimiento" },
  { value: "expenses_fraction", label: "Expensas / servicios" },
  { value: "commission", label: "Comisión" },
  { value: "channel_commission", label: "Comisión del canal" },
];

function ChargeDialog({
  open,
  onOpenChange,
  settlementId,
  currency,
  paid,
  units,
  initial,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  settlementId: string;
  currency: string;
  paid: boolean;
  units: Unit[];
  initial?: {
    id: string;
    description: string;
    amount: number;
    sign: "+" | "-";
    line_type: LineType;
    unitCode: string | null;
    currency: string;
  };
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [lineType, setLineType] = useState<LineType>(
    initial?.line_type ?? "adjustment",
  );
  const [sign, setSign] = useState<"+" | "-">(initial?.sign ?? "-");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [amount, setAmount] = useState(
    initial ? String(initial.amount) : "",
  );
  const [unitId, setUnitId] = useState("none");
  // Default = moneda de la línea existente cuando es edición; si es alta,
  // base del documento.
  const [chargeCurrency, setChargeCurrency] = useState<string>(
    initial?.currency ?? currency,
  );
  const [impactCaja, setImpactCaja] = useState(true);
  const isForeignCharge = chargeCurrency !== currency;
  const chargeCurrencyChanged =
    !!initial && chargeCurrency !== initial.currency;

  function submit() {
    if (description.trim().length < 2 || !(num(amount) > 0)) {
      toast.error("Completá descripción e importe (> 0)");
      return;
    }
    start(async () => {
      try {
        const payload = {
          line_type: lineType,
          description: description.trim(),
          amount: round2(num(amount)),
          sign,
          currency: chargeCurrency,
          impact_caja: impactCaja,
        };
        const res = initial
          ? await updateSettlementLine({ id: initial.id, ...payload })
          : await addSettlementLine({
              settlement_id: settlementId,
              unit_id: unitId === "none" ? null : unitId,
              ...payload,
            });
        toast.success(initial ? "Cargo actualizado" : "Cargo agregado", {
          description:
            res?.adjustmentId != null
              ? `Asiento de ajuste en Caja de ${formatMoney(Math.abs(res.delta), currency)}`
              : res?.visualOnly && paid
                ? "Solo visual — Caja sin cambios"
                : undefined,
        });
        onOpenChange(false);
        router.refresh();
      } catch (e) {
        toast.error("No se pudo guardar", {
          description: (e as Error).message,
        });
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {initial ? "Editar cargo" : "Agregar cargo / ajuste"}
          </DialogTitle>
          <DialogDescription>
            Para liquidar “unas cositas más” por común acuerdo.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Tipo</Label>
              <Select
                value={lineType}
                onValueChange={(v) => {
                  setLineType(v as LineType);
                  // Lo que cobró el propietario siempre resta (el server
                  // también lo fuerza).
                  if (v === "owner_collected") setSign("-");
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CHARGE_TYPES.map((t) => (
                    <SelectItem key={t.value} value={t.value}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Signo</Label>
              <Select
                value={sign}
                onValueChange={(v) => setSign(v as "+" | "-")}
                disabled={lineType === "owner_collected"}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="+">+ Suma al neto</SelectItem>
                  <SelectItem value="-">− Resta del neto</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Descripción</Label>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={
                lineType === "owner_collected"
                  ? "Ej: Darwin Núñez, 24 al 26/10 (directo)"
                  : "Ej: Luz, reintegro, bonificación…"
              }
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Importe</Label>
              <Input
                type="number"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Moneda</Label>
              <Select
                value={chargeCurrency}
                onValueChange={setChargeCurrency}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LINE_CURRENCIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                      {c === currency && (
                        <span className="ml-1 text-[10px] text-muted-foreground">
                          base
                        </span>
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {isForeignCharge && (
            <p className="text-[11px] text-muted-foreground">
              Se convierte a {currency} con el TC del documento. Si todavía no
              está cargado, esta línea no suma al total hasta que lo ingreses.
            </p>
          )}
          {chargeCurrencyChanged && initial && (
            <p className="text-[11px] text-amber-700 dark:text-amber-300">
              Cambiás la moneda de la línea: {initial.currency} → {chargeCurrency}.
            </p>
          )}
          {!initial && (
            <div className="space-y-1.5">
              <Label>Unidad (opcional)</Label>
              <UnitCombobox
                units={units}
                value={unitId === "none" ? "" : unitId}
                onChange={(id) => setUnitId(id ?? "none")}
                placeholder="—"
                allowEmpty
                emptyLabel="— Sin unidad"
              />
            </div>
          )}
          <CajaImpactToggle
            value={impactCaja}
            onChange={setImpactCaja}
            currency={chargeCurrency}
            paid={paid}
            delta={round2(
              (sign === "+" ? 1 : -1) * num(amount) -
                (initial
                  ? (initial.sign === "+" ? 1 : -1) * initial.amount
                  : 0),
            )}
          />
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={pending}
          >
            Cancelar
          </Button>
          <Button onClick={submit} disabled={pending} className="gap-2">
            {pending && <Loader2 size={14} className="animate-spin" />}
            Guardar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ─────────────────────────── Historial ─────────────────────────── */

function AuditSheet({
  open,
  onOpenChange,
  audit,
  currency,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  audit: SettlementAuditEntry[];
  currency: string;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-md overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Historial de cambios</SheetTitle>
          <SheetDescription>
            Quién modificó la liquidación, qué cambió y su impacto en Caja.
          </SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-6 space-y-3">
          {audit.length === 0 && (
            <p className="text-sm text-muted-foreground text-center py-10">
              Sin cambios registrados todavía.
            </p>
          )}
          {audit.map((a) => {
            const label = describeAuditChange(
              a.action,
              a.changes as Record<string, unknown> | null,
            );
            const undone = !!a.undone_at;
            return (
            <div
              key={a.id}
              className={cn(
                "rounded-lg border p-3 text-sm space-y-1.5",
                // Deshecho: sigue en el historial (es inmutable) pero atenuado
                // para que se lea de un vistazo que ya no está aplicado.
                undone && "opacity-60 border-dashed",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <Badge
                  variant="secondary"
                  className={cn("font-normal", undone && "line-through")}
                >
                  {label}
                </Badge>
                <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                  <Clock size={11} />
                  {formatTimeAgo(a.occurred_at)}
                </span>
              </div>
              <div className="text-muted-foreground">
                por <span className="text-foreground">{a.actor_name}</span>
                {undone && (
                  <span className="ml-1.5 text-[11px] italic">· deshecho</span>
                )}
              </div>
              {a.changes && typeof a.changes === "object" && (
                <ul className="text-xs text-muted-foreground space-y-0.5">
                  {Object.entries(a.changes as Record<string, unknown>)
                    // `kind` ya se muestra como badge arriba: no lo repetimos.
                    .filter(([k]) => k !== "kind")
                    .map(([k, val]) => {
                    const fromTo = val as
                      | { from?: unknown; to?: unknown }
                      | unknown;
                    const isFT =
                      fromTo &&
                      typeof fromTo === "object" &&
                      ("from" in (fromTo as object) ||
                        "to" in (fromTo as object));
                    return (
                      <li key={k}>
                        <span className="font-medium text-foreground/80">
                          {k}
                        </span>
                        {isFT ? (
                          <>
                            :{" "}
                            {String(
                              (fromTo as { from?: unknown }).from ?? "—",
                            )}{" "}
                            → {String((fromTo as { to?: unknown }).to ?? "—")}
                          </>
                        ) : (
                          <>: {String(val)}</>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {a.side_effects?.length > 0 && (
                <div className="flex flex-col gap-1 pt-1">
                  {a.side_effects.map((s, i) => (
                    <span
                      key={i}
                      className="text-[11px] inline-flex items-center gap-1.5 text-primary"
                    >
                      <Wallet size={11} /> {s}
                    </span>
                  ))}
                </div>
              )}
            </div>
            );
          })}
          <p className="text-[11px] text-muted-foreground text-center pt-2">
            Importes en {currency}.
          </p>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/* ─────────────────────────── Documento ─────────────────────────── */

export function EditableSettlementStatement({
  model,
  settlementId,
  currency,
  status,
  paid,
  units,
  audit,
  periodSuggestion = null,
  undoState,
  drift = {},
  commissionBase = "gross",
}: {
  model: StatementModel;
  settlementId: string;
  currency: string;
  status: string;
  paid: boolean;
  units: Unit[];
  audit: SettlementAuditEntry[];
  /** Continuación del ciclo de ajuste sugerida a partir del mes anterior. */
  periodSuggestion?: PeriodSuggestion | null;
  /** Qué hay para deshacer / rehacer en este documento (migración 047). */
  undoState: UndoState;
  /** Filas cuya reserva cambió después de armarlas (ref_id → motivos). */
  drift?: Record<string, string[]>;
  /** Base de la comisión de la org: con ella «Agregar reserva» calcula la comisión. */
  commissionBase?: CommissionBase;
}) {
  const c = currency;
  // Columna "Canal" sólo si el documento tiene comisión de plataforma > 0.
  const hasChannel = model.hasChannelCommission;
  const [editingRow, setEditingRow] = useState<
    StatementModel["units"][number]["rows"][number] | null
  >(null);
  const [addCharge, setAddCharge] = useState(false);
  const [addBooking, setAddBooking] = useState(false);
  const [editCharge, setEditCharge] = useState<
    | {
        id: string;
        description: string;
        amount: number;
        sign: "+" | "-";
        line_type: LineType;
        unitCode: string | null;
        currency: string;
      }
    | null
  >(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deletingCharge, setDeletingCharge] = useState<{
    id: string;
    description: string;
    signed: number;
  } | null>(null);
  const [delImpact, setDelImpact] = useState(true);
  const [deletingRow, setDeletingRow] = useState<
    StatementModel["units"][number]["rows"][number] | null
  >(null);
  const [delRowImpact, setDelRowImpact] = useState(true);
  /**
   * Unidad pre-seleccionada para el modal de "Agregar reserva":
   *   - null = botón global → el modal muestra el dropdown
   *   - "<unit_id>" = botón "+" del header de esa unidad → dropdown bloqueado
   */
  const [addBookingUnitId, setAddBookingUnitId] = useState<string | null>(
    null,
  );
  const router = useRouter();
  const [pending, start] = useTransition();

  // «Última edición» es la del documento: anotar algo al costado no lo cambia.
  const lastEdit = audit.find((a) => a.action !== "note") ?? null;
  const editable = status !== "anulada";

  // Unidades del documento con su período del ciclo (074), en el orden del
  // documento. Alimenta el editor del encabezado y el chip de cada bloque.
  const periodUnits: PeriodEditorUnit[] = model.units.flatMap((u) =>
    u.unit_id
      ? [
          {
            id: u.unit_id,
            code: u.code,
            name: u.name,
            period: u.period
              ? { index: u.period.index, cycle: u.period.cycle }
              : null,
          },
        ]
      : [],
  );

  // ── Estado local espejo del modelo, para optimistic updates del DnD.
  // Patrón "set state durante render" (igual que PmsBoard): sincroniza cuando
  // llegan nuevos props (router.refresh tras una mutación), sin useEffect.
  const [prevModelUnits, setPrevModelUnits] = useState(model.units);
  const [localUnits, setLocalUnits] = useState(model.units);
  if (prevModelUnits !== model.units) {
    setPrevModelUnits(model.units);
    setLocalUnits(model.units);
  }
  const [prevModelOtros, setPrevModelOtros] = useState(model.otros);
  const [localOtros, setLocalOtrosState] = useState(model.otros);
  if (prevModelOtros !== model.otros) {
    setPrevModelOtros(model.otros);
    setLocalOtrosState(model.otros);
  }
  // El modelo de "otros" ya trae el id real de la settlement_line.
  const otros = useMemo(
    () => localOtros.map((o, i) => ({ ...o, key: `${o.id}-${i}` })),
    [localOtros],
  );

  const unitsOrderableIds = useMemo(
    () => localUnits.filter((u) => u.unit_id).map((u) => u.unit_id as string),
    [localUnits],
  );

  // Sensor compartido para los 3 DnD contexts: necesitamos un drag intencional
  // (>=8px) para no chocar con clicks de "editar fila" / "abrir editor".
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
  );

  // ── Handlers de reorden (optimistic + revertir si falla) ──────────────────
  function handleReorderCharges(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const ids = otros.map((o) => o.id);
    const oldIndex = ids.indexOf(String(active.id));
    const newIndex = ids.indexOf(String(over.id));
    if (oldIndex < 0 || newIndex < 0) return;
    const next = arrayMove(otros, oldIndex, newIndex).map(({ ...o }) => o);
    const snapshot = localOtros;
    setLocalOtrosState(next);
    start(async () => {
      try {
        await reorderSettlementLines({
          settlement_id: settlementId,
          ordered_line_ids: next.map((o) => o.id),
        });
        router.refresh();
      } catch (err) {
        setLocalOtrosState(snapshot);
        toast.error("No se pudo reordenar", {
          description: (err as Error).message,
        });
      }
    });
  }

  function handleReorderBookingsInUnit(unitId: string, e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const unit = localUnits.find((u) => u.unit_id === unitId);
    if (!unit) return;
    const rows = unit.rows.filter((r) => r.ref_id) as Array<
      typeof unit.rows[number] & { ref_id: string }
    >;
    const ids = rows.map((r) => r.ref_id);
    const oldIndex = ids.indexOf(String(active.id));
    const newIndex = ids.indexOf(String(over.id));
    if (oldIndex < 0 || newIndex < 0) return;
    const nextRows = arrayMove(rows, oldIndex, newIndex);
    const snapshot = localUnits;
    setLocalUnits((prev) =>
      prev.map((u) =>
        u.unit_id === unitId ? { ...u, rows: nextRows } : u,
      ),
    );
    start(async () => {
      try {
        await reorderSettlementBookings({
          settlement_id: settlementId,
          unit_id: unitId,
          ordered_ref_ids: nextRows.map((r) => r.ref_id),
        });
        router.refresh();
      } catch (err) {
        setLocalUnits(snapshot);
        toast.error("No se pudo reordenar", {
          description: (err as Error).message,
        });
      }
    });
  }

  function handleReorderUnits(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const ids = localUnits.map((u) => u.unit_id ?? "__none__");
    const oldIndex = ids.indexOf(String(active.id));
    const newIndex = ids.indexOf(String(over.id));
    if (oldIndex < 0 || newIndex < 0) return;
    const next = arrayMove(localUnits, oldIndex, newIndex);
    const snapshot = localUnits;
    setLocalUnits(next);
    const orderedUnitIds = next
      .filter((u) => u.unit_id)
      .map((u) => u.unit_id as string);
    start(async () => {
      try {
        await reorderSettlementUnits({
          settlement_id: settlementId,
          ordered_unit_ids: orderedUnitIds,
        });
        router.refresh();
      } catch (err) {
        setLocalUnits(snapshot);
        toast.error("No se pudo reordenar las unidades", {
          description: (err as Error).message,
        });
      }
    });
  }

  function confirmRemoveCharge() {
    if (!deletingCharge) return;
    const { id } = deletingCharge;
    start(async () => {
      try {
        const res = await deleteSettlementLine(id, delImpact);
        toast.success("Cargo eliminado", {
          description:
            res?.adjustmentId != null
              ? `Asiento de ajuste en Caja de ${formatMoney(Math.abs(res.delta), c)}`
              : res?.visualOnly && paid
                ? "Solo visual — Caja sin cambios"
                : undefined,
        });
        setDeletingCharge(null);
        router.refresh();
      } catch (e) {
        toast.error("No se pudo eliminar", {
          description: (e as Error).message,
        });
      }
    });
  }

  function confirmRemoveRow() {
    const r = deletingRow;
    if (!r?.ref_id) return;
    start(async () => {
      try {
        const res = await removeSettlementBookingRow({
          settlement_id: settlementId,
          ref_id: r.ref_id!,
          impact_caja: delRowImpact,
        });
        toast.success("Reserva quitada de la liquidación", {
          description:
            res.adjustmentId != null
              ? `Asiento de ajuste en Caja de ${formatMoney(Math.abs(res.delta), c)}`
              : res.visualOnly && paid
                ? "Solo visual — Caja sin cambios"
                : undefined,
        });
        setDeletingRow(null);
        router.refresh();
      } catch (e) {
        toast.error("No se pudo quitar", {
          description: (e as Error).message,
        });
      }
    });
  }

  return (
    <DriftContext.Provider value={drift}>
    <Card className="overflow-hidden p-0 gap-0">
      {/* Header */}
      <div className="brand-gradient text-white px-5 sm:px-7 py-5 relative overflow-hidden">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,oklch(1_0_0/0.12),transparent_60%)]" />
        <div className="relative flex items-start justify-between gap-4 flex-wrap">
          <div>
            <div className="text-[11px] uppercase tracking-[0.14em] opacity-80">
              Estado de liquidación
            </div>
            <div className="text-lg sm:text-xl font-bold mt-1 font-mono">
              {model.number}
            </div>
          </div>
          <div className="text-right">
            <div className="text-base sm:text-lg font-semibold">
              {model.periodLabel}
            </div>
            <div className="flex items-center justify-end gap-1.5 flex-wrap mt-1">
              {model.periodBadgeLabel && (
                <span
                  className="inline-flex items-center text-[11px] font-semibold px-2 py-0.5 rounded-full"
                  style={{ backgroundColor: "oklch(1 0 0 / 0.22)" }}
                >
                  {model.periodBadgeLabel}
                </span>
              )}
              <SettlementStatusMenu
                settlementId={settlementId}
                status={status}
                paid={paid}
              />
            </div>
          </div>
        </div>
        <div className="relative mt-4 flex items-center justify-between gap-3 flex-wrap">
          <div className="text-[11px] text-white/75 flex items-center gap-1.5">
            {lastEdit ? (
              <>
                <Clock size={12} />
                Última edición por{" "}
                <span className="font-medium text-white">
                  {lastEdit.actor_name}
                </span>{" "}
                · {formatTimeAgo(lastEdit.occurred_at)}
              </>
            ) : (
              <>
                <Info size={12} /> Editá tocando una fila o un cargo
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            {editable && (
              <UndoRedoButtons
                settlementId={settlementId}
                state={undoState}
                paid={paid}
                // `pending` cubre cualquier otra mutación del documento en
                // curso: sin esto, Ctrl+Z podía dispararse en el medio.
                disabled={pending}
              />
            )}
            <Button
              size="sm"
              variant="secondary"
              className="h-7 gap-1.5 bg-white/15 hover:bg-white/25 text-white border-0"
              onClick={() => setHistoryOpen(true)}
            >
              <History size={13} /> Historial
              {audit.length > 0 && (
                <span className="ml-0.5 text-[10px] opacity-80">
                  ({audit.length})
                </span>
              )}
            </Button>
          </div>
        </div>
      </div>

      {/* Datos — "Período" es editable en el lugar (ciclo de ajuste IPC) */}
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-border">
        <DataCell label="Propietario">
          <div className="text-sm font-medium mt-0.5 truncate">
            {model.owner.full_name}
          </div>
        </DataCell>
        <DataCell label="Período">
          <PeriodCycleEditor
            settlementId={settlementId}
            periodLabel={model.periodLabel}
            mode={model.periodMode}
            periodIndex={model.periodIndex}
            periodCycle={model.periodCycle}
            periodNote={model.periodNote}
            units={periodUnits}
            suggestion={periodSuggestion}
            editable={editable}
          />
        </DataCell>
        <DataCell label="Moneda">
          <div className="text-sm font-medium mt-0.5 truncate">
            {model.currency}
          </div>
        </DataCell>
        <DataCell label="Generada">
          <div className="text-sm font-medium mt-0.5 truncate">
            {formatDate(model.generated_at, "dd/MM/yyyy HH:mm")}
          </div>
        </DataCell>
      </dl>

      {/* KPIs — con "Canal" son 5; en angosto el neto ocupa la última fila. */}
      <div
        className={cn(
          "grid grid-cols-2 gap-px bg-border border-y",
          hasChannel ? "sm:grid-cols-5" : "sm:grid-cols-4",
        )}
      >
        <Kpi label="Bruto" value={formatMoney(model.totals.gross, c)} />
        {hasChannel && (
          <Kpi
            label="Canal"
            value={`−${formatMoney(model.totals.channelCommission, c)}`}
          />
        )}
        <Kpi
          label="Comisión"
          value={`−${formatMoney(model.totals.commission, c)}`}
        />
        <Kpi
          label="Gastos"
          value={`−${formatMoney(model.totals.deductions, c)}`}
        />
        <div
          className={cn(
            "bg-primary/5 px-4 py-4",
            hasChannel && "col-span-2 sm:col-span-1",
          )}
        >
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
            {settlementNetLabel(model.totals.net, model.status)}
          </div>
          <div
            className={cn(
              "text-xl font-bold mt-1 tabular-nums",
              model.totals.net >= 0
                ? "text-emerald-600 dark:text-emerald-400"
                : model.status === "pagada"
                  ? "text-foreground" // ya cobrada: nadie le debe a nadie
                  : "text-rose-600 dark:text-rose-400",
            )}
          >
            {formatMoney(Math.abs(model.totals.net), c)}
          </div>
          {model.status === "pagada" && (
            <div className="text-[11px] text-muted-foreground mt-0.5">
              {settlementPaidCaption(
                model.paid_at,
                (d) => formatDate(d, "dd/MM/yyyy"),
                model.totals.net < 0,
              )}{" "}
              {formatMoney(0, c)}
            </div>
          )}
        </div>
      </div>
      <OwnerEarningsStrip totals={model.totals} currency={c} status={model.status} />

      {/* Banner contexto Caja */}
      {editable && (
        <div
          className={cn(
            "flex items-start gap-2.5 px-4 sm:px-6 py-2.5 text-xs border-b",
            paid
              ? "bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200"
              : "bg-muted/40 text-muted-foreground",
          )}
        >
          <Wallet size={14} className="mt-0.5 shrink-0" />
          <span>
            {paid ? (
              <>
                Liquidación <strong>pagada</strong>. En cada cambio elegís si{" "}
                <strong>impacta en Caja</strong> (postea un asiento de ajuste
                por la diferencia, sin reescribir el egreso original) o es{" "}
                <strong>solo visual</strong>. Todo queda en el historial a tu
                nombre.
              </>
            ) : (
              <>
                Tocá una fila o un cargo para editar. En cada cambio elegís si{" "}
                <strong>impacta en Caja</strong> o es <strong>solo visual</strong>;
                todo queda en el historial.
              </>
            )}
          </span>
        </div>
      )}

      {/* Planilla */}
      <div className="p-4 sm:p-6 space-y-6">
        <ExchangeRateBar
          settlementId={settlementId}
          baseCurrency={c}
          foreignCurrencies={model.foreignCurrencies}
          exchangeRates={model.exchangeRates}
          missingRates={model.missingRates}
          editable={editable}
        />

        {editable && (
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="h-4 w-1 rounded-full bg-primary" />
              <h3 className="text-sm font-semibold">Reservas</h3>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1.5"
              onClick={() => {
                setAddBookingUnitId(null);
                setAddBooking(true);
              }}
            >
              <Plus size={13} /> Agregar reserva
            </Button>
          </div>
        )}
        {localUnits.length === 0 && (
          <p className="text-xs text-muted-foreground rounded-lg border border-dashed py-4 text-center">
            Sin reservas en este período. Usá “Agregar reserva” para cargar una
            a mano.
          </p>
        )}

        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleReorderUnits}
        >
          <SortableContext
            items={unitsOrderableIds}
            strategy={verticalListSortingStrategy}
          >
            <div className="space-y-6">
              {localUnits.map((u) => (
                <SortableUnitBlock
                  key={u.unit_id ?? `__none__-${u.code}`}
                  unit={u}
                  unitDndId={u.unit_id ?? "__none__"}
                  editable={editable}
                  currency={c}
                  hasChannel={hasChannel}
                  pending={pending}
                  sensors={sensors}
                  reorderableBookings={editable && !!u.unit_id}
                  periodSlot={
                    // Sólo por departamento: con un período para todo el
                    // documento el bloque no repite lo que dice el encabezado.
                    model.periodMode === "per_unit" && u.unit_id ? (
                      <UnitPeriodChip
                        settlementId={settlementId}
                        unit={
                          periodUnits.find((p) => p.id === u.unit_id) ?? {
                            id: u.unit_id,
                            code: u.code,
                            name: u.name,
                            period: null,
                          }
                        }
                        units={periodUnits}
                        periodNote={model.periodNote}
                        editable={editable}
                      />
                    ) : null
                  }
                  onAddBooking={() => {
                    if (u.unit_id) {
                      setAddBookingUnitId(u.unit_id);
                      setAddBooking(true);
                    }
                  }}
                  onRowClick={(b) => setEditingRow(b)}
                  onRowDelete={(b) => {
                    setDelRowImpact(true);
                    setDeletingRow(b);
                  }}
                  onReorderRows={(e) => {
                    if (u.unit_id) handleReorderBookingsInUnit(u.unit_id, e);
                  }}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>

        {/* Otros cargos */}
        <div>
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-2">
              <span className="h-4 w-1 rounded-full bg-primary" />
              <h3 className="text-sm font-semibold">Otros cargos</h3>
            </div>
            {editable && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 gap-1.5"
                onClick={() => setAddCharge(true)}
              >
                <Plus size={13} /> Agregar cargo
              </Button>
            )}
          </div>
          {otros.length === 0 ? (
            <p className="text-xs text-muted-foreground rounded-lg border border-dashed py-4 text-center">
              Sin otros cargos. Usá “Agregar cargo” para sumar luz, reintegros
              o ajustes por común acuerdo.
            </p>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleReorderCharges}
            >
              <SortableContext
                items={otros.map((o) => o.id)}
                strategy={verticalListSortingStrategy}
              >
                <div className="rounded-lg border divide-y overflow-hidden">
                  {otros.map((o) => (
                    <SortableChargeRow
                      key={o.key}
                      o={o}
                      editable={editable}
                      pending={pending}
                      currency={c}
                      onEdit={(row) =>
                        setEditCharge({
                          id: row.id,
                          description: row.description,
                          amount: row.amount,
                          sign: row.sign,
                          line_type: row.line_type,
                          unitCode: row.unitCode,
                          currency: row.currency,
                        })
                      }
                      onDelete={(row) => {
                        setDelImpact(true);
                        setDeletingCharge({
                          id: row.id,
                          description: row.description,
                          signed: (row.sign === "+" ? 1 : -1) * row.amount,
                        });
                      }}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          )}
        </div>

        {/* Pagar a */}
        {(model.owner.bank_name ||
          model.owner.cbu ||
          model.owner.alias_cbu) && (
          <div className="rounded-lg bg-muted/40 border p-4">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-2">
              Pagar a
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
              <div>
                <div className="text-xs text-muted-foreground">Banco</div>
                <div className="font-medium">
                  {model.owner.bank_name ?? "—"}
                </div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">CBU</div>
                <div className="font-mono text-xs break-all select-all">
                  {model.owner.cbu ?? "—"}
                </div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Alias</div>
                <div className="font-mono select-all">
                  {model.owner.alias_cbu ?? "—"}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {editingRow && (
        <RowEditor
          open={!!editingRow}
          onOpenChange={(o) => !o && setEditingRow(null)}
          settlementId={settlementId}
          currency={c}
          paid={paid}
          currentNet={model.totals.net}
          row={editingRow}
          units={units}
          currentUnitId={
            // Buscamos en qué bloque de unidad vive la reserva editada.
            // Usamos localUnits para reflejar reordenamientos sin esperar
            // un router.refresh.
            localUnits.find((u) =>
              u.rows.some((r) => r.ref_id === editingRow.ref_id),
            )?.unit_id ?? null
          }
        />
      )}
      <ChargeDialog
        open={addCharge}
        onOpenChange={setAddCharge}
        settlementId={settlementId}
        currency={c}
        paid={paid}
        units={units}
      />
      <AddBookingRowDialog
        open={addBooking}
        onOpenChange={(o) => {
          setAddBooking(o);
          if (!o) setAddBookingUnitId(null);
        }}
        settlementId={settlementId}
        currency={c}
        units={units}
        currentNet={model.totals.net}
        lockedUnitId={addBookingUnitId ?? undefined}
        commissionBase={commissionBase}
      />
      {editCharge && (
        <ChargeDialog
          open={!!editCharge}
          onOpenChange={(o) => !o && setEditCharge(null)}
          settlementId={settlementId}
          currency={c}
          paid={paid}
          units={units}
          initial={editCharge}
        />
      )}
      <AuditSheet
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        audit={audit}
        currency={c}
      />

      <AlertDialog
        open={!!deletingCharge}
        onOpenChange={(o) => !o && setDeletingCharge(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar el cargo?</AlertDialogTitle>
            <AlertDialogDescription>
              “{deletingCharge?.description}”. Queda registrado en el
              historial.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <CajaImpactToggle
            value={delImpact}
            onChange={setDelImpact}
            currency={c}
            paid={paid}
            delta={deletingCharge ? round2(-deletingCharge.signed) : 0}
          />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>
              Cancelar
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmRemoveCharge}
              disabled={pending}
              className="bg-rose-600 hover:bg-rose-700"
            >
              Eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={!!deletingRow}
        onOpenChange={(o) => !o && setDeletingRow(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Quitar la reserva?</AlertDialogTitle>
            <AlertDialogDescription>
              {deletingRow && deletingRow.guest !== "—"
                ? `“${deletingRow.guest}”`
                : "Esta reserva"}
              {deletingRow?.check_in && deletingRow?.check_out
                ? ` · ${formatDate(deletingRow.check_in)} → ${formatDate(deletingRow.check_out)}`
                : ""}
              . Se eliminan todas sus líneas de la liquidación y no se le cobra
              en este período. Queda registrado en el historial.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <CajaImpactToggle
            value={delRowImpact}
            onChange={setDelRowImpact}
            currency={c}
            paid={paid}
            delta={deletingRow ? round2(-deletingRow.net) : 0}
          />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>
              Cancelar
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmRemoveRow}
              disabled={pending}
              className="bg-rose-600 hover:bg-rose-700"
            >
              Quitar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
    </DriftContext.Provider>
  );
}

/** Celda del bloque "Datos" del encabezado. `children` para que "Período"
 *  pueda alojar el editor interactivo sin romper la grilla. */
function DataCell({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-card px-4 py-3 min-w-0">
      <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">
        {label}
      </dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-card px-4 py-4">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className="text-base sm:text-lg font-semibold mt-1 tabular-nums truncate">
        {value}
      </div>
    </div>
  );
}
