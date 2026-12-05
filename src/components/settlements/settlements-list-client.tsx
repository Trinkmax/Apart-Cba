"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Search, FileText, ChevronRight } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { SettlementDeleteButton } from "@/components/settlements/settlement-delete-button";
import {
  SettlementNoteButton,
  SettlementNoteIcon,
  useSettlementNotes,
} from "@/components/settlements/settlement-note";
import { formatMoney, getInitials } from "@/lib/format";
import { noteMatches } from "@/lib/settlements/notes";
import {
  describeSettlementPeriod,
  formatPeriod,
  formatPeriodFull,
  SETTLEMENT_STATUS_META,
} from "@/lib/settlements/labels";
import { cn } from "@/lib/utils";
import type {
  OwnerSettlement,
  Owner,
  SettlementStatus,
} from "@/lib/types/database";

/**
 * Lo que necesita la lista de cada liquidación, y nada más: son cientos, y con
 * notas se vuelven a mandar cada vez que se guarda una.
 */
export type SettlementListRow = Pick<
  OwnerSettlement,
  | "id"
  | "period_year"
  | "period_month"
  | "period_index"
  | "period_cycle"
  | "unit_periods"
  | "status"
  | "origin"
  | "currency"
  | "net_payable"
  | "paid_movement_id"
> & { owner: Pick<Owner, "full_name"> };

/** "note" = las que tienen nota, en cualquier estado. */
type StatusFilter = SettlementStatus | "all" | "note";

const NOTE_FILTER_COLOR = "#d97706";

const STATUS_ORDER: SettlementStatus[] = [
  "borrador",
  "revisada",
  "enviada",
  "pagada",
  "disputada",
  "anulada",
];

/**
 * "Pendiente de pago" — misma definición que usa el subtítulo de la página
 * (`page.tsx`), para que los conteos por mes no contradigan el total de arriba.
 */
const PENDING_STATUSES: SettlementStatus[] = ["borrador", "revisada", "enviada"];

interface MonthGroup {
  key: string;
  year: number;
  month: number;
  items: SettlementListRow[];
}

interface Props {
  settlements: SettlementListRow[];
}

