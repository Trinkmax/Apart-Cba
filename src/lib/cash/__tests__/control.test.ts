import { describe, expect, it } from "vitest";
import { compactDenominations, countFreshness, countTone, countsInBalance, daysAgoLabel, debtState, sumDenominations, totalsByCurrency } from "../control";

describe("punto de partida", () => {
  const anchor = "2026-12-01T19:00:00.000Z"; // 16:00 en Córdoba

  it("sin punto de partida suma todo", () => {
    expect(countsInBalance("2026-05-01T12:00:00Z", "2026-05-01T12:00:00Z", null)).toBe(true);
  });

  it("lo fechado desde el arranque suma", () => {
    expect(countsInBalance("2026-12-01T20:00:00Z", "2026-12-01T20:00:00Z", anchor)).toBe(true);
    expect(countsInBalance("2026-12-05T15:00:00Z", "2026-12-01T10:00:00Z", anchor)).toBe(true);
  });

  it("lo cargado ANTES del arranque ya estaba en el saldo que se escribió", () => {
    expect(countsInBalance("2026-12-01T15:00:00Z", "2026-12-01T15:00:00Z", anchor)).toBe(false);
  });

  it("un gasto de hoy cargado después con fecha sin hora (mediodía) suma", () => {
    expect(countsInBalance("2026-12-01T15:00:00Z", "2026-12-01T22:00:00Z", anchor)).toBe(true);
  });

  it("un pago viejo cargado después no suma: el saldo de arranque ya lo incluía", () => {
    expect(countsInBalance("2026-11-20T15:00:00Z", "2026-12-03T10:00:00Z", anchor)).toBe(false);
  });
});

describe("arqueo", () => {
  it("cuenta billetes y suelto", () => {
    expect(sumDenominations({ "20000": 3, "1000": 2, "100": 0 }, 350.5)).toBe(62_350.5);
    expect(sumDenominations({ "20000": -2, x: 3 } as Record<string, number>)).toBe(0);
  });

  it("guarda sólo los billetes contados", () => {
    expect(compactDenominations({ "20000": 2, "500": 0 })).toEqual({ "20000": 2 });
    expect(compactDenominations({ "500": 0 })).toBeNull();
  });

  it("coincide por menos de medio peso, si no dice si sobra o falta", () => {
    expect(countTone(1000.3, 1000)).toEqual({ tone: "coincide", difference: 0 });
    expect(countTone(1500, 1000)).toEqual({ tone: "sobra", difference: 500 });
    expect(countTone(800, 1000)).toEqual({ tone: "falta", difference: -200 });
  });

  it("frescura del último control", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(countFreshness(null, now)).toEqual({ freshness: "nunca", days: null });
    expect(countFreshness("2026-12-09T12:00:00Z", now).freshness).toBe("al_dia");
    expect(countFreshness("2026-12-05T12:00:00Z", now).freshness).toBe("esta_semana");
    expect(countFreshness("2026-11-01T12:00:00Z", now).freshness).toBe("hace_tiempo");
    expect(daysAgoLabel(0)).toBe("hoy");
    expect(daysAgoLabel(1)).toBe("ayer");
    expect(daysAgoLabel(20)).toBe("hace 2 semanas");
  });
});

describe("deudas", () => {
  const d = { amount: 100_000, due_on: "2026-12-05", cancelled_at: null };

  it("abierta, vencida, saldada y anulada", () => {
    expect(debtState(d, 0, "2026-12-01")).toEqual({ remaining: 100_000, status: "abierta", overdueDays: 0 });
    expect(debtState(d, 40_000, "2026-12-08")).toEqual({ remaining: 60_000, status: "vencida", overdueDays: 3 });
    expect(debtState(d, 100_000, "2026-12-08").status).toBe("saldada");
    expect(debtState(d, 120_000, "2026-12-08").remaining).toBe(0);
    expect(debtState({ ...d, cancelled_at: "2026-12-02T10:00:00Z" }, 0, "2026-12-08").status).toBe("anulada");
  });

  it("totales por moneda con los pesos primero", () => {
    expect(totalsByCurrency([{ amount: 10, currency: "USD" }, { amount: 5, currency: "ARS" }, { amount: 7, currency: "ARS" }, { amount: 0, currency: "EUR" }])).toEqual([
      { currency: "ARS", amount: 12 },
      { currency: "USD", amount: 10 },
    ]);
  });
});
