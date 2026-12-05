"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Sparkles, Loader2, ChevronRight, Search } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
  generateSettlement,
  generateSettlementsForPeriod,
} from "@/lib/actions/settlements";
import {
  MONTHS,
  SETTLEMENT_STATUS_META,
  describeSettlementPeriod,
  formatPeriod,
} from "@/lib/settlements/labels";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { todayYmdInTz } from "@/lib/dates";
import { isPeriodUnfinished, lastClosedPeriod } from "@/lib/settlements/period-guard";
import { noteMatches } from "@/lib/settlements/notes";
import { PeriodRevertButton } from "./period-revert-button";
import { SettlementNoteButton, SettlementNoteIcon, useSettlementNotes } from "./settlement-note";

type PeriodSettlement = {
  id: string;
  status: string;
  net_payable: number;
  currency: string;
  /** Período del ciclo de ajuste por IPC (migración 046). */
  period_index?: number | null;
  period_cycle?: number | null;
  /** Período por departamento (migración 074). */
  unit_periods?: unknown;
};

type Row = {
  owner: { id: string; full_name: string };
  units: number;
  settlements: PeriodSettlement[];
};

const CURRENCIES = ["ARS", "USD", "EUR", "USDT"];

export function PeriodBatchPanel({
  year,
  month,
  currency,
  rows,
  canCreate,
  canDelete,
}: {
  year: number;
  month: number;
  /** Filtro de vista: "all" o una moneda. */
  currency: string;
  rows: Row[];
  canCreate: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const notes = useSettlementNotes();
  const [pending, start] = useTransition();
  // Qué fila disparó la generación en curso (null = "Generar todas"): el
  // spinner va en ese botón; todos quedan deshabilitados mientras corre.
  const [generatingOwnerId, setGeneratingOwnerId] = useState<string | null>(null);
  // Transición dedicada a los cambios de período: mantiene la tabla actual
  // visible (sin flash del skeleton) mientras el server trae los datos nuevos.
  const [navPending, startNav] = useTransition();
  const [query, setQuery] = useState("");
  const nowYear = new Date().getFullYear();
  const [confirmUnfinished, setConfirmUnfinished] = useState(false);
  const today = todayYmdInTz();
  const periodLabel = formatPeriod(year, month);
  const closedPeriod = lastClosedPeriod(today);
  const closedLabel = formatPeriod(closedPeriod.year, closedPeriod.month);
  const hasSettlements = rows.some((r) => r.settlements.some((s) => s.status !== "anulada"));

  function navigate(next: { year?: number; month?: number; currency?: string }) {
    const y = next.year ?? year;
    const m = next.month ?? month;
    const c = next.currency ?? currency;
    startNav(() => {
      router.push(
        `/dashboard/liquidaciones?tab=periodo&year=${y}&month=${m}&currency=${c}`,
      );
    });
  }

  /**
   * Generar un mes que no terminó es casi siempre un error, y dos veces fue el
   * mes equivocado de toda la organización: se pregunta antes, ofreciendo el que
   * cerró. Fuera de esto sigue siendo un clic.
   */
  function requestGenerateAll() {
    if (isPeriodUnfinished({ year, month }, todayYmdInTz())) setConfirmUnfinished(true);
    else generateAll();
  }

  function generateAll() {
    setGeneratingOwnerId(null);
    start(async () => {
      try {
        const res = await generateSettlementsForPeriod(year, month);
        const okRows = res.filter((r) => r.ok);
        const ok = okRows.length;
        // Un propietario sin reservas en el mes NO se saltea: se le genera
        // igual una liquidación en cero (que se puede completar a mano).
        // Sólo se saltean los que no tienen unidades o ya tienen la del mes
        // cerrada (revisada / enviada / pagada). Se nombran: un "1 salteada" a
        // secas no dice a quién le falta asignar la unidad.
        const skippedRows = res.filter((r) => !r.ok);
        const skipped = skippedRows.length;
        const empty = okRows.filter((r) => (r.lines ?? 0) === 0).length;
        const parts = [
          skipped > 0 &&
            `${skipped} salteada${skipped === 1 ? "" : "s"}: ${skippedRows
              .slice(0, 3)
              .map((r) => `${r.owner_name.trim()} (${r.skipped ?? "error"})`)
              .join(", ")}${skipped > 3 ? ` y ${skipped - 3} más` : ""}`,
          empty > 0 &&
            `${empty} en cero (sin reservas con check-out en el mes)`,
        ].filter(Boolean);
        toast.success(
          `${ok} ${ok === 1 ? "liquidación generada" : "liquidaciones generadas"}`,
          {
            description:
              parts.length > 0 ? `${parts.join(" · ")}.` : "Todas al día.",
          },
        );
        router.refresh();
      } catch (e) {
        toast.error("Error", { description: (e as Error).message });
      }
    });
  }

  /**
   * Genera la liquidación de UN propietario desde su fila "Sin generar". Sin
   * esto la única salida en esta vista era "Generar todas", que rehace los
   * borradores de todo el período para completar uno solo.
   */
  function generateForOwner(owner: { id: string; full_name: string }) {
    setGeneratingOwnerId(owner.id);
    start(async () => {
      try {
        const result = await generateSettlement(owner.id, year, month);
        if (!result.ok) {
          toast.error("No se pudo generar la liquidación", {
            description: result.message,
          });
          return;
        }
        toast.success(`Liquidación de ${owner.full_name.trim()} generada`, {
          description:
            result.lines.length === 0
              ? `Sin reservas, mantenimientos ni gastos para liquidar en ${formatPeriod(year, month)}.`
              : `${result.lines.length} líneas · neto: ${formatMoney(Number(result.settlement.net_payable), "ARS")}`,
        });
        router.push(`/dashboard/liquidaciones/${result.settlement.id}`);
      } catch (e) {
        toast.error("Error", { description: (e as Error).message });
      }
    });
  }

  // Una fila por liquidación; los propietarios sin ninguna se muestran una vez.
  type DisplayRow = {
    owner: { id: string; full_name: string };
    units: number;
    st: PeriodSettlement | null;
  };
  const display: DisplayRow[] = [];
  for (const r of rows) {
    if (r.settlements.length === 0) {
      display.push({ owner: r.owner, units: r.units, st: null });
    } else {
      for (const st of r.settlements) {
        display.push({ owner: r.owner, units: r.units, st });
      }
    }
  }
  const scoped =
    currency === "all"
      ? display
      : display.filter((d) => !d.st || d.st.currency === currency);
  // El buscador es un "encontrar", no un filtro de alcance: afina las filas
  // visibles por nombre de propietario, pero los totales de abajo siguen
  // reflejando el período completo (según la moneda elegida).
  const q = query.trim().toLowerCase();
  const visible = q
    ? scoped.filter(
        (d) =>
          d.owner.full_name.toLowerCase().includes(q) ||
          (d.st !== null && noteMatches(notes?.[d.st.id], q)),
      )
    : scoped;

  // Totales por moneda (no se pueden sumar monedas distintas).
  const totalsByCcy = new Map<string, { count: number; sum: number }>();
  for (const d of scoped) {
    if (!d.st) continue;
    const t = totalsByCcy.get(d.st.currency) ?? { count: 0, sum: 0 };
    t.count += 1;
    t.sum += Number(d.st.net_payable);
    totalsByCcy.set(d.st.currency, t);
  }
  const ccyTotals = Array.from(totalsByCcy.entries()).sort((a, b) =>
    a[0].localeCompare(b[0]),
  );

  return (
    <Card className="overflow-hidden p-0 gap-0">
      <div className="p-4 sm:p-5 border-b flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <label className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Año
          </label>
          <Select
            value={String(year)}
            onValueChange={(v) => navigate({ year: Number(v) })}
          >
            <SelectTrigger className="w-[90px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[nowYear - 1, nowYear, nowYear + 1].map((y) => (
                <SelectItem key={y} value={String(y)}>
                  {y}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <label className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Mes
          </label>
          <Select
            value={String(month)}
            onValueChange={(v) => navigate({ month: Number(v) })}
          >
            <SelectTrigger className="w-[130px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MONTHS.map((m, i) => (
                <SelectItem key={m} value={String(i + 1)}>
                  {m}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <label className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Moneda
          </label>
          <Select
            value={currency}
            onValueChange={(v) => navigate({ currency: v })}
          >
            <SelectTrigger className="w-[110px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todas</SelectItem>
              {CURRENCIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <label className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Buscar
          </label>
          <div className="relative w-44 sm:w-52">
            <Search
              size={14}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              placeholder="Propietario…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="pl-8 h-9"
            />
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {canDelete && hasSettlements && (
            <PeriodRevertButton
              year={year}
              month={month}
              onReverted={() => {
                // Si era el mes que no correspondía, se sigue en el que sí.
                if (isPeriodUnfinished({ year, month }, todayYmdInTz())) {
                  navigate(closedPeriod);
                } else {
                  router.refresh();
                }
              }}
            />
          )}
          {canCreate && (
            <Button
              onClick={requestGenerateAll}
              disabled={pending}
              className="gap-2"
            >
              {pending && generatingOwnerId === null ? (
                <Loader2 size={15} className="animate-spin" />
              ) : (
                <Sparkles size={15} />
              )}
              Generar todas
            </Button>
          )}
        </div>
      </div>

      <div
        className={cn(
          "overflow-x-auto transition-opacity",
          notes && "@container",
          navPending && "opacity-60 pointer-events-none",
        )}
        aria-busy={navPending}
      >
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              <TableHead>Propietario</TableHead>
              <TableHead className="text-center">Unidades</TableHead>
              <TableHead>Moneda</TableHead>
              <TableHead>Estado</TableHead>
              <TableHead className="text-right">Neto</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={6}
                  className="text-center text-sm text-muted-foreground py-8"
                >
                  {q
                    ? `Sin resultados para «${query.trim()}».`
                    : "No hay propietarios activos."}
                </TableCell>
              </TableRow>
            )}
            {visible.map((d, i) => {
              const st = d.st;
              const meta = st
                ? SETTLEMENT_STATUS_META[
                    st.status as keyof typeof SETTLEMENT_STATUS_META
                  ]
                : null;
              const cycleLabel = st ? describeSettlementPeriod(st) : null;
              const owner = (
                <>
                  {d.owner.full_name}
                  {cycleLabel && (
                    <span className="ml-2 inline-flex items-center rounded-full border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary align-middle">
                      {cycleLabel}
                    </span>
                  )}
                </>
              );
              return (
                <TableRow key={st ? st.id : `${d.owner.id}-none-${i}`} className="group text-sm">
                  <TableCell className="font-medium">
                    {notes && st && st.status !== "anulada" ? (
                      <div className="flex flex-wrap items-center gap-x-1 gap-y-1.5 @4xl:flex-nowrap @4xl:gap-x-4">
                        <span className="@4xl:w-64 @4xl:shrink-0 @4xl:truncate">{owner}</span>
                        <SettlementNoteIcon
                          settlementId={st.id}
                          ownerName={d.owner.full_name}
                          className="@4xl:hidden"
                        />
                        <div
                          className={
                            notes[st.id]
                              ? "w-full font-normal whitespace-normal @4xl:w-auto @4xl:flex-1"
                              : "hidden font-normal @4xl:block"
                          }
                        >
                          <SettlementNoteButton
                            settlementId={st.id}
                            ownerName={d.owner.full_name}
                          />
                        </div>
                      </div>
                    ) : (
                      owner
                    )}
                  </TableCell>
                  <TableCell className="text-center tabular-nums text-muted-foreground">
                    {d.units}
                  </TableCell>
                  <TableCell>
                    {st ? (
                      <span className="font-mono text-xs text-muted-foreground">
                        {st.currency}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell>
                    {meta ? (
                      <Badge
                        className="font-normal gap-1.5"
                        style={{
                          color: meta.color,
                          backgroundColor: meta.color + "15",
                          borderColor: meta.color + "30",
                        }}
                      >
                        <span
                          className="size-1.5 rounded-full"
                          style={{ backgroundColor: meta.color }}
                        />
                        {meta.label}
                      </Badge>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        Sin generar
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-semibold">
                    {st
                      ? formatMoney(Number(st.net_payable), st.currency)
                      : "—"}
                  </TableCell>
                  <TableCell>
                    {st ? (
                      <Link
                        href={`/dashboard/liquidaciones/${st.id}`}
                        className="text-muted-foreground hover:text-foreground inline-flex"
                        aria-label="Ver liquidación"
                      >
                        <ChevronRight size={16} />
                      </Link>
                    ) : canCreate && d.units > 0 ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => generateForOwner(d.owner)}
                        disabled={pending}
                        className="h-7 gap-1.5 px-2 text-xs"
                      >
                        {pending && generatingOwnerId === d.owner.id ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <Sparkles size={13} />
                        )}
                        Generar
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          {ccyTotals.length > 0 && (
            <TableFooter>
              {ccyTotals.map(([ccy, t]) => (
                <TableRow key={ccy} className="font-semibold">
                  <TableCell colSpan={4} className="text-right">
                    Total a transferir ({ccy}) · {t.count} liq.
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(t.sum, ccy)}
                  </TableCell>
                  <TableCell />
                </TableRow>
              ))}
            </TableFooter>
          )}
        </Table>
      </div>

      <AlertDialog open={confirmUnfinished} onOpenChange={setConfirmUnfinished}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{periodLabel} todavía no terminó</AlertDialogTitle>
            <AlertDialogDescription>
              Si generás ahora, se liquidan las reservas de un mes en curso. Lo habitual es
              liquidar el mes que ya cerró: {closedLabel}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              // `outline` no define el color de texto y quedaba el blanco del primario.
              className={cn(buttonVariants({ variant: "outline" }), "text-foreground")}
              onClick={generateAll}
            >
              Generar {MONTHS[month - 1]} igual
            </AlertDialogAction>
            <AlertDialogAction onClick={() => navigate(closedPeriod)}>
              Ir a {closedLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
