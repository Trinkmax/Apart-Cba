import { describe, expect, it } from "vitest";
import {
  SETTLEMENT_NOTE_SUGGESTIONS,
  cleanSettlementNote,
  hasSuggestion,
  noteMatches,
  settlementNoteTone,
  settlementNotesOn,
  sortByMonthAndOwner,
  withSuggestion,
} from "../notes";

const [NO_PAY, EXPENSE, SERVICE] = SETTLEMENT_NOTE_SUGGESTIONS;

describe("quién tiene notas", () => {
  it("sólo con Administración encendido y pudiendo editar liquidaciones", () => {
    expect(settlementNotesOn({ admin_enabled: true }, "admin")).toBe(true);
    expect(settlementNotesOn({ admin_enabled: true }, "recepcion")).toBe(true);
    expect(settlementNotesOn({ admin_enabled: false }, "admin")).toBe(false);
  });

  it("el propietario con usuario nunca: puede ver su liquidación, no lo que se anota sobre ella", () => {
    expect(settlementNotesOn({ admin_enabled: true }, "owner_view")).toBe(false);
    expect(settlementNotesOn({ admin_enabled: true }, "limpieza")).toBe(false);
  });
});

describe("cómo se guarda", () => {
  it("saca espacios y renglones de más, y deja los que puso la persona", () => {
    expect(cleanSettlementNote("  Falta la luz  \r\n\r\n\r\n\r\nPreguntar a Juan \n")).toBe(
      "Falta la luz\n\nPreguntar a Juan",
    );
  });

  it("vacía o sólo espacios = sin nota", () => {
    expect(cleanSettlementNote("")).toBe("");
    expect(cleanSettlementNote(" \n\t ")).toBe("");
  });

  it("una sugerencia sin completar pierde los dos puntos; lo que escribió la persona no se toca", () => {
    expect(cleanSettlementNote(withSuggestion("", EXPENSE))).toBe("Falta un gasto");
    expect(cleanSettlementNote(withSuggestion(withSuggestion("", EXPENSE), NO_PAY))).toBe(
      "Falta un gasto\nNo corresponde pagar",
    );
    expect(cleanSettlementNote("Falta un gasto: la luz")).toBe("Falta un gasto: la luz");
    expect(cleanSettlementNote("Falta:\n- luz\n- gas")).toBe("Falta:\n- luz\n- gas");
  });

  it("limpiar dos veces da lo mismo: el navegador y el servidor comparan ese texto", () => {
    for (const raw of ["  a\r\nb  ", "Falta un servicio: ", "x\n\n\n\ny", ""]) {
      const once = cleanSettlementNote(raw);
      expect(cleanSettlementNote(once)).toBe(once);
    }
  });
});

describe("sugerencias", () => {
  it("en blanco queda sola; con algo escrito se suma abajo", () => {
    expect(withSuggestion("", NO_PAY)).toBe("No corresponde pagar");
    expect(withSuggestion("", SERVICE)).toBe("Falta un servicio: ");
    expect(withSuggestion("Cobró él ", NO_PAY)).toBe("Cobró él\nNo corresponde pagar");
  });

  it("deja de ofrecerse la que ya está escrita, aunque la hayan tipeado distinto", () => {
    expect(hasSuggestion("NO  CORRESPONDE pagar", NO_PAY)).toBe(true);
    expect(hasSuggestion("Falta un gasto: luz", EXPENSE)).toBe(true);
    expect(hasSuggestion("Falta un gasto: luz", SERVICE)).toBe(false);
    expect(hasSuggestion("", NO_PAY)).toBe(false);
  });
});

describe("color", () => {
  it.each([
    "No corresponde pagar",
    "NO CORRESPONDE PAGO",
    "no corresponde",
    "Ojo: no pagar hasta que mande la factura",
    "No hay que pagarle",
    "no se le paga este mes",
    "No transferir todavía",
    "Cobró directo.\nNo corresponde pagar",
  ])("«%s» dice que no se paga", (body) => {
    expect(settlementNoteTone(body)).toBe("stop");
  });

  it.each([
    "Falta un gasto: la luz",
    "Falta cargar la limpieza",
    "El huésped no pagó las expensas",
    "No cargué el service del aire",
    "Ya no falta nada, se puede pagar",
    "Anoté el pago de octubre",
  ])("«%s» es algo pendiente", (body) => {
    expect(settlementNoteTone(body)).toBe("todo");
  });
});

describe("buscador", () => {
  const note = { body: "Falta un gasto: la luz de Güemes", by: null, at: null };

  it("encuentra palabras sueltas, sin importar acentos ni mayúsculas", () => {
    expect(noteMatches(note, "falta luz")).toBe(true);
    expect(noteMatches(note, "GUEMES")).toBe(true);
    expect(noteMatches(note, "falta gas natural")).toBe(false);
  });

  it("sin nota no encuentra nada", () => {
    expect(noteMatches(undefined, "luz")).toBe(false);
  });
});

describe("orden de la lista", () => {
  const row = (period_year: number, period_month: number, full_name: string) => ({
    period_year,
    period_month,
    owner: { full_name },
  });

  it("el mes más nuevo primero y, adentro, por nombre (con espacios, acentos y mayúsculas de por medio)", () => {
    const rows = [
      row(2026, 10, "Zulema"),
      row(2026, 11, "MIGUEL"),
      row(2027, 1, "Ana"),
      row(2026, 11, " Horacio "),
      row(2026, 11, "Ángela"),
      row(2026, 11, "andrea"),
    ];
    expect(sortByMonthAndOwner(rows).map((r) => r.owner.full_name.trim())).toEqual([
      "Ana",
      "andrea",
      "Ángela",
      "Horacio",
      "MIGUEL",
      "Zulema",
    ]);
  });

  it("no cambia según cómo vengan las filas, ni toca el arreglo que recibe", () => {
    const rows = [row(2026, 11, "B"), row(2026, 11, "A")];
    expect(sortByMonthAndOwner([...rows].reverse())).toEqual(sortByMonthAndOwner(rows));
    expect(rows[0].owner.full_name).toBe("B");
  });
});
