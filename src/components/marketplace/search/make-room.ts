/**
 * Lugar para los paneles de los buscadores en pantallas bajas.
 *
 * Un calendario de dos meses mide unos 450 px. En una notebook (600 px de alto)
 * muchas veces no entra ni debajo ni arriba del campo que lo abre, y quedaba
 * cortado contra el borde. Si el campo se mueve con la página, alcanza con
 * bajarla un poco antes de abrir.
 */

/** Lo que tapa el encabezado fijo (72 px) más un poco de aire. */
export const HEADER_INSET = 84;

/** Aire entre el panel y el borde de la ventana. */
export const PANEL_MARGIN = 12;

/** Separación entre el campo y su panel. */
export const PANEL_OFFSET = 10;

/**
 * Cuántos píxeles hay que bajar la página para que un panel de `need` px entre
 * debajo de su campo. 0 = ya entra (debajo o arriba), no se mueve nada. Nunca
 * baja tanto como para esconder el campo detrás del encabezado: si ni así
 * entra, el panel scrollea adentro.
 */
export function scrollToFit({
  anchorTop,
  anchorBottom,
  viewportHeight,
  need,
  topInset = HEADER_INSET,
}: {
  /** Bordes del campo respecto de la ventana. */
  anchorTop: number;
  anchorBottom: number;
  viewportHeight: number;
  /** Alto del panel entero. */
  need: number;
  topInset?: number;
}): number {
  const below = viewportHeight - PANEL_MARGIN - anchorBottom - PANEL_OFFSET;
  const above = anchorTop - PANEL_OFFSET - topInset;
  if (below >= need || above >= need) return 0;
  return Math.max(0, Math.round(Math.min(need - below, anchorTop - topInset)));
}

/** Desplazamiento suave, salvo que la persona haya pedido menos movimiento. */
export function calmScroll(): ScrollBehavior {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
}

/**
 * Baja la página lo necesario y avisa cuando está por llegar (los últimos
 * píxeles se encadenan con la entrada del panel). Si ya entra, avisa al toque.
 */
export function makeRoomFor(anchor: HTMLElement | null, need: number): Promise<void> {
  if (!anchor) return Promise.resolve();
  const rect = anchor.getBoundingClientRect();
  const delta = scrollToFit({
    anchorTop: rect.top,
    anchorBottom: rect.bottom,
    viewportHeight: window.innerHeight,
    need,
  });
  if (delta === 0) return Promise.resolve();

  const limit = document.documentElement.scrollHeight - window.innerHeight;
  const target = Math.min(window.scrollY + delta, limit);
  const behavior = calmScroll();
  window.scrollTo({ top: target, behavior });
  if (behavior === "instant") return Promise.resolve();

  return new Promise((resolve) => {
    const startedAt = performance.now();
    const check = () => {
      const arriving = Math.abs(target - window.scrollY) < 32;
      // El tope es por si la persona frena el desplazamiento con la rueda.
      if (arriving || performance.now() - startedAt > 600) resolve();
      else requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
}
