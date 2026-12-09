import { describe, expect, it } from "vitest";
import { cleanCuit, cuitKind, formatCuit, isValidCuit } from "../cuit";
import { cbteCodeFor, cbteInfo, docTitle, formatCbteNumber, parseFiscalQr, qrCurrency, signedTotal } from "../comprobantes";
import { findTable, foldKey, parseAmountLoose, parseDateLoose, parseDelimited, sniffDelimiter, stableHash } from "../tabular";
import { DEFAULT_CATEGORIES, EXPENSE_CASH_CATEGORIES, CATEGORY_GROUPS, findCategoryByName, suggestCategory } from "../categories";
import { guessHolders } from "../holders";
import { addMonths, daysBetween, lastMonths, monthBounds, monthLabel, monthRangeIso, percentChange, resolveMonth } from "../periods";
import { activeAdminSection, ADMIN_BASE } from "../nav";
import { parseArcaComprobantes } from "../arca-csv";

describe("CUIT", () => {
  it("valida el dígito verificador", () => {
    expect(isValidCuit("30-71234567-1")).toBe(true);
    expect(isValidCuit("30-71234567-2")).toBe(false);
    expect(isValidCuit("20-12345678-6")).toBe(true);
    expect(isValidCuit("30500010912")).toBe(true); // Banco Nación
    expect(isValidCuit("3050001091")).toBe(false);
    expect(isValidCuit(null)).toBe(false);
  });

  it("limpia y formatea", () => {
    expect(cleanCuit(" 30-50001091-2 ")).toBe("30500010912");
    expect(cleanCuit("123")).toBeNull();
    expect(formatCuit("30500010912")).toBe("30-50001091-2");
    expect(formatCuit("abc")).toBe("abc");
    expect(cuitKind("30500010912")).toBe("sociedad");
    expect(cuitKind("20123456786")).toBe("persona");
  });
});

describe("comprobantes", () => {
  it("conoce los tipos y arma el título", () => {
    expect(cbteInfo(11)?.label).toBe("Factura C");
    expect(cbteInfo(13)?.kind).toBe("nota_credito");
    expect(cbteCodeFor("factura", "B")).toBe(6);
    expect(cbteCodeFor("ticket", null)).toBeNull();
    expect(formatCbteNumber(3, 1234)).toBe("00003-00001234");
    expect(docTitle({ cbte_tipo: 6, point_of_sale: 3, number: 1234 })).toBe("Factura B 00003-00001234");
    expect(docTitle({ doc_kind: "boleta_servicio" })).toBe("Boleta de servicio");
  });

  it("una nota de crédito resta", () => {
    expect(signedTotal({ cbte_tipo: 13, total_amount: 1000 })).toBe(-1000);
    expect(signedTotal({ cbte_tipo: 11, total_amount: "2500.50" })).toBe(2500.5);
  });

  it("lee el QR fiscal de ARCA", () => {
    const payload = {
      ver: 1,
      fecha: "2026-11-20",
      cuit: 30500010912,
      ptoVta: 3,
      tipoCmp: 6,
      nroCmp: 1234,
      importe: 45200.5,
      moneda: "PES",
      ctz: 1,
      tipoDocRec: 80,
      nroDocRec: 20123456786,
      tipoCodAut: "E",
      codAut: 76123456789012,
    };
    const b64 = Buffer.from(JSON.stringify(payload)).toString("base64");
    const qr = parseFiscalQr(`https://www.afip.gob.ar/fe/qr/?p=${b64}`);
    expect(qr).toMatchObject({
      cuit: "30500010912",
      ptoVta: 3,
      tipoCmp: 6,
      nroCmp: 1234,
      importe: 45200.5,
      fecha: "2026-11-20",
      tipoCodAut: "E",
      codAut: "76123456789012",
      nroDocRec: "20123456786",
    });
    expect(qrCurrency(qr?.moneda)).toBe("ARS");
    // El mismo contenido con el dominio nuevo y en base64 url-safe sin relleno.
    const urlSafe = b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(parseFiscalQr(`https://www.arca.gob.ar/fe/qr/?p=${urlSafe}`)?.nroCmp).toBe(1234);
  });

  it("un QR que no es de un comprobante no se confunde", () => {
    expect(parseFiscalQr("https://mpago.la/2abc")).toBeNull();
    expect(parseFiscalQr("00020101021143...")).toBeNull();
    expect(parseFiscalQr("")).toBeNull();
    expect(parseFiscalQr(`https://www.afip.gob.ar/fe/qr/?p=${Buffer.from('{"cuit":1}').toString("base64")}`)).toBeNull();
  });
});

