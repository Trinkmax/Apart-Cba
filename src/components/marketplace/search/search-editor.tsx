"use client";

import { Search } from "lucide-react";
import { ApartButton } from "@/components/marketplace/brand/apart-button";
import {
  SearchRangeCalendar,
  SearchSingleCalendar,
  rangeNights,
} from "@/components/marketplace/search-range-calendar";
import {
  addMonthsIso,
  monthsLabel,
  nightsLabel,
  rangeLabel,
  shortDateLabel,
} from "@/lib/marketplace/catalog-filter";
import { isMonthlyStay } from "@/lib/marketplace/stay";
import { cn } from "@/lib/utils";
import { ModeToggle } from "./mode-toggle";
import { PickerBody } from "./responsive-picker";
import { GuestsStepper, MonthsStepper } from "./search-fields";
import type { SearchDraft } from "./use-search-draft";

/** Cuántos meses se apilan en la hoja mobile (hoy + 12). */
const STACKED_MONTHS = 13;

export type SearchEditorHandlers = {
  setMode: (mode: SearchDraft["mode"]) => void;
  setDates: (checkIn: string | null, checkOut: string | null) => void;
  setStart: (checkIn: string | null) => void;
  setMonths: (months: number) => void;
  setGuests: (guests: number | null) => void;
};

/** Línea de estado del editor: "3 noches · 3–6 oct", "Elegí la salida", etc. */
export function draftStatus(d: SearchDraft): { text: string; monthlyHint: boolean } {
  if (d.mode === "mes") {
    if (!d.checkIn) return { text: "Elegí desde cuándo", monthlyHint: false };
    const end = addMonthsIso(d.checkIn, d.months);
    return { text: `${monthsLabel(d.months)} · ${rangeLabel(d.checkIn, end)}`, monthlyHint: false };
  }
  const nights = rangeNights(d.checkIn, d.checkOut);
  if (nights > 0 && d.checkIn && d.checkOut) {
    return {
      text: `${nightsLabel(nights)} · ${rangeLabel(d.checkIn, d.checkOut)}`,
      monthlyHint: isMonthlyStay(nights),
    };
  }
  if (d.checkIn) return { text: `Llegada ${shortDateLabel(d.checkIn, { weekday: true })} · elegí la salida`, monthlyHint: false };
  return { text: "Elegí la llegada y la salida", monthlyHint: false };
}

function MonthlyHint() {
  return (
    <p className="text-[0.8125rem] leading-snug text-ink-600">
      Para 28 noches o más te mostramos estadías por mes: se consultan.
    </p>
  );
}

const clearClass =
  "rounded-full px-1 text-sm font-semibold text-forest-700 underline decoration-forest-700/30 underline-offset-4 outline-none " +
  "hover:decoration-forest-700 focus-visible:ring-[3px] focus-visible:ring-forest-500/40 disabled:no-underline disabled:opacity-40";

/** Hasta cuándo: la salida elegida o, por meses, la llegada más los meses. */
function draftEnd(d: SearchDraft): string | null {
  if (d.mode === "mes") return d.checkIn ? addMonthsIso(d.checkIn, d.months) : null;
  return d.checkOut;
}

/** Llegada o salida en el panel: lo elegido, o lo próximo que hay que tocar. */
function StayCell({ label, iso, next }: { label: string; iso: string | null; next: boolean }) {
  return (
    <div className="min-w-0 px-3.5 py-2.5 squat:py-1.5">
      <p className="text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-forest-600">{label}</p>
      <p
        className={cn(
          "mt-0.5 truncate text-[0.9375rem]",
          iso ? "font-semibold text-ink-900" : next ? "font-semibold text-coral-800" : "text-ink-400",
        )}
      >
        {iso ? shortDateLabel(iso, { weekday: true }) : next ? "Elegí el día" : "—"}
      </p>
    </div>
  );
}

/**
 * El buscador de /buscar en escritorio. El calendario a la izquierda y todo lo
 * demás al lado, no abajo: apilado medía 650 px y en una notebook (600 px de
 * pantalla, y el panel arranca recién a los 141) los contadores y "Buscar"
 * quedaban afuera, sin forma de llegar. Así entra entero y se elige mirando el
 * calendario: sumar un mes corre la banda.
 *
 * Si igual no alcanza el alto (zoom del navegador), scrollea el calendario o
 * los controles, cada uno por su lado: "Buscar" queda siempre a la vista. Entre
 * 768 y 1023 px de ancho no hay lugar al costado y los controles van abajo.
 */
