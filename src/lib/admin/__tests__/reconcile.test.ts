import { describe, expect, it } from "vitest";
import { findCandidates, matchStatement, meaningfulTokens, reconciliationTotals, type MatchLine, type MatchMovement } from "../matching";
import { chargeLabelName } from "../categories";
import { countsForReconcile, openingPosition, reconcileLinesFilter, reconcileStartIso, reconcileStartMonth } from "../reconcile-window";
import {
  MP_REPORT_COLUMNS,
  describeReportWait,
  mpDescriptionKind,
  mpPaymentToLine,
  mpReportDate,
  parseGenericStatement,
  parseMpReleaseReport,
  parseStatementRows,
  pickMpReport,
  planMpReport,
  reportCursorAfterFailure,
} from "../statements";
import { parseDelimited } from "../tabular";

const line = (o: Partial<MatchLine> & { id: string }): MatchLine => ({
  direction: "in",
  amount: 100,
  gross: null,
  occurredAt: "2026-11-10T15:00:00.000Z",
  ...o,
});
const mov = (o: Partial<MatchMovement> & { id: string }): MatchMovement => ({
  direction: "in",
  amount: 100,
  occurredAt: "2026-11-10T18:00:00.000Z",
  ...o,
});

describe("conciliación", () => {
  it("cruza solo lo que coincide al centavo y en fecha", () => {
    const r = matchStatement(
      [line({ id: "l1", amount: 50_000 }), line({ id: "l2", amount: 12_345.67, direction: "out" })],
      [mov({ id: "m1", amount: 50_000 }), mov({ id: "m2", amount: 12_345.67, direction: "out" }), mov({ id: "m3", amount: 999 })],
    );
    expect(r.pairs.map((p) => `${p.lineId}-${p.movementId}`).sort()).toEqual(["l1-m1", "l2-m2"]);
    expect(r.suggestions).toEqual({});
  });

  it("nunca cruza una entrada con una salida", () => {
    const r = matchStatement([line({ id: "l1", direction: "in" })], [mov({ id: "m1", direction: "out" })]);
    expect(r.pairs).toHaveLength(0);
    expect(r.suggestions).toEqual({});
  });

  it("un cobro con comisión coincide por el bruto (lo que pagó el huésped)", () => {
    const r = matchStatement([line({ id: "l1", amount: 94_000, gross: 100_000 })], [mov({ id: "m1", amount: 100_000 })]);
    expect(r.pairs).toEqual([{ lineId: "l1", movementId: "m1", basis: "bruto", dayDiff: 0.1 }]);
  });

  it("fuera de los 3 días no concilia solo: sugiere", () => {
    const r = matchStatement([line({ id: "l1" })], [mov({ id: "m1", occurredAt: "2026-11-16T15:00:00.000Z" })]);
    expect(r.pairs).toHaveLength(0);
    expect(r.suggestions.l1?.[0]).toMatchObject({ movementId: "m1", exact: true, dayDiff: 6 });
  });

  it("un importe parecido se sugiere, no se concilia", () => {
    const r = matchStatement([line({ id: "l1", amount: 100_000 })], [mov({ id: "m1", amount: 100_300 })]);
    expect(r.pairs).toHaveLength(0);
    expect(r.suggestions.l1?.[0]).toMatchObject({ movementId: "m1", exact: false, amountDiff: 300 });
    // Demasiado distinto: ni lo sugiere.
    expect(findCandidates(line({ id: "l1", amount: 100_000 }), [mov({ id: "m1", amount: 110_000 })])).toEqual([]);
  });

  it("cada movimiento se usa una sola vez", () => {
    const r = matchStatement(
      [line({ id: "l1" }), line({ id: "l2" }), line({ id: "l3" })],
      [mov({ id: "m1" }), mov({ id: "m2" })],
    );
    expect(r.pairs).toHaveLength(2);
    expect(new Set(r.pairs.map((p) => p.movementId)).size).toBe(2);
    // El que quedó afuera no tiene movimientos libres para sugerir.
    expect(Object.keys(r.suggestions)).toHaveLength(0);
  });

  it("entre dos iguales, el nombre desempata", () => {
    const r = matchStatement(
      [line({ id: "gomez", counterparty: "Ana Gómez" }), line({ id: "perez", counterparty: "Juan Pérez" })],
      [mov({ id: "m-perez", party: "PEREZ JUAN" }), mov({ id: "m-gomez", description: "Seña reserva Gomez" })],
    );
    expect(r.pairs.map((p) => `${p.lineId}-${p.movementId}`).sort()).toEqual(["gomez-m-gomez", "perez-m-perez"]);
  });

  it("entre dos iguales sin nombre, gana la fecha más cercana", () => {
    const r = matchStatement(
      [line({ id: "l1", occurredAt: "2026-11-10T12:00:00.000Z" })],
      [mov({ id: "lejos", occurredAt: "2026-11-12T12:00:00.000Z" }), mov({ id: "cerca", occurredAt: "2026-11-10T13:00:00.000Z" })],
    );
    expect(r.pairs[0].movementId).toBe("cerca");
  });

  it("las palabras genéricas no cuentan como coincidencia", () => {
    expect([...meaningfulTokens("Pago de reserva", "Transferencia recibida")]).toEqual([]);
    expect([...meaningfulTokens("Seña Gómez 525")]).toEqual(["sena", "gomez"]);
  });

  it("resume cuánto falta explicar", () => {
    const t = reconciliationTotals(
      [
        { match_status: "conciliado", direction: "in", amount: 100 },
        { match_status: "ignorado", direction: "out", amount: 5 },
        { match_status: "pendiente", direction: "in", amount: 40.5 },
        { match_status: "pendiente", direction: "out", amount: 10 },
      ],
      [{ direction: "out", amount: 7 }],
    );
    expect(t).toMatchObject({ lines: 4, matched: 1, ignored: 1, pending: 2, pendingIn: 40.5, pendingOut: 10, orphanMovements: 1, orphanOut: 7, progress: 50 });
    expect(reconciliationTotals([], []).progress).toBe(100);
  });
});