describe("planillas", () => {
  it("adivina el separador", () => {
    expect(sniffDelimiter('a;b;c\n1;"x;y";3')).toBe(";");
    expect(sniffDelimiter("a,b,c\n1,2,3")).toBe(",");
    expect(sniffDelimiter("a\tb\n1\t2")).toBe("\t");
  });

  it("lee CSV con comillas, saltos adentro y BOM", () => {
    const rows = parseDelimited('﻿fecha;detalle;importe\n01/11/2026;"Pago ""luz""; EPEC";"-1.234,50"\n\n02/11/2026;"dos\nlíneas";10');
    expect(rows).toEqual([
      ["fecha", "detalle", "importe"],
      ["01/11/2026", 'Pago "luz"; EPEC', "-1.234,50"],
      ["02/11/2026", "dos\nlíneas", "10"],
    ]);
  });

  it("lee importes como los escriba cualquiera", () => {
    expect(parseAmountLoose("1.234,56")).toBe(1234.56);
    expect(parseAmountLoose("1,234.56")).toBe(1234.56);
    expect(parseAmountLoose("$ 1.234")).toBe(1234);
    expect(parseAmountLoose("12.345.678")).toBe(12345678);
    expect(parseAmountLoose("1234.5")).toBe(1234.5);
    expect(parseAmountLoose("1234,5")).toBe(1234.5);
    expect(parseAmountLoose("(500,00)")).toBe(-500);
    expect(parseAmountLoose("500,00-")).toBe(-500);
    expect(parseAmountLoose("-US$ 300")).toBe(-300);
    expect(parseAmountLoose("")).toBeNull();
    expect(parseAmountLoose("s/d")).toBeNull();
    expect(parseAmountLoose("Pesos 100")).toBe(100);
    expect(parseAmountLoose(42)).toBe(42);
  });

  it("lee fechas en cualquier orden razonable", () => {
    expect(parseDateLoose("31/12/2026")).toEqual({ ymd: "2026-12-31", time: null });
    expect(parseDateLoose("5-1-26 14:30")).toEqual({ ymd: "2026-01-05", time: "14:30:00" });
    expect(parseDateLoose("2026-11-20T14:02:11.000-03:00")?.ymd).toBe("2026-11-20");
    expect(parseDateLoose("20261120")).toEqual({ ymd: "2026-11-20", time: null });
    // 12/25 no puede ser día/mes: es mes/día.
    expect(parseDateLoose("12/25/2026")?.ymd).toBe("2026-12-25");
    expect(parseDateLoose("31/02/2026")).toBeNull();
    expect(parseDateLoose("hola")).toBeNull();
    // Serie de Excel: 46000 = 09/12/2025.
    expect(parseDateLoose(46000)?.ymd).toBe("2025-12-09");
  });

  it("encuentra la tabla aunque haya un resumen arriba", () => {
    const t = findTable(
      [
        ["Resumen de cuenta", "", ""],
        ["Saldo inicial", "1000", ""],
        ["Fecha", "Descripción", "Importe"],
        ["01/11/2026", "algo", "10"],
      ],
      ["fecha", "descripcion", "importe"],
    );
    expect(t?.headerIndex).toBe(2);
    expect(t?.records).toHaveLength(1);
  });

  it("normaliza encabezados y hashea estable", () => {
    expect(foldKey("Cód. Autorización")).toBe("cod autorizacion");
    expect(foldKey("IVA 10,5%")).toBe("iva 10 5%");
    expect(stableHash("a|b")).toBe(stableHash("a|b"));
    expect(stableHash("a|b")).not.toBe(stableHash("a|c"));
    expect(stableHash("x")).toHaveLength(16);
  });
});

