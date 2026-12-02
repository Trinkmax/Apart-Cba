"use client";

import { useRef } from "react";
import { X } from "lucide-react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { PANEL_MARGIN, PANEL_OFFSET } from "./make-room";
import { usePickerPopover } from "./stepper";

/**
 * Un panel flotante de la web: nunca más alto que el lugar que tiene (lo mide
 * Radix), con el scroll adentro (`PickerBody`) y lo demás fijo.
 */
export const PICKER_PANEL_CLASS =
  "flex max-h-(--radix-popover-content-available-height) w-auto max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden " +
  "rounded-3xl border-cream-300 bg-paper p-0 font-apart shadow-apart-lg " +
  "duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] data-[state=closed]:duration-150";

/**
 * Un selector que en escritorio es un panel anclado a sus campos y en el
 * teléfono una hoja a pantalla completa con encabezado, cuerpo y pie fijo.
 *
 * El panel nunca es más alto que el lugar que tiene en la ventana: si el
 * contenido no entra, scrollea `PickerBody` y el resto (los botones) queda a la
 * vista. `desktop` se arma con `PickerBody` y, abajo, lo que no tiene que moverse.
 *
 * `modal` es para los campos que viven en una barra fija (/buscar): bajar la
 * página no los mueve, así que mientras el panel está abierto la página se queda
 * quieta. Los que se mueven con la página (la portada) no lo necesitan: si el
 * panel no entra, antes de abrir le hacen lugar (`makeRoomFor`).
 */
export function ResponsivePicker({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  desktop,
  mobile,
  mobileFooter,
  align = "start",
  modal = false,
  contentClassName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Los campos: los dibuja quien lo usa y abren con `onOpenChange(true)`. */
  trigger: React.ReactNode;
  title: string;
  description?: string;
  desktop: React.ReactNode;
  mobile: React.ReactNode;
  mobileFooter?: React.ReactNode;
  align?: "start" | "center" | "end";
  /** Escritorio: con el panel abierto, la página de atrás no scrollea ni recibe clicks. */
  modal?: boolean;
  contentClassName?: string;
}) {
  const isPopover = usePickerPopover();
  const anchorRef = useRef<HTMLDivElement>(null);
  // El campo que abrió el selector: sin PopoverTrigger, Radix devolvía el foco
  // a un trigger que no existe y caía en <body> (el teclado perdía su lugar).
  const returnFocusRef = useRef<HTMLElement | null>(null);

  function rememberField(e: React.SyntheticEvent) {
    const field = (e.target as HTMLElement | null)?.closest?.("button");
    if (field) returnFocusRef.current = field;
  }

  if (isPopover) {
    return (
      <Popover open={open} onOpenChange={onOpenChange} modal={modal}>
        <PopoverAnchor asChild>
          <div ref={anchorRef} onPointerDownCapture={rememberField} onFocusCapture={rememberField}>
            {trigger}
          </div>
        </PopoverAnchor>
        <PopoverContent
          align={align}
          sideOffset={PANEL_OFFSET}
          collisionPadding={PANEL_MARGIN}
          aria-label={title}
          onInteractOutside={(e) => {
            // Click en los propios campos: lo manejan ellos (evita cerrar y reabrir).
            if (anchorRef.current?.contains(e.target as Node)) e.preventDefault();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            // Si el foco ya quedó en otro lado útil (se tocó otro campo), se respeta.
            const active = document.activeElement;
            const content = e.currentTarget instanceof Node ? e.currentTarget : null;
            if (active && active !== document.body && !content?.contains(active)) return;
            const back = returnFocusRef.current;
            (back?.isConnected ? back : anchorRef.current?.querySelector<HTMLElement>("button"))?.focus();
          }}
          className={cn(PICKER_PANEL_CLASS, contentClassName)}
        >
          {desktop}
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <>
      <div ref={anchorRef}>{trigger}</div>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="bottom"
          showCloseButton={false}
          className="h-[100dvh] gap-0 border-0 bg-cream p-0 font-apart"
        >
          <div className="flex items-center justify-between gap-3 border-b border-cream-300 bg-paper px-4 py-3 safe-top">
            <div className="min-w-0">
              <SheetTitle className="font-apart text-lg font-extrabold tracking-[-0.02em] text-forest-700">
                {title}
              </SheetTitle>
              {description ? (
                <SheetDescription className="text-sm text-ink-500">{description}</SheetDescription>
              ) : (
                <SheetDescription className="sr-only">{title}</SheetDescription>
              )}
            </div>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label="Cerrar"
              className="grid size-11 shrink-0 place-items-center rounded-full text-forest-700 outline-none hover:bg-forest-700/[0.06] focus-visible:ring-[3px] focus-visible:ring-forest-500/40"
            >
              <X aria-hidden className="size-5" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5">{mobile}</div>
          {mobileFooter ? (
            <div className="border-t border-cream-300 bg-paper px-4 pt-3 safe-bottom">{mobileFooter}</div>
          ) : null}
        </SheetContent>
      </Sheet>
    </>
  );
}

/** La parte del panel de escritorio que scrollea cuando no entra todo. */
export function PickerBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("scroll-cue min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain p-5 squat:p-4", className)}
      {...props}
    />
  );
}

/** Campo-botón de los buscadores: etiqueta chica arriba, valor abajo. */
export function FieldButton({
  label,
  value,
  placeholder,
  onClick,
  active = false,
  className,
  icon,
  ...rest
}: {
  label: string;
  value: string | null;
  placeholder: string;
  /** Opcional: dentro de un PopoverTrigger el toggle lo maneja Radix. */
  onClick?: () => void;
  active?: boolean;
  className?: string;
  icon?: React.ReactNode;
} & Omit<React.ComponentProps<"button">, "onClick" | "value">) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-haspopup="dialog"
      aria-expanded={active}
      className={cn(
        "flex h-16 w-full min-w-0 items-center gap-3 rounded-2xl px-4 text-left outline-none transition-colors duration-200",
        "focus-visible:ring-[3px] focus-visible:ring-forest-500/40",
        active ? "bg-paper shadow-apart-md ring-1 ring-forest-700/25" : "hover:bg-cream-200/70",
        className,
      )}
      {...rest}
    >
      {/* 1024–1279 px: sin el ícono, para que "Agregá fecha" entre entero. */}
      {icon ? <span className="shrink-0 text-forest-600 lg:max-xl:hidden">{icon}</span> : null}
      <span className="min-w-0">
        <span className="block text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-forest-600">{label}</span>
        <span
          className={cn(
            "block truncate text-[0.9375rem]",
            value ? "font-semibold text-ink-900" : "text-ink-500",
          )}
        >
          {value ?? placeholder}
        </span>
      </span>
    </button>
  );
}