describe("Mercado Pago", () => {
  it("clasifica las descripciones del reporte", () => {
    expect(mpDescriptionKind("payment", "in")).toEqual({ kind: "cobro", label: "Cobro" });
    expect(mpDescriptionKind("payment", "out")).toEqual({ kind: "pago", label: "Pago" });
    expect(mpDescriptionKind("payout", "out").kind).toBe("retiro");
    expect(mpDescriptionKind("refund", "out").kind).toBe("devolucion");
    expect(mpDescriptionKind("tax_iibb_cordoba", "out")).toEqual({ kind: "impuesto", label: "Ingresos Brutos" });
    // Un impuesto sobre un retiro es un impuesto, no un retiro.
    expect(mpDescriptionKind("tax_withholding_payout", "out").kind).toBe("impuesto");
    expect(mpDescriptionKind("fee-release_in_advance", "out").kind).toBe("comision");
    expect(mpDescriptionKind("asset_management_gain", "in").kind).toBe("rendimiento");
  });

  it("lee el reporte de dinero en cuenta", () => {
    const csv = [
      "DATE;SOURCE_ID;EXTERNAL_REFERENCE;RECORD_TYPE;DESCRIPTION;NET_CREDIT_AMOUNT;NET_DEBIT_AMOUNT;GROSS_AMOUNT;MP_FEE_AMOUNT;FINANCING_FEE_AMOUNT;SHIPPING_FEE_AMOUNT;TAXES_AMOUNT;PAYMENT_METHOD;PAYER_NAME;BALANCE_AMOUNT",
      ";;;initial_available_balance;;1000.00;0.00;;;;;;;;",
      "2026-11-10T14:02:11.000-04:00;90001;reserva-1;release;payment;94000.00;0.00;100000.00;-5000.00;0.00;0.00;-1000.00;account_money;Ana Gomez;95000.00",
      "2026-11-11T09:00:00.000-04:00;90002;;release;payout;0.00;50000.00;-50000.00;0.00;0.00;0.00;0.00;;;45000.00",
      "2026-11-11T09:00:01.000-04:00;90002;;release;tax_withholding_payout;0.00;300.00;-300.00;0.00;0.00;0.00;0.00;;;44700.00",
      "2026-11-12T10:00:00.000-04:00;90003;;block;dispute;0.00;2000.00;-2000.00;0.00;0.00;0.00;0.00;;;",
      ";;;total;;95000.00;50300.00;;;;;;;;",
    ].join("\n");
    const r = parseMpReleaseReport(parseDelimited(csv));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.format).toBe("mercadopago");
    expect(r.lines).toHaveLength(3);
    expect(r.lines[0]).toMatchObject({
      source: "mp_reporte",
      external_id: "90001:payment",
      direction: "in",
      amount: 94000,
      gross_amount: 100000,
      fee_amount: 5000,
      tax_amount: 1000,
      kind: "cobro",
      counterparty: "Ana Gomez",
      reference: "reserva-1",
      balance_after: 95000,
    });
    expect(r.lines[0].occurred).toEqual({ iso: "2026-11-10T18:02:11.000Z" });
    // Lo que no es el pago en sí lleva su momento en la clave (ver «claves estables» más abajo).
    expect(r.lines[1]).toMatchObject({ external_id: "90002:payout@2026-11-11T13:00:00Z", direction: "out", amount: 50000, kind: "retiro" });
    expect(r.lines[2]).toMatchObject({ external_id: "90002:tax_withholding_payout@2026-11-11T13:00:01Z", kind: "impuesto", amount: 300 });
    // El bloqueo por un reclamo no es plata que salió.
    expect(r.skipped).toBe(1);
    expect(r.closingBalance).toBe(44700);
  });

  it("un pago de la API y el mismo pago en el reporte caen en el mismo renglón", () => {
    const fromApi = mpPaymentToLine(
      {
        id: 90001,
        status: "approved",
        date_approved: "2026-11-10T14:02:11.000-04:00",
        operation_type: "regular_payment",
        payment_type_id: "account_money",
        currency_id: "ARS",
        collector_id: 555,
        transaction_amount: 100000,
        transaction_details: { net_received_amount: 94000 },
        fee_details: [{ type: "mercadopago_fee", amount: 5000, fee_payer: "collector" }],
        payer: { id: 777, first_name: "Ana", last_name: "Gomez" },
        external_reference: "reserva-1",
      },
      555,
    );
    expect(fromApi).toMatchObject({
      source: "mp_api",
      external_id: "90001:payment",
      direction: "in",
      amount: 94000,
      gross_amount: 100000,
      fee_amount: 5000,
      kind: "cobro",
      counterparty: "Ana Gomez",
      payment_method: "Dinero en cuenta",
    });
  });

  it("lo que no movió plata de esta cuenta no entra", () => {
    const base = { id: 1, date_approved: "2026-11-10T14:02:11.000-04:00", transaction_amount: 100, collector_id: 555 };
    expect(mpPaymentToLine({ ...base, status: "rejected" }, 555)).toBeNull();
    expect(mpPaymentToLine({ ...base, status: "pending" }, 555)).toBeNull();
    expect(mpPaymentToLine({ ...base, status: "approved", collector_id: 999, payer: { id: 888 } }, 555)).toBeNull();
    // Un pago que hizo la cuenta es una salida.
    expect(mpPaymentToLine({ ...base, status: "approved", collector_id: 999, payer: { id: 555 } }, 555)).toMatchObject({ direction: "out", kind: "pago", amount: 100 });
  });
});

