"use client";

import { useRef } from "react";
import { cn } from "@/lib/utils";
import { BookingPanel } from "@/components/marketplace/listing/booking-panel";

/**
 * Widget de reserva de la ficha (columna derecha, sticky en escritorio).
 *
 * La lógica vive en `listing/stay-context.tsx` (estado compartido con la hoja
 * de mobile) y la cuenta en `src/lib/marketplace/widget-quote.ts` (testeada):
 * noches ocupadas half-open, checkout de recambio clickeable y nunca
 * `excludeDisabled` de react-day-picker. Se monta dentro de
 * `ListingStayProvider`.
 *
 * Como es `sticky`, nunca puede ser más alto que la ventana: lo que quedara
 * abajo del borde no se alcanzaba hasta el final de la página, y era el botón
 * de reservar. Su alto tiene tope, el botón va fijo al pie y, si no alcanza,
 * scrollea el cuerpo. En una notebook además se compacta (`short:`) para que
 * entre entero, con la cuenta hecha, sin scrollear.
 */
export function UnitBookingWidget({ className }: { className?: string }) {
  const cardRef = useRef<HTMLElement>(null);
  return (
    <section
      ref={cardRef}
      aria-label="Reservar este lugar"
      className={cn(
        "flex max-h-[calc(100dvh-6.5rem)] scroll-mt-24 flex-col overflow-hidden rounded-3xl bg-paper shadow-apart-lg ring-1 ring-cream-300",
        "short:max-h-[calc(100dvh-6rem)] short:scroll-mt-[84px]",
        className,
      )}
    >
      <BookingPanel variant="aside" cardRef={cardRef} />
    </section>
  );
}
