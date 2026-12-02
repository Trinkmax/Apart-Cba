"use client";

import { useMemo } from "react";
import type { DateRange, DayButton } from "react-day-picker";
import { es } from "react-day-picker/locale";
import { Calendar, CalendarDayButton } from "@/components/ui/calendar";
import { countNights, todayIsoAR } from "@/lib/marketplace/pricing";
import { dateToIso, isoToDate } from "@/lib/marketplace/dates";
import { cn } from "@/lib/utils";

export { useIsDesktop } from "@/components/marketplace/search/stepper";

/** Botón de día en píldora (la marca redondea todo). */
function ApartDayButton(props: React.ComponentProps<typeof DayButton>) {
  return (
    <CalendarDayButton
      {...props}
      className={cn(
        "rounded-full font-apart text-[0.9375rem] font-medium",
        "data-[selected-single=true]:rounded-full data-[range-start=true]:rounded-full data-[range-end=true]:rounded-full",
        "data-[range-middle=true]:rounded-none data-[range-middle=true]:bg-transparent data-[range-middle=true]:text-forest-800",
        "hover:bg-leaf-100 hover:text-forest-700",
        props.className,
      )}
    />
  );
}

/** Clases de marca para el calendario de búsqueda (sin fechas bloqueadas). */
export function apartCalendarClassNames(stacked: boolean) {
  return {
    months: stacked ? "relative flex flex-col gap-8" : "relative flex flex-col gap-8 md:flex-row",
    month: "flex w-full flex-col gap-(--caption-gap)",
    week: "mt-(--row-gap) flex w-full",
    month_caption: "flex h-(--cell-size) w-full items-center justify-center px-(--cell-size)",
    caption_label: "font-apart text-[0.9375rem] font-bold capitalize text-forest-700 select-none",
    weekday: "flex-1 select-none text-[0.75rem] font-semibold uppercase text-ink-500",
    range_start: "rounded-l-full bg-leaf-100",
    range_middle: "rounded-none bg-leaf-100",
    range_end: "rounded-r-full bg-leaf-100",
    today:
      "[&>button]:underline [&>button]:decoration-coral-500 [&>button]:decoration-2 [&>button]:underline-offset-4",
    disabled: "text-ink-300 opacity-60",
    outside: "invisible",
  };
}

/**
 * Densidad del calendario (lado del día, aire entre semanas y bajo el título).
 * En la hoja del teléfono, 44 px para el dedo; en el panel, 40, y si la pantalla
 * es muy baja se aprieta para que el mes entre entero. Quien lo usa puede pisar
 * las variables con `className`.
 */
const SHEET_DENSITY = "[--cell-size:2.75rem] [--row-gap:0.5rem] [--caption-gap:1rem]";
const PANEL_DENSITY =
  "[--cell-size:2.5rem] [--row-gap:0.5rem] [--caption-gap:1rem] squat:[--cell-size:2.25rem] squat:[--row-gap:0.25rem] squat:[--caption-gap:0.5rem]";

/**
 * La estadía por meses sobre el calendario: se elige el día de llegada y la
 * banda llega hasta donde terminan los meses pedidos. La punta va en contorno
 * (y no llena, como la llegada) porque sale de la cuenta: no se tocó.
 */
const STAY_BAND = {
  stay_start: "rounded-l-full bg-leaf-100",
  stay_middle: "bg-leaf-100 [&>button]:text-forest-800 [&>button:hover]:bg-leaf-200",
  stay_end:
    "rounded-r-full bg-leaf-100 [&>button]:bg-paper [&>button]:font-bold [&>button]:text-forest-700 [&>button]:ring-2 [&>button]:ring-inset [&>button]:ring-forest-700",
};

function useCalendarBounds() {
  const today = useMemo(() => todayIsoAR(), []);
  const todayDate = useMemo(() => isoToDate(today), [today]);
  const maxDate = useMemo(() => {
    const d = isoToDate(today);
    d.setMonth(d.getMonth() + 12);
    return d;
  }, [today]);
  return { todayDate, maxDate };
}

/**
 * Calendario de rango de los buscadores (hero, /buscar). Sin fechas
 * bloqueadas: acá se busca contra todo el inventario y la disponibilidad la
 * filtra el server. `stacked` = meses uno abajo del otro (hoja mobile).
 */