describe("extractos de cualquier banco", () => {
  it("lee un extracto con débitos y créditos separados", () => {
    const csv = [
      "Extracto de cuenta;;;;",
      "Fecha;Concepto;Débito;Crédito;Saldo",
      "03/11/2026;Transferencia recibida de GOMEZ ANA;;150.000,00;250.000,00",
      "02/11/2026;Pago EPEC;45.200,50;;100.000,00",
      "01/11/2026;Comisión mantenimiento de cuenta;1.500,00;;145.200,50",
    ].join("\n");
    const r = parseGenericStatement(parseDelimited(csv));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.lines).toHaveLength(3);
    expect(r.lines[0]).toMatchObject({ direction: "in", amount: 150000, kind: "transferencia", balance_after: 250000 });
    expect(r.lines[0].occurred).toEqual({ ymd: "2026-11-03", time: null });
    expect(r.lines[1]).toMatchObject({ direction: "out", amount: 45200.5, kind: "pago" });
    expect(r.lines[2]).toMatchObject({ direction: "out", amount: 1500, kind: "comision" });
    // Viene del más nuevo al más viejo: el saldo de cierre es el del día más reciente.
    expect(r.closingBalance).toBe(250000);
    expect(r.from).toBe("2026-11-01");
    expect(r.to).toBe("2026-11-03");
  });

  it("lee un extracto con una sola columna de importe con signo", () => {
    const csv = ["fecha,descripcion,importe", "2026-11-01,Sueldo Lourdes,-215000", "2026-11-02,Cobro reserva,80000.50"].join("\n");
    const r = parseGenericStatement(parseDelimited(csv));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.lines.map((l) => [l.direction, l.amount])).toEqual([
      ["out", 215000],
      ["in", 80000.5],
    ]);
  });

  it("dos movimientos idénticos el mismo día no se pisan, y reimportar da los mismos ids", () => {
    const csv = ["fecha;detalle;importe", "01/11/2026;Uber;-3500", "01/11/2026;Uber;-3500"].join("\n");
    const a = parseGenericStatement(parseDelimited(csv));
    const b = parseGenericStatement(parseDelimited(csv));
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(new Set(a.lines.map((l) => l.external_id)).size).toBe(2);
    expect(a.lines.map((l) => l.external_id)).toEqual(b.lines.map((l) => l.external_id));
  });

  it("detecta solo si es de Mercado Pago", () => {
    const mp = parseStatementRows(
      parseDelimited("DATE;SOURCE_ID;RECORD_TYPE;DESCRIPTION;NET_CREDIT_AMOUNT;NET_DEBIT_AMOUNT\n2026-11-10T14:02:11.000-04:00;1;release;payment;10;0"),
    );
    expect(mp.ok && mp.format).toBe("mercadopago");
    const other = parseStatementRows(parseDelimited("fecha;detalle;importe\n01/11/2026;x;10"));
    expect(other.ok && other.format).toBe("generico");
  });

  it("dice qué falta cuando no puede", () => {
    expect(parseGenericStatement([["a", "b"], ["1", "2"]])).toMatchObject({ ok: false });
    expect(parseGenericStatement(parseDelimited("fecha;detalle\n01/11/2026;x"))).toMatchObject({ ok: false });
  });
});

