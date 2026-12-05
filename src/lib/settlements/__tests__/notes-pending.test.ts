import { describe, expect, it } from "vitest";
import type { SettlementNotes } from "../notes";
import {
  confirmNote,
  dropNote,
  receiveNotes,
  startNotes,
  visibleNotes,
  writeNote,
} from "../notes-pending";

const note = (body: string) => ({ body, by: "Lucía", at: "04/12 14:10" });
const seen = (state: Parameters<typeof visibleNotes>[0]) =>
  Object.fromEntries(Object.entries(visibleNotes(state)).map(([id, n]) => [id, n.body]));

describe("lo que se acaba de escribir", () => {
  it("se ve al instante, sin decir quién ni cuándo hasta que el servidor conteste", () => {
    const state = writeNote(startNotes({ a: note("vieja") }), "b", "nueva", 1);
    expect(seen(state)).toEqual({ a: "vieja", b: "nueva" });
    expect(visibleNotes(state).b.by).toBeNull();
  });

  it("borrarla también", () => {
    expect(seen(writeNote(startNotes({ a: note("vieja") }), "a", "", 1))).toEqual({});
  });
});

describe("nunca desaparece entre que se guarda y llega la página nueva", () => {
  const fresh: SettlementNotes = { a: note("nueva") };

  it("contesta el guardado y después llega la página", () => {
    let state = writeNote(startNotes({}), "a", "nueva", 1);
    state = confirmNote(state, "a", 1);
    expect(visibleNotes(state)).toEqual({ a: { body: "nueva", by: "Vos", at: "recién" } });
    state = receiveNotes(state, fresh);
    expect(visibleNotes(state)).toEqual(fresh);
    expect(state.pending).toEqual({});
  });

  it("llega la página y después contesta el guardado", () => {
    let state = writeNote(startNotes({}), "a", "nueva", 1);
    state = receiveNotes(state, fresh);
    expect(seen(state)).toEqual({ a: "nueva" });
    state = confirmNote(state, "a", 1);
    expect(visibleNotes(state)).toEqual(fresh);
    expect(state.pending).toEqual({});
  });

  it("una página armada con la primera no tapa la segunda, que todavía viaja", () => {
    let state = writeNote(startNotes({}), "a", "nueva", 1);
    state = writeNote(state, "b", "otra", 2);
    state = receiveNotes(confirmNote(state, "a", 1), fresh);
    expect(seen(state)).toEqual({ a: "nueva", b: "otra" });
    state = confirmNote(state, "b", 2);
    expect(seen(state)).toEqual({ a: "nueva", b: "otra" });
    state = receiveNotes(state, { ...fresh, b: note("otra") });
    expect(state.pending).toEqual({});
  });

  it("después manda el servidor: si otra persona la cambia, se ve lo suyo", () => {
    let state = receiveNotes(confirmNote(writeNote(startNotes({}), "a", "nueva", 1), "a", 1), fresh);
    state = receiveNotes(state, { a: note("la de Matías") });
    expect(seen(state)).toEqual({ a: "la de Matías" });
  });
});

describe("dos veces la misma, rápido", () => {
  it("manda la última, aunque la primera conteste después", () => {
    let state = writeNote(startNotes({}), "a", "uno", 1);
    state = writeNote(state, "a", "dos", 2);
    expect(seen(confirmNote(state, "a", 1))).toEqual({ a: "dos" });
    expect(seen(dropNote(state, "a", 1))).toEqual({ a: "dos" });
  });
});

describe("si no se guardó", () => {
  it("vuelve a verse la que había", () => {
    const state = writeNote(startNotes({ a: note("vieja") }), "a", "nueva", 1);
    expect(seen(dropNote(state, "a", 1))).toEqual({ a: "vieja" });
  });
});