export function SearchRangeCalendar({
  checkIn,
  checkOut,
  onChange,
  months = 2,
  stacked = false,
  fixedWeeks = false,
  className,
}: {
  checkIn: string | null;
  checkOut: string | null;
  /** `complete` = true cuando el rango quedó cerrado (llegada y salida). */
  onChange: (checkIn: string | null, checkOut: string | null, complete: boolean) => void;
  months?: number;
  stacked?: boolean;
  /**
   * Siempre seis semanas. Para los paneles que pueden abrir hacia arriba: se
   * agarran de abajo, y sin esto un mes de seis semanas les corría las flechas
   * de abajo del cursor.
   */
  fixedWeeks?: boolean;
  className?: string;
}) {
  const { todayDate, maxDate } = useCalendarBounds();
  const selected: DateRange | undefined = checkIn
    ? { from: isoToDate(checkIn), to: checkOut ? isoToDate(checkOut) : undefined }
    : undefined;

  function handleSelect(range: DateRange | undefined, triggerDate: Date) {
    // Con un rango ya cerrado, un click nuevo empieza otra llegada (no estira el rango).
    if (checkIn && checkOut) {
      onChange(dateToIso(triggerDate), null, false);
      return;
    }
    if (!range?.from) {
      onChange(null, null, false);
      return;
    }
    const fromIso = dateToIso(range.from);
    const toIso = range.to ? dateToIso(range.to) : "";
    // from === to es el primer click: todavía no hay salida elegida.
    const complete = Boolean(toIso && toIso !== fromIso);
    onChange(fromIso, complete ? toIso : null, complete);
  }

  return (
    <Calendar
      mode="range"
      locale={es}
      numberOfMonths={months}
      hideNavigation={stacked}
      selected={selected}
      onSelect={handleSelect}
      defaultMonth={stacked ? todayDate : (selected?.from ?? todayDate)}
      startMonth={todayDate}
      endMonth={maxDate}
      disabled={[{ before: todayDate }, { after: maxDate }]}
      showOutsideDays={false}
      fixedWeeks={fixedWeeks}
      classNames={apartCalendarClassNames(stacked)}
      components={{ DayButton: ApartDayButton }}
      className={cn("bg-transparent p-0", stacked ? SHEET_DENSITY : PANEL_DENSITY, className)}
    />
  );
}

/** Calendario de una fecha ("Desde", estadías por mes). */
export function SearchSingleCalendar({
  value,
  until = null,
  onChange,
  months = 1,
  stacked = false,
  fixedWeeks = false,
  className,
}: {
  value: string | null;
  /** Hasta cuándo dura la estadía: pinta la banda desde la llegada. */
  until?: string | null;
  onChange: (iso: string | null) => void;
  months?: number;
  stacked?: boolean;
  /** Ver SearchRangeCalendar. */
  fixedWeeks?: boolean;
  className?: string;
}) {
  const { todayDate, maxDate } = useCalendarBounds();
  const selected = value ? isoToDate(value) : undefined;
  const end = value && until && until > value ? isoToDate(until) : undefined;
  return (
    <Calendar
      mode="single"
      locale={es}
      numberOfMonths={months}
      hideNavigation={stacked}
      selected={selected}
      onSelect={(d) => onChange(d ? dateToIso(d) : null)}
      defaultMonth={stacked ? todayDate : (selected ?? todayDate)}
      startMonth={todayDate}
      endMonth={maxDate}
      disabled={[{ before: todayDate }, { after: maxDate }]}
      showOutsideDays={false}
      fixedWeeks={fixedWeeks}
      modifiers={
        selected && end
          ? { stay_start: selected, stay_middle: { after: selected, before: end }, stay_end: end }
          : undefined
      }
      modifiersClassNames={STAY_BAND}
      classNames={apartCalendarClassNames(stacked)}
      components={{ DayButton: ApartDayButton }}
      className={cn("bg-transparent p-0", stacked ? SHEET_DENSITY : PANEL_DENSITY, className)}
    />
  );
}

/** "3 noches" / "Elegí llegada y salida" para los pies de los calendarios. */
export function rangeNights(checkIn: string | null, checkOut: string | null): number {
  return checkIn && checkOut && checkOut > checkIn ? countNights(checkIn, checkOut) : 0;
}