describe("reporte de liberaciones de Mercado Pago", () => {
  const EVERY = 12 * 3_600_000;
  const now = Date.parse("2026-12-01T19:00:00.000Z");

  it("manda las fechas en UTC con Z y sin milisegundos", () => {
    expect(mpReportDate("2026-10-01T03:00:00+00:00")).toBe("2026-10-01T03:00:00Z");
    expect(mpReportDate("2026-12-01T18:45:01.789Z")).toBe("2026-12-01T18:45:01Z");
  });

  it("pide sólo columnas que el lector entiende, con el nombre de la API", () => {
    expect(MP_REPORT_COLUMNS).toContain("DATE");
    expect(MP_REPORT_COLUMNS).toContain("NET_DEBIT_AMOUNT");
    expect(MP_REPORT_COLUMNS.every((c) => /^[A-Z_]+$/.test(c))).toBe(true);
  });

  it("el primero cubre desde que se conectó", () => {
    expect(planMpReport({ requestedAt: null, begin: null, end: null, syncFrom: "2026-10-01T03:00:00+00:00" }, now, EVERY)).toEqual({
      due: true,
      begin: "2026-10-01T03:00:00Z",
      end: "2026-12-01T19:00:00Z",
    });
  });

  it("lo que dejaba un rechazo con el código viejo vuelve a pedir la historia, aunque la fecha ya haya pasado", () => {
    // GINEPROMATIAS: conectada el 30/11 20:09, rechazo → begin=sync_from, end=+12 h.
    const legacy = { requestedAt: null, begin: "2026-10-01T03:00:00+00:00", end: "2026-12-01T08:09:59.977+00:00", syncFrom: "2026-10-01T03:00:00+00:00" };
    expect(planMpReport(legacy, now, EVERY)).toMatchObject({ due: true, begin: "2026-10-01T03:00:00Z" });
    // MAMI8489594: el +12 h todavía no llegó y tampoco espera.
    expect(planMpReport({ ...legacy, end: "2026-12-02T06:48:04.969+00:00" }, now, EVERY)).toMatchObject({ due: true });
  });

  it("después de leer uno, espera y pide los últimos días", () => {
    const read = { requestedAt: null, begin: null, end: "2026-12-01T10:00:00Z", syncFrom: "2026-10-01T03:00:00Z" };
    expect(planMpReport(read, now, EVERY)).toEqual({ due: false });
    expect(planMpReport(read, now + 4 * 3_600_000, EVERY)).toMatchObject({ due: true, begin: "2026-11-28T10:00:00Z" });
  });

  it("con uno pedido no pide otro", () => {
    expect(planMpReport({ requestedAt: "2026-12-01T18:00:00Z", begin: "2026-10-01T03:00:00Z", end: "2026-12-01T18:00:00Z", syncFrom: null }, now, EVERY)).toEqual({ due: false });
  });
});