describe("rubros", () => {
  // Los gastos se etiquetan con etiquetas de gasto (las de ingreso son aparte).
  const cats = DEFAULT_CATEGORIES.filter((c) => c.kind === "gasto").map((c, i) => ({ id: `c${i}`, name: c.name, keywords: c.keywords, active: true, display_order: i }));
  const nameOf = (text: string) => {
    const s = suggestCategory(text, cats);
    return s ? cats.find((c) => c.id === s.categoryId)?.name : null;
  };

  it("el catálogo es coherente", () => {
    const names = DEFAULT_CATEGORIES.map((c) => c.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    for (const c of DEFAULT_CATEGORIES) {
      if (c.kind === "gasto") expect(CATEGORY_GROUPS).toContain(c.group_key);
      expect(EXPENSE_CASH_CATEGORIES).toContain(c.cash_category);
      expect(c.name.length).toBeLessThanOrEqual(60);
    }
    // Todos los grupos tienen al menos un rubro.
    for (const g of CATEGORY_GROUPS) expect(DEFAULT_CATEGORIES.some((c) => c.group_key === g)).toBe(true);
  });

  it("reconoce los gastos reales de un negocio de alquileres", () => {
    expect(nameOf("Lavanderia pdo octubre")).toBe("Lavandería");
    expect(nameOf("Pago wifi oficina")).toBe("Internet y cable");
    expect(nameOf("Pago 2 oficinas")).toBe("Alquiler de oficina");
    expect(nameOf("Ubers y fotocopias septiembre")).toBe("Movilidad y trámites");
    expect(nameOf("Desinfección cucarachas")).toBe("Fumigación y desinfección");
    expect(nameOf("2 juegos de sabanas")).toBe("Blanquería y equipamiento");
    expect(nameOf("Pago sueldo Lourdes contenido.")).toBe("Sueldos");
    expect(nameOf("Ani 11 hs trabajadas")).toBe("Horas y jornales");
    expect(nameOf("Bono Debo mes de septiembre")).toBe("Bonos y premios");
    expect(nameOf("Reparación de calefón")).toBe("Mantenimiento y arreglos");
    expect(nameOf("COPIA LLAVE")).toBe("Llaves y cerrajería");
    expect(nameOf("Pago marketing Lourdes.")).toBe("Publicidad y marketing");
    expect(nameOf("Factura EPEC noviembre")).toBe("Luz");
  });

  it("no inventa: una palabra adentro de otra no cuenta", () => {
    // «gas» no está en «gastos», «te» no está en «techo».
    expect(nameOf("gastos varios del mes")).toBeNull();
    expect(nameOf("xyz")).toBeNull();
    expect(nameOf("")).toBeNull();
  });

  it("busca un rubro por nombre", () => {
    expect(findCategoryByName("lavandería", cats)?.name).toBe("Lavandería");
    expect(findCategoryByName("LUZ", cats)?.name).toBe("Luz");
    expect(findCategoryByName("no existe", cats)).toBeNull();
  });
});

describe("titulares", () => {
  it("propone los titulares de las cuentas de Apart CBA", () => {
    const names = [
      "AGUS NX",
      "AGUS PERSONAY PAY ",
      "APARTCBA SAS",
      "BBVA FRANCES MATI ",
      "BRUBANK GLORIA",
      "BRUBANK MAURI",
      "BRUBANK MIGUEL",
      "DOLAR APP MATI",
      "DOLAR APP MIGUEL",
      "DOLARAPP MATI PESOS ",
      "DOLARAPP MIGUEL PESOS ",
      "EFECTIVO",
      "NX NICOLAS",
      "OTRAS CUENTAS EXTERNAS ",
      "PERSONAL PAY  MATI ",
    ];
    const accounts = names.map((name, i) => ({ id: `a${i}`, name }));
    const g = guessHolders(accounts);
    const byName = Object.fromEntries(g.holders.map((h) => [h.name, h]));
    expect(g.holders[0]).toMatchObject({ name: "Apartcba SAS", kind: "sociedad" });
    expect(Object.keys(byName).sort()).toEqual(["Agus", "Apartcba SAS", "Gloria", "Mati", "Mauri", "Miguel", "Nicolas"]);
    expect(byName.Mati.accountIds).toHaveLength(4);
    expect(byName.Agus.accountIds).toHaveLength(2); // «PERSONAY» es un typo de la billetera, no una persona
    expect(byName.Miguel.accountIds).toHaveLength(3);
    // «EFECTIVO» y «OTRAS CUENTAS EXTERNAS» no dicen de quién son.
    expect(g.unassigned.sort()).toEqual(["a11", "a13"]);
  });

  it("no inventa personas con palabras que describen la cuenta", () => {
    // Las cuentas de la organización de demostración: ninguna dice de quién es.
    const names = ["Caja chica Nueva Córdoba", "Banco Galicia - CC ARS", "Mercado Pago", "Caja fuerte USD", "Santander - CA USD", "Binance USDT", "Tarjeta corporativa", "Brubank Sucursal Zarlanga"];
    const g = guessHolders(names.map((name, i) => ({ id: `a${i}`, name })));
    expect(g.holders).toEqual([]);
    expect(g.unassigned).toHaveLength(names.length);
  });

  it("una palabra desconocida que se repite entre cuentas sí es alguien", () => {
    const g = guessHolders([
      { id: "1", name: "Brubank Zarlanga" },
      { id: "2", name: "Ualá Zarlanga" },
      { id: "3", name: "Galicia Juan Pérez" },
    ]);
    expect(g.holders.map((h) => [h.name, h.accountIds.length])).toEqual([["Zarlanga", 2], ["Juan", 1]]);
  });

  it("una cuenta que nombra a la sociedad o a la organización va a la sociedad", () => {
    const withMark = guessHolders([
      { id: "1", name: "APARTCBA SAS" },
      { id: "2", name: "Mercado Pago apartcba" },
      { id: "3", name: "Brubank Mati" },
    ]);
    expect(withMark.holders).toHaveLength(2);
    expect(withMark.holders[0]).toMatchObject({ name: "Apartcba SAS", kind: "sociedad", accountIds: ["1", "2"] });

    const byOrg = guessHolders(
      [
        { id: "1", name: "Viaggiato Galicia" },
        { id: "2", name: "MP viaggiato" },
        { id: "3", name: "Brubank Anto" },
        { id: "4", name: "Efectivo" },
      ],
      { orgName: "Viaggiato" },
    );
    expect(byOrg.holders[0]).toMatchObject({ name: "Viaggiato", kind: "sociedad", accountIds: ["1", "2"] });
    expect(byOrg.holders[1]).toMatchObject({ name: "Anto", kind: "persona" });
    expect(byOrg.unassigned).toEqual(["4"]);
    // «Apart CBA» escrito junto en la cuenta sigue siendo la organización.
    expect(guessHolders([{ id: "1", name: "MP apartcba" }], { orgName: "Apart CBA" }).holders[0]).toMatchObject({ name: "Apart CBA", kind: "sociedad" });
  });

  it("entiende S.A.S. con puntos y no inventa con nombres vacíos", () => {
    const g = guessHolders([
      { id: "1", name: "Galicia Viaggiato S.A.S." },
      { id: "2", name: "Mercado Pago" },
    ]);
    expect(g.holders).toHaveLength(1);
    expect(g.holders[0]).toMatchObject({ name: "Galicia Viaggiato SAS", kind: "sociedad" });
    expect(g.unassigned).toEqual(["2"]);
  });
});

describe("períodos", () => {
  it("mueve y delimita meses", () => {
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(addMonths("2026-11", 2)).toBe("2027-01");
    expect(monthBounds("2028-02")).toEqual({ first: "2028-02-01", last: "2028-02-29", days: 29 });
    expect(lastMonths("2026-11", 3)).toEqual(["2026-09", "2026-10", "2026-11"]);
    expect(monthLabel("2026-11", { capitalize: true })).toBe("Noviembre 2026");
    expect(daysBetween("2026-11-28", "2026-12-02")).toBe(4);
  });

  it("el mes pedido nunca es futuro ni basura", () => {
    expect(resolveMonth("2026-10", "2026-11-30")).toBe("2026-10");
    expect(resolveMonth("2027-01", "2026-11-30")).toBe("2026-11");
    expect(resolveMonth("2026-13", "2026-11-30")).toBe("2026-11");
    expect(resolveMonth(undefined, "2026-11-30")).toBe("2026-11");
  });

  it("el mes es el de Córdoba, no el de UTC", () => {
    const r = monthRangeIso("2026-11", "America/Argentina/Cordoba");
    expect(r.fromIso).toBe("2026-11-01T03:00:00.000Z");
    expect(r.toIso).toBe("2026-12-01T03:00:00.000Z");
  });

  it("compara contra el mes anterior sin dividir por cero", () => {
    expect(percentChange(120, 100)).toBe(20);
    expect(percentChange(50, 100)).toBe(-50);
    expect(percentChange(50, 0)).toBeNull();
  });
});

describe("navegación", () => {
  it("marca la pestaña de cada ruta", () => {
    expect(activeAdminSection(ADMIN_BASE)).toBe("resumen");
    expect(activeAdminSection(`${ADMIN_BASE}/`)).toBe("resumen");
    expect(activeAdminSection(`${ADMIN_BASE}/conciliacion/abc`)).toBe("conciliacion");
    expect(activeAdminSection(`${ADMIN_BASE}/gastos`)).toBe("gastos");
    expect(activeAdminSection("/dashboard/caja")).toBeNull();
  });
});

describe("Mis Comprobantes de ARCA", () => {
  it("lee los emitidos del formato viejo", () => {
    const csv = [
      '"Fecha de Emisión";"Tipo de Comprobante";"Punto de Venta";"Número Desde";"Número Hasta";"Cód. Autorización";"Tipo Doc. Receptor";"Nro. Doc. Receptor";"Denominación Receptor";"Tipo Cambio";"Moneda";"Imp. Neto Gravado";"Imp. Neto No Gravado";"Imp. Op. Exentas";"Otros Tributos";"IVA";"Imp. Total"',
      '"20/11/2026";"11 - Factura C";"3";"1234";"1234";"76123456789012";"DNI";"30123456";"PEREZ JUAN";"1,000";"$";"0,00";"0,00";"0,00";"0,00";"0,00";"150.000,00"',
      '"21/11/2026";"13 - Nota de Crédito C";"3";"15";"15";"76123456789013";"CUIT";"20123456786";"GOMEZ ANA";"1,000";"$";"0,00";"0,00";"0,00";"0,00";"0,00";"20.000,00"',
    ].join("\n");
    const r = parseArcaComprobantes(parseDelimited(csv));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.direction).toBe("emitido");
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({
      issue_date: "2026-11-20",
      cbte_tipo: 11,
      point_of_sale: 3,
      number: 1234,
      number_to: null,
      cae: "76123456789012",
      counterpart_doc_type: 96,
      counterpart_doc: "30123456",
      counterpart_name: "PEREZ JUAN",
      currency: "ARS",
      exchange_rate: 1,
      total: 150000,
    });
    expect(r.rows[1]).toMatchObject({ cbte_tipo: 13, counterpart_doc_type: 80, counterpart_doc: "20123456786", total: 20000 });
    expect(r.from).toBe("2026-11-20");
    expect(r.to).toBe("2026-11-21");
  });

  it("lee los recibidos del formato actual: trae emisor Y receptor, y sigue siendo «recibido»", () => {
    const csv = [
      '"Fecha de Emisión";"Tipo de Comprobante";"Punto de Venta";"Número Desde";"Número Hasta";"Cód. Autorización";"Tipo Doc. Emisor";"Nro. Doc. Emisor";"Denominación Emisor";"Tipo Doc. Receptor";"Nro. Doc. Receptor";"Tipo Cambio";"Moneda";"Imp. Neto Gravado IVA 0%";"IVA 2,5%";"Imp. Neto Gravado IVA 2,5%";"IVA 5%";"Imp. Neto Gravado IVA 5%";"IVA 10,5%";"Imp. Neto Gravado IVA 10,5%";"IVA 21%";"Imp. Neto Gravado IVA 21%";"IVA 27%";"Imp. Neto Gravado IVA 27%";"Imp. Neto Gravado Total";"Imp. Neto No Gravado";"Imp. Op. Exentas";"Otros Tributos";"Total IVA";"Imp. Total"',
      "2026-11-05;1;12;45678;45678;76123456789099;80;30500010912;EPEC;80;30712345671;1,000000;$;0;0;0;0;0;0;0;2100,00;10000,00;540,00;2000,00;12000,00;0;0;300,50;2640,00;14940,50",
      "basura;;;;;;;;;;;;;;;;;;;;;;;;;;;;;",
    ].join("\n");
    const r = parseArcaComprobantes(parseDelimited(csv));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.direction).toBe("recibido");
    expect(r.skipped).toBe(1);
    expect(r.rows[0]).toMatchObject({
      issue_date: "2026-11-05",
      cbte_tipo: 1,
      point_of_sale: 12,
      number: 45678,
      // La contraparte es el EMISOR (el proveedor), no nuestro propio CUIT.
      counterpart_doc_type: 80,
      counterpart_doc: "30500010912",
      counterpart_name: "EPEC",
      exchange_rate: 1,
      net: 12000,
      vat: 2640,
      other_taxes: 300.5,
      total: 14940.5,
    });
    expect(r.rows[0].vat_breakdown).toEqual([
      { rate: 21, base: 10000, amount: 2100 },
      { rate: 27, base: 2000, amount: 540 },
    ]);
  });

  it("lee el Excel: título arriba, «Tipo» como texto y fechas día/mes/año", () => {
    const rows = [
      ["Mis Comprobantes Emitidos - CUIT 30712345671", "", "", "", "", "", "", "", "", "", "", "", "", "", "", ""],
      ["Fecha", "Tipo", "Punto de Venta", "Número Desde", "Número Hasta", "Cód. Autorización", "Tipo Doc. Receptor", "Nro. Doc. Receptor", "Denominación Receptor", "Tipo Cambio", "Moneda", "Neto Grav. IVA 21%", "IVA 21%", "Neto No Gravado", "Op. Exentas", "Imp. Total"],
      ["20/11/2026", "6 - Factura B", "3", "101", "101", "76123456789012", "DNI", "30123456", "PEREZ JUAN", "1", "$", "100000.00", "21000.00", "0", "0", "121000.00"],
    ];
    const r = parseArcaComprobantes(rows);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.direction).toBe("emitido");
    expect(r.rows[0]).toMatchObject({ issue_date: "2026-11-20", cbte_tipo: 6, point_of_sale: 3, number: 101, counterpart_name: "PEREZ JUAN", total: 121000 });
    expect(r.rows[0].vat_breakdown).toEqual([{ rate: 21, base: 100000, amount: 21000 }]);
  });

  it("explica por qué no puede leer un archivo cualquiera", () => {
    const r = parseArcaComprobantes([["nombre", "edad"], ["Juan", "30"]]);
    expect(r.ok).toBe(false);
  });
});