export function SearchEditorPanel({
  draft,
  handlers,
  onSubmit,
}: {
  draft: SearchDraft;
  handlers: SearchEditorHandlers;
  onSubmit: () => void;
}) {
  const mes = draft.mode === "mes";
  const end = draftEnd(draft);
  const status = draftStatus(draft);
  const nights = mes ? 0 : rangeNights(draft.checkIn, draft.checkOut);

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <p aria-live="polite" className="sr-only">
        {status.text}
      </p>
      <PickerBody className="lg:flex-none lg:p-6 squat:p-4">
        {mes ? (
          <SearchSingleCalendar
            value={draft.checkIn}
            until={end}
            onChange={handlers.setStart}
            months={2}
            className="mx-auto"
          />
        ) : (
          <SearchRangeCalendar
            checkIn={draft.checkIn}
            checkOut={draft.checkOut}
            onChange={handlers.setDates}
            months={2}
            className="mx-auto"
          />
        )}
      </PickerBody>

      <div className="flex shrink-0 flex-col border-t border-cream-300 bg-cream-50 lg:min-h-0 lg:w-[19rem] lg:border-t-0 lg:border-l">
        <div
          className={cn(
            "scroll-cue grid grid-cols-2 gap-x-8 gap-y-4 px-5 pt-4 [--cue:var(--color-cream-50)]",
            "lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:overflow-y-auto lg:overscroll-contain lg:pt-6 squat:gap-y-3 squat:pt-4",
          )}
        >
          <div className="space-y-4 squat:space-y-3">
            <ModeToggle
              size="sm"
              value={draft.mode}
              onChange={handlers.setMode}
              className="grid w-full grid-cols-2"
              itemClassName="px-2 squat:h-9"
            />
            <div className="grid grid-cols-2 divide-x divide-cream-300 overflow-hidden rounded-2xl bg-paper ring-1 ring-cream-300">
              <StayCell label={mes ? "Desde" : "Llegada"} iso={draft.checkIn} next={!draft.checkIn} />
              <StayCell label={mes ? "Hasta" : "Salida"} iso={end} next={!mes && Boolean(draft.checkIn) && !end} />
            </div>
            {mes ? null : (
              <p aria-hidden className="px-1 text-[0.875rem] leading-5 text-ink-600">
                {nights > 0 ? (
                  <span className="font-bold text-forest-700">{nightsLabel(nights)}</span>
                ) : draft.checkIn ? (
                  "Ahora elegí la salida."
                ) : (
                  "Elegí la llegada y la salida."
                )}
              </p>
            )}
          </div>
          <div className="space-y-3 max-lg:self-center squat:space-y-2">
            {mes ? <MonthsStepper value={draft.months} onChange={handlers.setMonths} hint={null} /> : null}
            <GuestsStepper value={draft.guests} onChange={handlers.setGuests} hint="Incluí a los chicos." />
            {status.monthlyHint ? <MonthlyHint /> : null}
          </div>
        </div>

        <div className="flex shrink-0 flex-row-reverse items-center justify-between gap-x-4 px-5 pt-4 pb-5 lg:flex-col lg:gap-y-1 lg:pb-3 squat:pt-3 squat:pb-2">
          <ApartButton type="button" variant="cta" size="lg" onClick={onSubmit} className="lg:w-full squat:h-11">
            <Search aria-hidden className="size-5" strokeWidth={2.5} />
            Buscar
          </ApartButton>
          <button
            type="button"
            className={cn(clearClass, "min-h-9 px-3")}
            disabled={!draft.checkIn}
            onClick={() => handlers.setDates(null, null)}
          >
            Borrar fechas
          </button>
        </div>
      </div>
    </div>
  );
}

/** El buscador de /buscar en el teléfono: cuerpo de la hoja a pantalla completa. */
export function SearchEditorSheet({ draft, handlers }: { draft: SearchDraft; handlers: SearchEditorHandlers }) {
  const mes = draft.mode === "mes";
  return (
    <div className="flex flex-col gap-5">
      <ModeToggle value={draft.mode} onChange={handlers.setMode} className="self-start" />
      <div className="grid gap-4 rounded-3xl bg-paper p-4 ring-1 ring-cream-300">
        <GuestsStepper value={draft.guests} onChange={handlers.setGuests} />
        {mes ? <MonthsStepper value={draft.months} onChange={handlers.setMonths} /> : null}
      </div>
      <div>
        <p className="mb-2 text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-forest-600">
          {mes ? "Desde" : "Llegada y salida"}
        </p>
        {mes ? (
          <SearchSingleCalendar
            value={draft.checkIn}
            until={draftEnd(draft)}
            onChange={handlers.setStart}
            months={STACKED_MONTHS}
            stacked
            className="mx-auto"
          />
        ) : (
          <SearchRangeCalendar
            checkIn={draft.checkIn}
            checkOut={draft.checkOut}
            onChange={handlers.setDates}
            months={STACKED_MONTHS}
            stacked
            className="mx-auto"
          />
        )}
      </div>
    </div>
  );
}

/** Pie fijo de la hoja mobile: estado ("3 noches · 3–6 oct") + "Buscar". */
export function SearchEditorFooter({
  draft,
  onClear,
  onSubmit,
}: {
  draft: SearchDraft;
  onClear: () => void;
  onSubmit: () => void;
}) {
  const status = draftStatus(draft);
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <div className="min-w-0">
        <p aria-live="polite" className="truncate text-[0.9375rem] font-bold text-forest-700">
          {status.text}
        </p>
        {status.monthlyHint ? (
          <MonthlyHint />
        ) : (
          <button type="button" className={clearClass} disabled={!draft.checkIn} onClick={onClear}>
            Borrar fechas
          </button>
        )}
      </div>
      <ApartButton type="button" variant="cta" size="lg" onClick={onSubmit}>
        <Search aria-hidden className="size-5" strokeWidth={2.5} />
        Buscar
      </ApartButton>
    </div>
  );
}
