"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AlertCircle, Info, Mail } from "lucide-react";
import { WhatsAppIcon } from "@/components/marketplace/shell/whatsapp-icon";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ApartButton } from "@/components/marketplace/brand/apart-button";
import { containWheel } from "@/components/marketplace/search/contain-wheel";
import { HEADER_INSET, PANEL_MARGIN, calmScroll } from "@/components/marketplace/search/make-room";
import { PICKER_PANEL_CLASS, PickerBody } from "@/components/marketplace/search/responsive-picker";
import { cn } from "@/lib/utils";
import { useListingStay } from "./stay-context";
import { StayCalendarFooter, StayRangeCalendar, StayStartCalendar } from "./stay-calendar";
import { GuestsStepper } from "./guests-stepper";
import { QuoteBreakdown } from "./quote-breakdown";
import { DateCells, MonthsStepper, PriceHeadline, ViewToggle } from "./booking-panel-parts";

/**
 * Cuerpo del widget de reserva. Lo usan la columna derecha (variant "aside",
 * calendario en Popover) y la hoja de mobile (variant "sheet", calendario a la
 * vista). El estado vive en ListingStayProvider: los dos muestran lo mismo.
 */
export function BookingPanel({
  variant = "aside",
  cardRef,
}: {
  variant?: "aside" | "sheet";
  /** "aside": la tarjeta entera, para abrir el calendario a su costado. */
  cardRef?: React.RefObject<HTMLElement | null>;
}) {
  const { evaluation, view, listing, settings, consult, dateRequest, months } = useListingStay();
  const [calOpen, setCalOpen] = useState(false);
  const calendarRef = useRef<HTMLDivElement>(null);
  const guestsRef = useRef<HTMLButtonElement>(null);
  const aside = variant === "aside";

  // "Elegí otras fechas" desde otro lugar de la página (aviso ?error=).
  const [seenRequest, setSeenRequest] = useState(dateRequest.n);
  if (dateRequest.n !== seenRequest) {
    setSeenRequest(dateRequest.n);
    if (aside && dateRequest.target === "desktop") setCalOpen(true);
  }
  // El aviso está arriba de todo y la tarjeta, debajo de las fotos: la trae a la
  // vista (si no, el calendario se abría fuera de la pantalla).
  useEffect(() => {
    if (!aside || dateRequest.n === 0 || dateRequest.target !== "desktop") return;
    cardRef?.current?.scrollIntoView({ block: "start", behavior: calmScroll() });
  }, [aside, cardRef, dateRequest]);

  function openDates() {
    if (aside) {
      setCalOpen(true);
      return;
    }
    calendarRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    calendarRef.current?.querySelector<HTMLButtonElement>("button:not([disabled])[data-day]")?.focus({ preventScroll: true });
  }

  const hours = settings.responseHours;
  const consultMode = evaluation.kind === "monthly" || evaluation.cta.kind === "consult";
  const micro = consultMode
    ? `Te respondemos en menos de ${hours} h.`
    : listing.instant_book
      ? "Todavía no pagás nada. Queda confirmada al instante."
      : `Todavía no pagás nada. Te confirmamos en menos de ${hours} h.`;

  const orByMail = Boolean(consultMode && consult.whatsappUrl && consult.mailtoUrl);

  const calendar =
    view === "mes" ? (
      <StayStartCalendar numberOfMonths={aside ? 2 : 1} onPick={() => setCalOpen(false)} />
    ) : (
      <StayRangeCalendar numberOfMonths={aside ? 2 : 1} onComplete={() => setCalOpen(false)} />
    );

  const body = (
    <>
      <div className="space-y-5 short:flex short:items-start short:justify-between short:gap-4 short:space-y-0">
        <PriceHeadline />
        <ViewToggle />
      </div>

      {aside ? null : (
        <div ref={calendarRef} className="scroll-mt-4 overflow-hidden rounded-3xl bg-paper ring-1 ring-cream-300">
          <p className="px-4 pt-3 text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-forest-600">
            {view === "mes" ? "Desde cuándo" : "Tus fechas"}
          </p>
          {calendar}
          <StayCalendarFooter />
        </div>
      )}

      <div className="overflow-hidden rounded-2xl bg-paper ring-1 ring-cream-400">
        {aside ? (
          <Popover open={calOpen} onOpenChange={setCalOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className={cn(
                  "block w-full transition-colors hover:bg-cream-50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-forest-500/40",
                  calOpen && "bg-cream-50",
                )}
              >
                <DateCells />
              </button>
            </PopoverTrigger>
            {cardRef ? <PopoverAnchor virtualRef={cardRef as React.RefObject<HTMLElement>} /> : null}
            {/* Al costado de la tarjeta, no debajo de las fechas: debajo tapaba los
                huéspedes y el botón, y en una notebook no entraba (se abría para
                arriba, cortado, sin el nombre del mes ni las flechas). Así se ven
                juntos el calendario y lo que va cambiando en la tarjeta. */}
            <PopoverContent
              ref={containWheel}
              side="left"
              align="start"
              sideOffset={PANEL_MARGIN}
              collisionPadding={{ top: HEADER_INSET, right: PANEL_MARGIN, bottom: PANEL_MARGIN, left: PANEL_MARGIN }}
              aria-label={view === "mes" ? "Desde cuándo" : "Tus fechas"}
              onInteractOutside={(e) => {
                // La tarjeta es parte de lo mismo: sumar un huésped no cierra el calendario.
                if (cardRef?.current?.contains(e.target as Node)) e.preventDefault();
              }}
              className={PICKER_PANEL_CLASS}
            >
              <PickerBody className="p-0 squat:p-0">{calendar}</PickerBody>
              <StayCalendarFooter className="shrink-0" />
            </PopoverContent>
          </Popover>
        ) : (
          <DateCells />
        )}
        {view === "mes" ? <MonthsStepper className="border-t border-cream-300 px-4 py-3 short:py-2" /> : null}
        <GuestsStepper ref={guestsRef} className="border-t border-cream-300 px-4 py-3 short:py-2" />
      </div>

      <StatusNote />

      <QuoteBreakdown
        evaluation={evaluation}
        currency={listing.marketplace_currency}
        instant={listing.instant_book}
        months={view === "mes" ? months : null}
      />
    </>
  );

  const actions = (
    // gap y no space-y: el enlace de WhatsApp, oculto en pantallas altas, dejaba su margen.
    <div className="flex flex-col gap-2.5 short:gap-1.5 lg:squat:gap-1">
      <PanelCta onDates={openDates} onGuests={() => guestsRef.current?.focus()} />
      {orByMail ? (
        <p className={cn("text-center text-ink-500", aside ? "text-[0.8125rem] leading-relaxed" : "text-sm")}>
          o{" "}
          <a href={consult.mailtoUrl ?? undefined} className="font-semibold text-forest-700 underline decoration-forest-700/30 underline-offset-4 hover:decoration-forest-700">
            escribinos por mail
          </a>
          {/* En la tarjeta, todo en un renglón: por mes es la vista más alta. */}
          {aside ? `. ${micro}` : null}
        </p>
      ) : null}
      {orByMail && aside ? null : <p className="text-center text-[0.8125rem] leading-relaxed text-ink-500">{micro}</p>}
      {/* Notebook: el WhatsApp va acá, al lado de la duda, y no flotando encima de los importes. */}
      {aside && !consultMode && consult.whatsappUrl ? (
        <a
          href={consult.whatsappUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="hidden items-center gap-1.5 self-center rounded-full px-2 py-1 text-[0.8125rem] font-semibold text-forest-700 outline-none hover:underline hover:underline-offset-4 focus-visible:ring-[3px] focus-visible:ring-forest-500/40 short:flex"
        >
          <WhatsAppIcon className="size-4 text-[#1fa855]" />
          ¿Dudas? Escribinos por WhatsApp
        </a>
      ) : null}
    </div>
  );

  if (!aside) {
    return (
      <div className="space-y-5">
        {body}
        {actions}
      </div>
    );
  }
  return (
    <>
      <div className="scroll-cue min-h-0 space-y-5 overflow-x-hidden overflow-y-auto overscroll-contain px-6 pt-6 xl:px-7 xl:pt-7 short:space-y-3.5 short:px-5 short:pt-4 lg:squat:space-y-2.5">
        {body}
      </div>
      <div
        // Con esto, en una notebook el botón flotante de WhatsApp se esconde (va acá adentro).
        data-wa-dock={consult.whatsappUrl ? "" : undefined}
        className="shrink-0 px-6 pt-5 pb-6 xl:px-7 xl:pb-7 short:px-5 short:pt-3 short:pb-2.5 lg:squat:pt-2.5 lg:squat:pb-2"
      >
        {actions}
      </div>
    </>
  );
}

/** Estado de la elección en texto claro (fechas que faltan, mínimo de noches, ocupadas…). */
function StatusNote() {
  const { evaluation, blockedStatus } = useListingStay();

  if (evaluation.kind === "invalid") {
    return (
      <p
        role="alert"
        className="flex items-start gap-2 rounded-2xl bg-[#fdecea] px-4 py-3 text-sm font-medium leading-snug text-[#b42318]"
      >
        <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
        {evaluation.message}
      </p>
    );
  }

  let text: string | null = null;
  if (evaluation.kind === "empty") text = evaluation.hint;
  else if (evaluation.kind === "monthly" && evaluation.reason === "long_stay") {
    text = "Las estadías de 28 noches o más se consultan: escribinos y te pasamos el precio por mes.";
  } else if (evaluation.kind === "monthly" && evaluation.hasBlocked) {
    text = "Hay noches ocupadas en ese período. Consultanos y vemos juntos cómo acomodarlo.";
  } else if (evaluation.kind === "monthly" && blockedStatus === "ready" && evaluation.nights == null) {
    text = "Elegí desde cuándo y por cuántos meses para ver un estimado.";
  }
  if (!text) return null;
  return (
    <p className="flex items-start gap-2 text-[0.875rem] leading-snug text-ink-700" aria-live="polite">
      <Info className="mt-0.5 size-4 shrink-0 text-forest-600" aria-hidden />
      {text}
    </p>
  );
}

/** Botón principal del widget según lo elegido (elegir fechas, pedir, reservar o consultar). */
function PanelCta({ onDates, onGuests }: { onDates: () => void; onGuests: () => void }) {
  const { evaluation, consult } = useListingStay();
  const cta = evaluation.cta;
  const full = "w-full short:h-12 short:text-[1.0625rem] lg:squat:h-11";

  switch (cta.kind) {
    case "request":
    case "instant":
      return (
        <ApartButton asChild variant="cta" size="xl" className={full}>
          <Link href={cta.href} prefetch={false}>
            {cta.label}
          </Link>
        </ApartButton>
      );
    case "fix_guests":
      return (
        <ApartButton type="button" variant="cta" size="xl" className={full} onClick={onGuests}>
          {cta.label}
        </ApartButton>
      );
    case "consult":
      if (consult.whatsappUrl) {
        return (
          <ApartButton asChild variant="cta" size="xl" className={full}>
            <a href={consult.whatsappUrl} target="_blank" rel="noopener noreferrer">
              <WhatsAppIcon />
              Consultar por WhatsApp
            </a>
          </ApartButton>
        );
      }
      if (consult.mailtoUrl) {
        return (
          <ApartButton asChild variant="cta" size="xl" className={full}>
            <a href={consult.mailtoUrl}>
              <Mail aria-hidden />
              Consultar por mail
            </a>
          </ApartButton>
        );
      }
      return (
        <ApartButton type="button" variant="cta" size="xl" className={full} disabled>
          Consultar
        </ApartButton>
      );
    case "choose_dates":
    case "change_dates":
    default:
      return (
        <ApartButton type="button" variant="cta" size="xl" className={full} onClick={onDates}>
          {cta.label}
        </ApartButton>
      );
  }
}