describe("encontrar el archivo del reporte de Mercado Pago", () => {
  // Lo que quedó pedido en una cuenta de Apart CBA el 10/12 (report_requested_at, report_begin, report_end).
  const wanted = { begin: "2026-10-01T03:00:00+00:00", end: "2026-12-10T02:55:01+00:00", requestedAt: "2026-12-10T02:55:01.777+00:00" };
  // Como lo devuelve `/release_report/search`: con el nombre del archivo.
  const file = {
    id: 17001104,
    begin_date: "2026-10-01T03:00:00Z",
    end_date: "2026-12-10T02:55:01Z",
    file_name: "rentos-liberaciones-2026-12-10-025512.csv",
    created_from: "manual",
    date_created: "2026-12-09T23:55:12.000-03:00",
    status: "enabled",
  };
  // Como lo devuelve `/release_report/list` desde 2024: el pedido, sin archivo.
  const task = { id: 99336983670, begin_date: "2026-10-01T03:00:00Z", end_date: "2026-12-10T02:55:01Z", generation_date: "2026-12-09T23:55:02.258-03:00", status: "processed" };

  it("lo encuentra en la búsqueda de archivos", () => {
    expect(pickMpReport([file], wanted)?.file_name).toBe(file.file_name);
  });

  it("la lista de pedidos ya no trae el archivo: con ella sola no hay nada para bajar (era el bug)", () => {
    expect(pickMpReport([task], wanted)).toBeNull();
  });

  it("acepta que Mercado Pago corra el período a días enteros", () => {
    const snapped = { ...file, end_date: "2026-12-10T02:59:59Z", begin_date: "2026-10-01T03:00:00Z" };
    expect(pickMpReport([snapped], wanted)).not.toBeNull();
    const otherPeriod = { ...file, begin_date: "2026-11-07T03:00:00Z" };
    expect(pickMpReport([otherPeriod], wanted)).toBeNull();
  });

  it("no toma un archivo de un pedido anterior ni uno dado de baja", () => {
    expect(pickMpReport([{ ...file, date_created: "2026-12-08T10:00:00.000-03:00" }], wanted)).toBeNull();
    expect(pickMpReport([{ ...file, status: "deleted" }], wanted)).toBeNull();
  });

  it("entre varios, el del período más parecido y después el más nuevo", () => {
    const a = { ...file, file_name: "a.csv", end_date: "2026-12-10T12:00:00Z" };
    const b = { ...file, file_name: "b.csv" };
    const c = { ...file, file_name: "c.csv", date_created: "2026-12-10T00:30:00.000-03:00" };
    expect(pickMpReport([a, b], wanted)?.file_name).toBe("b.csv");
    expect(pickMpReport([b, c], wanted)?.file_name).toBe("c.csv");
  });

  it("dice en qué anda el pedido", () => {
    expect(describeReportWait([{ ...task, status: "pending" }], wanted)).toMatch(/armando/);
    expect(describeReportWait([task], wanted)).toMatch(/ya lo armó/);
    expect(describeReportWait([{ ...task, status: "error" }], wanted)).toMatch(/«error»/);
    expect(describeReportWait([], wanted)).toMatch(/no muestra el pedido/);
  });
});

