import { cn } from "@/lib/utils";

/**
 * Velo de escritorio para el buscador abierto: oscurece los resultados y deja
 * encendidos el encabezado y la píldora (va por debajo de sus barras, z-30 y
 * z-40). Es lo que explica que la página de atrás no se mueva.
 *
 * Recibe el mouse a propósito: el panel modal apaga los clicks de la página,
 * pero los precios del mapa los vuelven a prender por su cuenta y seguían
 * respondiendo a través del velo. Tocarlo cierra el panel (lo hace Radix).
 *
 * `data-picker-scrim` lo leen el encabezado y el botón flotante de WhatsApp.
 */
export function PickerScrim({ open }: { open: boolean }) {
  return (
    <div
      aria-hidden
      data-picker-scrim={open ? "open" : undefined}
      className={cn(
        "fixed inset-0 z-[25] bg-forest-950/35 transition-opacity duration-200 ease-out max-md:hidden",
        open ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0",
      )}
    />
  );
}