export function SettlementsListClient({ settlements }: Props) {
  // `null` = esta organización no usa notas (migración 087) y no cambia nada.
  const notes = useSettlementNotes();
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  // Plegados manuales por mes, atados a la "firma" del filtro (búsqueda +
  // estado). Cuando la firma cambia, el mapa guardado se ignora y vuelven los
  // defaults (buscando → todo abierto; navegando → solo el más reciente). Es
  // puramente derivado: sin refs ni setState durante el render.
  const [overrides, setOverrides] = useState<{
    sig: string;
    map: Record<string, boolean>;
  }>({ sig: "|all", map: {} });

  const statusCounts = useMemo(() => {
    const counts = new Map<SettlementStatus, number>();
    for (const s of settlements) {
      counts.set(s.status, (counts.get(s.status) ?? 0) + 1);
    }
    return counts;
  }, [settlements]);

  const noteCount = useMemo(
    () => (notes ? settlements.filter((s) => notes[s.id]).length : 0),
    [settlements, notes],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return settlements.filter((s) => {
      if (statusFilter === "note") {
        if (!notes?.[s.id]) return false;
      } else if (statusFilter !== "all" && s.status !== statusFilter) return false;
      if (!q) return true;
      const period = formatPeriod(s.period_year, s.period_month).toLowerCase();
      // Permite buscar "período 2", "2/3" o "por depto" además del mes.
      const cycle = describeSettlementPeriod(s)?.toLowerCase() ?? "";
      const status =
        SETTLEMENT_STATUS_META[
          s.status as keyof typeof SETTLEMENT_STATUS_META
        ]?.label.toLowerCase() ?? "";
      return (
        s.owner.full_name.toLowerCase().includes(q) ||
        period.includes(q) ||
        cycle.includes(q) ||
        String(s.period_year).includes(q) ||
        status.includes(q) ||
        noteMatches(notes?.[s.id], q)
      );
    });
  }, [settlements, notes, query, statusFilter]);

  // Agrupá por mes preservando el orden — `filtered` ya viene ordenado
  // period_year DESC, period_month DESC desde `listSettlements`.
  const groups = useMemo<MonthGroup[]>(() => {
    const out: MonthGroup[] = [];
    const index = new Map<string, number>();
    for (const s of filtered) {
      const key = `${s.period_year}-${s.period_month}`;
      let gi = index.get(key);
      if (gi === undefined) {
        gi = out.length;
        index.set(key, gi);
        out.push({ key, year: s.period_year, month: s.period_month, items: [] });
      }
      out[gi].items.push(s);
    }
    return out;
  }, [filtered]);

  const searchActive = query.trim() !== "" || statusFilter !== "all";
  const filterSig = `${query.trim()}|${statusFilter}`;
  // Overrides vigentes solo si la firma coincide con el filtro actual; si no,
  // {} → los defaults mandan. Así el auto-expand al buscar nunca queda tapado
  // por un plegado manual viejo, sin tocar estado durante el render.
  const activeOverrides = overrides.sig === filterSig ? overrides.map : {};

  return (
    <div className={cn("space-y-3", notes && "@container")}>
      <div className="flex items-center gap-2 min-w-0">
        <div className="relative w-40 sm:w-56 shrink-0">
          <Search
            size={14}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            placeholder="Buscar…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-8 h-8 text-sm"
          />
        </div>
        <div
          role="tablist"
          aria-label="Filtrar por estado"
          className="flex items-center gap-1 flex-nowrap overflow-x-auto min-w-0 -mx-1 px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <StatusChip
            active={statusFilter === "all"}
            onClick={() => setStatusFilter("all")}
            label="Todas"
            count={settlements.length}
          />
          {(noteCount > 0 || statusFilter === "note") && (
            <StatusChip
              active={statusFilter === "note"}
              onClick={() => setStatusFilter("note")}
              label="Con nota"
              count={noteCount}
              color={NOTE_FILTER_COLOR}
            />
          )}
          {STATUS_ORDER.map((s) => {
            const count = statusCounts.get(s) ?? 0;
            if (count === 0) return null;
            const meta = SETTLEMENT_STATUS_META[s];
            return (
              <StatusChip
                key={s}
                active={statusFilter === s}
                onClick={() => setStatusFilter(s)}
                label={meta.label}
                count={count}
                color={meta.color}
              />
            );
          })}
        </div>
      </div>

      {filtered.length === 0 ? (
        <Card className="p-8 sm:p-12 text-center border-dashed">
          <FileText className="size-10 mx-auto text-muted-foreground/50 mb-3" />
          <p className="text-sm font-medium">Sin resultados</p>
          <p className="text-xs text-muted-foreground mt-1">
            {statusFilter !== "all" || query
              ? "Probá con otro propietario, período o estado."
              : "Aún no hay liquidaciones."}
          </p>
        </Card>
      ) : (
        <div className="space-y-2">
          {groups.map((g, i) => {
            const override = activeOverrides[g.key];
            const open =
              override !== undefined ? override : searchActive ? true : i === 0;
            const pending = g.items.reduce(
              (n, s) => n + (PENDING_STATUSES.includes(s.status) ? 1 : 0),
              0,
            );
            return (
              <MonthSection
                key={g.key}
                id={`liq-mes-${g.key}`}
                title={formatPeriod(g.year, g.month)}
                count={g.items.length}
                pending={pending}
                withNote={notes ? g.items.filter((s) => notes[s.id]).length : 0}
                open={open}
                onToggle={() =>
                  setOverrides((prev) => {
                    const base = prev.sig === filterSig ? prev.map : {};
                    return {
                      sig: filterSig,
                      map: { ...base, [g.key]: !open },
                    };
                  })
                }
                items={g.items}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

function MonthSection({
  id,
  title,
  count,
  pending,
  withNote,
  open,
  onToggle,
  items,
}: {
  id: string;
  title: string;
  count: number;
  pending: number;
  withNote: number;
  open: boolean;
  onToggle: () => void;
  items: SettlementListRow[];
}) {
  const headerId = `${id}-header`;
  return (
    <section>
      <button
        type="button"
        id={headerId}
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
        className={cn(
          "sticky top-0 z-20 flex w-full items-center gap-2 rounded-md px-2 py-2 text-left",
          "bg-background/90 backdrop-blur supports-[backdrop-filter]:bg-background/70",
          "transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        )}
      >
        <ChevronRight
          size={16}
          className={cn(
            "shrink-0 text-muted-foreground transition-transform duration-200",
            open && "rotate-90",
          )}
        />
        <span className="font-semibold text-sm">{title}</span>
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">
          <span className="hidden sm:inline">
            {count} {count === 1 ? "liquidación" : "liquidaciones"}
            {pending > 0 &&
              ` · ${pending} ${
                pending === 1 ? "pendiente" : "pendientes"
              } de pago`}
            {withNote > 0 && ` · ${withNote} con nota`}
          </span>
          <span className="sm:hidden">
            {count}
            {pending > 0 && ` · ${pending} pend.`}
            {withNote > 0 && ` · ${withNote} con nota`}
          </span>
        </span>
      </button>

      {/* Colapso suave con grid-rows 0fr↔1fr; `inert` saca los links del tab
          order y del árbol de accesibilidad mientras la sección está plegada. */}
      <div
        id={id}
        inert={!open}
        className={cn(
          "grid transition-[grid-template-rows] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className="overflow-hidden">
          <Card className="overflow-hidden">
            <div className="divide-y">
              {items.map((s) => (
                <SettlementRow key={s.id} s={s} />
              ))}
            </div>
          </Card>
        </div>
      </div>
    </section>
  );
}

function SettlementRow({ s }: { s: SettlementListRow }) {
  const notes = useSettlementNotes();
  const note = notes?.[s.id];
  const meta =
    SETTLEMENT_STATUS_META[s.status as keyof typeof SETTLEMENT_STATUS_META];
  // Las filas ya están agrupadas por mes, así que acá alcanza con el período
  // del ciclo de ajuste ("Período 1/3", o "Por depto · 1/3 · 2/3") para
  // distinguir de un vistazo.
  const cycleLabel = describeSettlementPeriod(s);
  // Armada en blanco (073): se distingue de un vistazo porque no se regenera.
  const manual = s.origin === "manual";
  return (
    // Toda la fila abre la liquidación: el link es el nombre y su `::after` la
    // cubre entera. Así la nota y «Eliminar» quedan al lado del link, encima, y
    // no adentro (un botón dentro de un link no es HTML válido).
    <div
      className={cn(
        "group relative flex items-center gap-3 p-3 pr-2 transition-colors hover:bg-accent/30 sm:p-4 sm:pr-3",
        // Angosto: la nota va en su renglón, debajo del nombre.
        notes && "flex-wrap gap-y-2 @3xl:flex-nowrap",
      )}
    >
      <Avatar className="size-9 sm:size-10 shrink-0">
        <AvatarFallback className="bg-primary/10 text-primary text-xs font-semibold">
          {getInitials(s.owner.full_name)}
        </AvatarFallback>
      </Avatar>
      <Link
        href={`/dashboard/liquidaciones/${s.id}`}
        className={cn(
          "flex-1 min-w-0 outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring/60 focus-visible:after:ring-inset",
          // De ancho fijo, para que todas las notas arranquen en la misma línea.
          notes && "@3xl:w-52 @3xl:flex-none @5xl:w-64",
        )}
      >
        <div className="font-medium text-sm truncate">{s.owner.full_name}</div>
        {/* El badge de estado es sm:hidden: sin período cargado el wrapper
            quedaría vacío en desktop, así que el margen sólo aplica cuando
            hay algo que mostrar en ese breakpoint. */}
        <div
          className={cn(
            "flex items-center gap-1.5 flex-wrap mt-1",
            !cycleLabel && !manual && "sm:mt-0",
          )}
        >
          <Badge
            className="font-normal gap-1.5 sm:hidden text-[10px] h-4 px-1.5"
            style={{
              color: meta.color,
              backgroundColor: meta.color + "15",
              borderColor: meta.color + "30",
            }}
          >
            <span
              className="status-dot"
              style={{ backgroundColor: meta.color }}
            />
            {meta.label}
          </Badge>
          {cycleLabel && (
            <span className="inline-flex items-center rounded-full border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
              {cycleLabel}
            </span>
          )}
          {manual && (
            <span
              // Encima del `::after` del link: si no, el `title` no aparece.
              className="relative z-[1] inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
              title="Armada a mano: no se regenera con las reservas del sistema"
            >
              A mano
            </span>
          )}
        </div>
      </Link>
      {notes && (
        <div
          className={
            note
              ? "order-last w-full min-w-0 pl-12 sm:pl-13 @3xl:order-none @3xl:w-auto @3xl:flex-1 @3xl:pl-0"
              : "hidden min-w-0 flex-1 @3xl:block"
          }
        >
          <SettlementNoteButton settlementId={s.id} ownerName={s.owner.full_name} />
        </div>
      )}
      <div className="text-right shrink-0">
        <div className="text-[10px] sm:text-xs text-muted-foreground">Neto</div>
        <div
          className={cn(
            "font-semibold tabular-nums text-sm sm:text-base",
            s.net_payable >= 0
              ? "text-emerald-600 dark:text-emerald-400"
              : s.status === "pagada"
                ? "text-foreground" // cobrada: ya no se debe nada
                : "text-rose-600 dark:text-rose-400",
          )}
        >
          {formatMoney(s.net_payable, s.currency)}
        </div>
      </div>
      <Badge
        className="hidden sm:inline-flex font-normal gap-1.5"
        style={{
          color: meta.color,
          backgroundColor: meta.color + "15",
          borderColor: meta.color + "30",
        }}
      >
        <span className="status-dot" style={{ backgroundColor: meta.color }} />
        {meta.label}
      </Badge>
      <ChevronRight
        size={16}
        className={cn(
          "text-muted-foreground group-hover:text-foreground transition-colors shrink-0",
          notes && "hidden @3xl:block",
        )}
      />
      {/* Angosto, el ícono de la nota toma el lugar de la flecha. */}
      {notes && (
        <SettlementNoteIcon
          settlementId={s.id}
          ownerName={s.owner.full_name}
          className="-mx-2 @3xl:hidden"
        />
      )}
      <div className="relative z-10 sm:ml-1 shrink-0">
        <SettlementDeleteButton
          id={s.id}
          ownerName={s.owner.full_name}
          period={formatPeriodFull(
            s.period_year,
            s.period_month,
            s.period_index,
            s.period_cycle,
          )}
          paid={s.status === "pagada" || !!s.paid_movement_id}
          hasNote={Boolean(note)}
        />
      </div>
    </div>
  );
}

function StatusChip({
  active,
  onClick,
  label,
  count,
  color,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count: number;
  color?: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      style={
        active && color
          ? {
              color,
              backgroundColor: color + "15",
              borderColor: color + "40",
            }
          : undefined
      }
      className={cn(
        "inline-flex shrink-0 items-center gap-1 h-7 rounded-full border px-2 text-[11px] font-medium transition-colors",
        active
          ? color
            ? ""
            : "bg-foreground text-background border-foreground"
          : "bg-card text-muted-foreground border-input hover:text-foreground hover:bg-accent/40",
      )}
    >
      {color && (
        <span
          className="size-1.5 rounded-full"
          style={{ backgroundColor: color }}
        />
      )}
      {label}
      <span
        className={cn(
          "tabular-nums text-[10px] font-normal",
          active ? "opacity-80" : "opacity-60",
        )}
      >
        {count}
      </span>
    </button>
  );
}