describe("salidas del reporte de Mercado Pago", () => {
  const header = "DATE,SOURCE_ID,EXTERNAL_REFERENCE,RECORD_TYPE,DESCRIPTION,NET_CREDIT_AMOUNT,NET_DEBIT_AMOUNT,GROSS_AMOUNT,MP_FEE_AMOUNT,FINANCING_FEE_AMOUNT,SHIPPING_FEE_AMOUNT,TAXES_AMOUNT,COUPON_AMOUNT,INSTALLMENTS,PAYMENT_METHOD";

  it("una transferencia recibida cae en el mismo renglón que trajo la API", () => {
    const csv = [header, "2026-12-05T10:00:00.000-03:00,123,,release,money_transfer,5000.00,0.00,5000.00,0.00,0.00,0.00,0.00,0.00,1,account_money"].join("\n");
    const r = parseMpReleaseReport(parseDelimited(csv));
    expect(r.ok && r.lines[0]).toMatchObject({ external_id: "123:payment", direction: "in", kind: "transferencia" });
  });

  it("trae los retiros, los pagos y los impuestos como salidas (con las descripciones del glosario de Mercado Pago)", () => {
    const csv = [
      header,
      "2026-12-05T10:00:00.000-03:00,,,initial_available_balance,,100000.00,0.00,100000.00,0.00,0.00,0.00,0.00,0.00,1,",
      "2026-12-05T11:00:00.000-03:00,201,,release,payout,0.00,50000.00,-50000.00,0.00,0.00,0.00,0.00,0.00,1,",
      "2026-12-05T11:00:00.000-03:00,201,,available_balance,pre_payout_201,100000.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00,1,",
      "2026-12-05T12:00:00.000-03:00,202,,release,payment,0.00,8000.00,-8000.00,0.00,0.00,0.00,0.00,0.00,1,account_money",
      "2026-12-05T13:00:00.000-03:00,204,,release,tax_withholding_collector,0.00,120.00,-120.00,0.00,0.00,0.00,0.00,0.00,1,",
      "2026-12-05T13:05:00.000-03:00,205,,release,tax_withdholding,0.00,300.00,-300.00,0.00,0.00,0.00,0.00,0.00,1,",
    ].join("\n");
    const r = parseMpReleaseReport(parseDelimited(csv));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // El renglón de saldo antes/después de un retiro (`available_balance`) no es plata que se movió.
    expect(r.lines.map((l) => [l.external_id, l.direction, l.kind, l.description, l.amount])).toEqual([
      ["201:payout@2026-12-05T14:00:00Z", "out", "retiro", "Retiro o transferencia", 50000],
      ["202:payment", "out", "pago", "Pago", 8000],
      ["204:tax_withholding_collector@2026-12-05T16:00:00Z", "out", "impuesto", "Impuesto a los débitos y créditos", 120],
      // `tax_withdholding` (así lo escribe Mercado Pago): retenciones de Ingresos Brutos.
      ["205:tax_withdholding@2026-12-05T16:05:00Z", "out", "impuesto", "Ingresos Brutos", 300],
    ]);
  });

  it("lo que Mercado Pago reserva y suelta no es un pago ni un cobro", () => {
    const csv = [
      header,
      "2026-12-05T10:00:00.000-03:00,301,,release,reserve_for_payment,0.00,8000.00,-8000.00,0.00,0.00,0.00,0.00,0.00,1,",
      "2026-12-05T10:05:00.000-03:00,301,,release,payment,0.00,8000.00,-8000.00,0.00,0.00,0.00,0.00,0.00,1,account_money",
      "2026-12-05T10:05:01.000-03:00,301,,release,reserve_for_payment,8000.00,0.00,8000.00,0.00,0.00,0.00,0.00,0.00,1,",
      "2026-12-06T09:00:00.000-03:00,302,,release,reserve_for_debt_payment,0.00,2500.00,-2500.00,0.00,0.00,0.00,0.00,0.00,1,",
    ].join("\n");
    const r = parseMpReleaseReport(parseDelimited(csv));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.lines.map((l) => [l.external_id, l.kind, l.description])).toEqual([
      ["301:reserve_for_payment@2026-12-05T13:00:00Z", "otro", "Plata reservada por Mercado Pago"],
      ["301:payment", "pago", "Pago"],
      ["301:reserve_for_payment@2026-12-05T13:05:01Z", "otro", "Reserva liberada"],
      ["302:reserve_for_debt_payment@2026-12-06T12:00:00Z", "otro", "Plata reservada por Mercado Pago"],
    ]);
  });

  it("claves estables entre reportes que se pisan: la segunda devolución, sola en el reporte siguiente, no se toma por la primera", () => {
    const first = parseMpReleaseReport(parseDelimited([header, "2026-12-02T10:00:00.000-03:00,400,,release,refund,0.00,1000.00,-1000.00,0.00,0.00,0.00,0.00,0.00,1,"].join("\n")));
    const later = parseMpReleaseReport(parseDelimited([header, "2026-12-09T10:00:00.000-03:00,400,,release,refund,0.00,500.00,-500.00,0.00,0.00,0.00,0.00,0.00,1,"].join("\n")));
    const again = parseMpReleaseReport(parseDelimited([header, "2026-12-02T10:00:00.000-03:00,400,,release,refund,0.00,1000.00,-1000.00,0.00,0.00,0.00,0.00,0.00,1,", "2026-12-09T10:00:00.000-03:00,400,,release,refund,0.00,500.00,-500.00,0.00,0.00,0.00,0.00,0.00,1,"].join("\n")));
    if (!first.ok || !later.ok || !again.ok) throw new Error("no leyó");
    expect(later.lines[0].external_id).not.toBe(first.lines[0].external_id);
    expect(again.lines.map((l) => l.external_id)).toEqual([first.lines[0].external_id, later.lines[0].external_id]);
  });

  it("un reporte vacío se da por leído; uno con plata que no se pudo leer, no", () => {
    const empty = parseMpReleaseReport(parseDelimited([header, ",,,initial_available_balance,,100.00,0.00,,,,,,,,", ",,,total,,100.00,0.00,,,,,,,,"].join("\n")));
    expect(empty).toMatchObject({ ok: false, empty: true });
    const broken = parseMpReleaseReport(parseDelimited([header, "2026-12-05T10:00:00.000-03:00,,,release,payout,0.00,500.00,-500.00,0.00,0.00,0.00,0.00,0.00,1,"].join("\n")));
    expect(broken.ok).toBe(false);
    expect(broken.ok === false && broken.empty).toBeFalsy();
  });
});

