import { describe, expect, it } from "vitest";
import { HEADER_INSET, PANEL_MARGIN, PANEL_OFFSET, scrollToFit } from "../make-room";

const CALENDAR = 460;

/** El campo mide 72 px de alto, como el del buscador de la portada. */
function field(top: number) {
  return { anchorTop: top, anchorBottom: top + 72 };
}

describe("scrollToFit", () => {
  it("si el panel entra debajo, la página no se mueve", () => {
    expect(scrollToFit({ ...field(300), viewportHeight: 950, need: CALENDAR })).toBe(0);
  });

  it("si entra arriba, tampoco: se abre hacia arriba, como siempre", () => {
    // Pantalla alta con el buscador abajo: 590 px libres arriba del campo.
    expect(scrollToFit({ ...field(590), viewportHeight: 790, need: CALENDAR })).toBe(0);
  });

  it("notebook de 600 px: baja justo lo que falta para que entre entero", () => {
    const move = scrollToFit({ ...field(395), viewportHeight: 600, need: 380 });
    expect(move).toBeGreaterThan(0);
    // Después de bajar, el panel empieza debajo del campo y termina con aire contra el borde.
    const panelTop = 395 + 72 - move + PANEL_OFFSET;
    expect(panelTop + 380).toBe(600 - PANEL_MARGIN);
  });

  it("el campo nunca queda detrás del encabezado, aunque el panel no entre", () => {
    const move = scrollToFit({ ...field(395), viewportHeight: 480, need: CALENDAR });
    expect(395 - move).toBe(HEADER_INSET);
  });

  it("con el campo ya arriba de todo no hay nada para ganar", () => {
    expect(scrollToFit({ ...field(HEADER_INSET), viewportHeight: 480, need: CALENDAR })).toBe(0);
    expect(scrollToFit({ ...field(40), viewportHeight: 480, need: CALENDAR })).toBe(0);
  });
});
