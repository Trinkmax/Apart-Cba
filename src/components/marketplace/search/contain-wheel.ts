/**
 * Para un panel que cuelga de algo `sticky` (el calendario de la ficha): la
 * rueda sobre el panel mueve lo que scrollea adentro o no mueve nada. Nunca la
 * página de atrás, que es lo que pasaba: el panel quedaba clavado y lo que se
 * corría era el texto de la ficha.
 *
 * Se usa como ref: `<PopoverContent ref={containWheel}>`. `overscroll-contain`
 * solo no alcanza: los navegadores lo ignoran cuando el contenido entra entero.
 */
export function containWheel(panel: HTMLElement | null): (() => void) | undefined {
  if (!panel) return undefined;
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey) return; // zoom con la rueda o con dos dedos
    for (let el = e.target as HTMLElement | null; el && panel.contains(el); el = el.parentElement) {
      const scrolls = el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY);
      if (scrolls) return; // scrollea él (y en la punta lo frena overscroll-contain)
    }
    e.preventDefault();
  };
  panel.addEventListener("wheel", onWheel, { passive: false });
  return () => panel.removeEventListener("wheel", onWheel);
}