describe("el cursor del reporte de Mercado Pago", () => {
  const EVERY = 6 * 3_600_000;
  const now = Date.parse("2026-12-10T20:00:00Z");

  it("un pedido de los últimos días que se abandona vuelve a pedirse desde el mismo punto (no salta días ni vuelve a octubre)", () => {
    const begin = "2026-12-07T02:55:01Z";
    const after = reportCursorAfterFailure(begin);
    expect(after).toEqual({ report_requested_at: null, report_begin: null, report_end: "2026-12-10T02:55:01.000Z" });
    expect(planMpReport({ requestedAt: null, begin: after.report_begin, end: after.report_end, syncFrom: "2026-10-01T03:00:00Z" }, now, EVERY)).toMatchObject({ due: true, begin });
  });

  it("el primero (la historia) también vuelve a pedirse desde que se conectó", () => {
    const after = reportCursorAfterFailure("2026-10-01T03:00:00+00:00");
    expect(planMpReport({ requestedAt: null, begin: after.report_begin, end: after.report_end, syncFrom: "2026-10-01T03:00:00Z" }, now, EVERY)).toMatchObject({ due: true, begin: "2026-10-01T03:00:00Z" });
    expect(reportCursorAfterFailure(null)).toEqual({ report_requested_at: null, report_begin: null, report_end: null });
  });
});

describe("etiqueta de lo que cobra la billetera sola", () => {
  it("propone la etiqueta por el renglón (con lo que escribe mpDescriptionKind)", () => {
    expect(chargeLabelName("comision", "Comisión")).toBe("Comisiones de cobro");
    expect(chargeLabelName("impuesto", mpDescriptionKind("tax_iibb_cordoba", "out").label)).toBe("Ingresos Brutos");
    expect(chargeLabelName("impuesto", mpDescriptionKind("tax_withholding_iva", "out").label)).toBe("IVA");
    expect(chargeLabelName("impuesto", mpDescriptionKind("tax_withholding_payout", "out").label)).toBe("Gastos bancarios");
    expect(chargeLabelName("impuesto", mpDescriptionKind("tax_credit_debit", "out").label)).toBe("Gastos bancarios");
    expect(chargeLabelName("impuesto", mpDescriptionKind("tax_withdholding", "out").label)).toBe("Ingresos Brutos");
    expect(chargeLabelName("impuesto", "Impuesto")).toBeNull();
    expect(chargeLabelName("pago", "Pago")).toBeNull();
  });
});

describe("desde cuándo se concilia una cuenta", () => {
  const tz = "America/Argentina/Cordoba";
  // Las cuatro cuentas de Mercado Pago de Apart CBA arrancaron el 3/12 a las 14:57.
  const opening = "2026-12-03T17:57:08.212Z";

  it("desde el primer día del mes del saldo inicial, en la hora de la organización", () => {
    expect(reconcileStartIso(opening, tz)).toBe("2026-12-01T03:00:00.000Z");
    expect(reconcileStartMonth(opening, tz)).toBe("2026-12");
    // El 1/12 a las 02:30 UTC todavía es 30/11 en Córdoba: el mes es el de la organización, no el de UTC.
    expect(reconcileStartIso("2026-12-01T02:30:00Z", tz)).toBe("2026-11-01T03:00:00.000Z");
    expect(reconcileStartIso(null, tz)).toBeNull();
  });

  it("octubre y noviembre no cuentan como «sin conciliar»; diciembre sí", () => {
    const start = reconcileStartIso(opening, tz);
    expect(countsForReconcile("2026-11-20T15:00:00Z", start)).toBe(false);
    expect(countsForReconcile("2026-12-01T21:05:13Z", start)).toBe(true);
    expect(countsForReconcile("2026-10-02T12:00:00Z", null)).toBe(true);
  });

  it("arma un solo filtro para las cuentas que arrancan el mismo mes", () => {
    const f = reconcileLinesFilter(
      [
        { id: "a", opening_balance_at: opening },
        { id: "b", opening_balance_at: "2026-12-01T20:00:00Z" },
        { id: "c", opening_balance_at: null },
      ],
      tz,
    );
    expect(f).toBe("and(account_id.in.(a,b),occurred_at.gte.2026-12-01T03:00:00.000Z),account_id.in.(c)");
    expect(reconcileLinesFilter([{ id: "c", opening_balance_at: null }], tz)).toBe("account_id.in.(c)");
    expect(reconcileLinesFilter([], tz)).toBeNull();
  });

  it("lo de antes del saldo inicial ya está en ese saldo; en sus últimas 24 h, cargarlo lo sumaría dos veces", () => {
    expect(openingPosition("2026-12-03T18:00:00Z", opening)).toBeNull();
    // Un cobro del 2/12 22:12, la víspera del arranque.
    expect(openingPosition("2026-12-03T01:12:42Z", opening)).toBe("arranque");
    expect(openingPosition("2026-12-02T01:33:06Z", opening)).toBe("historia");
    expect(openingPosition("2026-12-02T01:33:06Z", null)).toBeNull();
  });
});
