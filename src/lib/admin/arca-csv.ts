/**
 * «Mis Comprobantes» de ARCA (emitidos y recibidos) → comprobantes. Puro.
 *
 * ARCA no ofrece un web service para listar lo emitido por «Comprobantes en
 * línea» ni lo recibido: lo único que hay es esta exportación (CSV o Excel).
 * El formato cambió varias veces (columnas de IVA por alícuota, el tipo como
 * código o como «11 - Factura C», fechas en dos formatos), así que se lee por
 * el NOMBRE de cada columna y no por su posición.
 */
import { CBTE_TYPES, cbteInfo } from "./comprobantes";
import { cleanCuit } from "./cuit";
import { columnIndex, findTable, foldKey, parseAmountLoose, parseDateLoose } from "./tabular";
import type { DocDirection, VatLine } from "./types";

export type ArcaCsvRow = {
  issue_date: string;
  cbte_tipo: number;
  point_of_sale: number;
  number: number;
  number_to: number | null;
  cae: string | null;
  counterpart_doc_type: number | null;
  counterpart_doc: string | null;
  counterpart_name: string | null;
  currency: string;
  exchange_rate: number | null;
  net: number | null;
  untaxed: number | null;
  exempt: number | null;
  other_taxes: number | null;
  vat: number | null;
  total: number;
  vat_breakdown: VatLine[];
};

export type ParsedArcaCsv =
  | { ok: true; direction: DocDirection; rows: ArcaCsvRow[]; skipped: number; from: string | null; to: string | null }
  | { ok: false; error: string };

const H = {
  date: ["fecha de emision", "fecha emision", "fecha"],
  type: ["tipo de comprobante", "tipo comprobante", "tipo"],
  pos: ["punto de venta", "pto de venta", "pto vta"],
  from: ["numero desde", "numero de comprobante", "nro desde", "numero"],
  to: ["numero hasta", "nro hasta"],
  cae: ["cod autorizacion", "codigo de autorizacion", "cae"],
  // La contraparte: en los recibidos es el emisor; en los emitidos, el receptor.
  issuerDocType: ["tipo doc emisor", "tipo doc vendedor"],
  issuerDoc: ["nro doc emisor", "nro doc vendedor"],
  issuerName: ["denominacion emisor", "denominacion vendedor"],
  receiverDocType: ["tipo doc receptor", "tipo doc comprador"],
  receiverDoc: ["nro doc receptor", "nro doc comprador"],
  receiverName: ["denominacion receptor", "denominacion comprador"],
  rate: ["tipo cambio", "tipo de cambio"],
  currency: ["moneda"],
  net: ["imp neto gravado", "neto gravado total", "imp neto gravado total", "importe neto gravado"],
  untaxed: ["imp neto no gravado", "neto no gravado", "importe neto no gravado"],
  exempt: ["imp op exentas", "op exentas", "importe op exentas"],
  other: ["otros tributos"],
  vat: ["iva", "total iva", "imp iva"],
  total: ["imp total", "importe total", "total"],
} as const;

const KNOWN = Object.values(H).flat();

const DOC_TYPE: Record<string, number> = { cuit: 80, cuil: 86, cdi: 87, dni: 96, pasaporte: 94, "consumidor final": 99, "otro": 99 };

function parseCbteType(value: string): number | null {
  const v = value.trim();
  const leading = /^(\d{1,3})\b/.exec(v);
  if (leading && cbteInfo(Number(leading[1]))) return Number(leading[1]);
  const folded = foldKey(v);
  const hit = CBTE_TYPES.find((t) => foldKey(t.label) === folded);
  return hit?.code ?? null;
}

/** El tipo de cambio viene con 3 o 6 decimales («1,000»): ahí la coma nunca es de miles. */
function parseRate(value: string): number | null {
  const v = value.trim();
  if (!v) return null;
  const n = Number(v.includes(",") ? v.replace(/\./g, "").replace(",", ".") : v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseCurrency(value: string): string {
  const v = value.trim().toUpperCase();
  if (!v || v === "$" || v === "PES" || v === "ARS" || v === "PESOS") return "ARS";
  if (v === "DOL" || v === "USD" || v === "U$S" || v === "US$" || v.includes("DOLAR")) return "USD";
  if (v === "060" || v === "EUR" || v.includes("EURO")) return "EUR";
  return v.length === 3 ? v : "ARS";
}

/** Lee una exportación de «Mis Comprobantes» (CSV o Excel). La dirección sale de los encabezados. */
export function parseArcaComprobantes(rows: string[][]): ParsedArcaCsv {
  const table = findTable(rows, KNOWN);
  if (!table) return { ok: false, error: "No parece una exportación de «Mis Comprobantes»: no encontré sus columnas." };
  const h = table.headers;
  const folded = h.map(foldKey);
  const col = {
    date: columnIndex(h, H.date),
    type: columnIndex(h, H.type),
    pos: columnIndex(h, H.pos),
    from: columnIndex(h, H.from),
    to: columnIndex(h, H.to),
    cae: columnIndex(h, H.cae),
    docType: -1,
    doc: -1,
    name: -1,
    rate: columnIndex(h, H.rate),
    currency: columnIndex(h, H.currency),
    net: columnIndex(h, H.net),
    untaxed: columnIndex(h, H.untaxed),
    exempt: columnIndex(h, H.exempt),
    other: columnIndex(h, H.other),
    vat: columnIndex(h, H.vat),
    total: columnIndex(h, H.total),
  };
  if (col.date < 0 || col.type < 0 || col.pos < 0 || col.from < 0 || col.total < 0) {
    return { ok: false, error: "A la exportación le faltan columnas (fecha, tipo, punto de venta, número e importe total)." };
  }
  // Los recibidos traen al emisor (y desde 2025 también el documento del receptor, que somos
  // nosotros); los emitidos sólo al receptor. Manda la «Denominación».
  const issuerName = columnIndex(h, H.issuerName);
  const receiverName = columnIndex(h, H.receiverName);
  if (issuerName < 0 && receiverName < 0) {
    return { ok: false, error: "No pude saber si son comprobantes emitidos o recibidos (falta la columna «Denominación» del emisor o del receptor)." };
  }
  const direction: DocDirection = issuerName >= 0 ? "recibido" : "emitido";
  col.name = direction === "recibido" ? issuerName : receiverName;
  col.docType = columnIndex(h, direction === "recibido" ? H.issuerDocType : H.receiverDocType);
  col.doc = columnIndex(h, direction === "recibido" ? H.issuerDoc : H.receiverDoc);

  // Columnas de IVA por alícuota: «IVA 21%» y «Neto Grav. IVA 21%».
  const vatCols: Array<{ rate: number; amount: number; base: number }> = [];
  const rateOf = (f: string, prefix: string): number | null => {
    const m = new RegExp(`^${prefix} (\\d+)(?: (\\d+))?\\s?%$`).exec(f);
    return m ? Number(m[2] ? `${m[1]}.${m[2]}` : m[1]) : null;
  };
  folded.forEach((f, i) => {
    const rate = rateOf(f, "iva");
    if (rate !== null) {
      const baseIndex = folded.findIndex((g) => rateOf(g, "neto grav iva") === rate || rateOf(g, "imp neto gravado iva") === rate);
      vatCols.push({ rate, amount: i, base: baseIndex });
    }
  });

  const at = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "") : "");
  const out: ArcaCsvRow[] = [];
  let skipped = 0;
  let from: string | null = null;
  let to: string | null = null;

  for (const r of table.records) {
    const date = parseDateLoose(at(r, col.date));
    const tipo = parseCbteType(at(r, col.type));
    const pos = parseAmountLoose(at(r, col.pos));
    const number = parseAmountLoose(at(r, col.from));
    const total = parseAmountLoose(at(r, col.total));
    if (!date || tipo === null || pos === null || number === null || total === null) {
      skipped++;
      continue;
    }
    const docTypeRaw = at(r, col.docType).trim();
    const docTypeNum = /^\d+$/.test(docTypeRaw) ? Number(docTypeRaw) : (DOC_TYPE[foldKey(docTypeRaw)] ?? null);
    const docDigits = at(r, col.doc).replace(/\D/g, "");
    const cae = at(r, col.cae).replace(/\D/g, "");
    const numberTo = parseAmountLoose(at(r, col.to));
    const breakdown: VatLine[] = [];
    for (const v of vatCols) {
      const amount = parseAmountLoose(at(r, v.amount));
      const base = v.base >= 0 ? parseAmountLoose(at(r, v.base)) : null;
      if ((amount !== null && Math.abs(amount) > 0.004) || (base !== null && Math.abs(base) > 0.004)) {
        breakdown.push({ rate: v.rate, base: base !== null ? Math.abs(base) : null, amount: Math.abs(amount ?? 0) });
      }
    }
    const abs = (i: number) => {
      const n = parseAmountLoose(at(r, i));
      return n === null ? null : Math.abs(n);
    };
    out.push({
      issue_date: date.ymd,
      cbte_tipo: tipo,
      point_of_sale: Math.trunc(pos),
      number: Math.trunc(number),
      number_to: numberTo !== null && Math.trunc(numberTo) !== Math.trunc(number) ? Math.trunc(numberTo) : null,
      cae: cae.length === 14 ? cae : null,
      counterpart_doc_type: docTypeNum,
      counterpart_doc: docDigits && docDigits !== "0" ? (cleanCuit(docDigits) ?? docDigits) : null,
      counterpart_name: at(r, col.name).replace(/\s+/g, " ").trim() || null,
      currency: parseCurrency(at(r, col.currency)),
      exchange_rate: col.rate >= 0 ? parseRate(at(r, col.rate)) : null,
      net: abs(col.net),
      untaxed: abs(col.untaxed),
      exempt: abs(col.exempt),
      other_taxes: abs(col.other),
      vat: abs(col.vat),
      total: Math.abs(total),
      vat_breakdown: breakdown,
    });
    if (!from || date.ymd < from) from = date.ymd;
    if (!to || date.ymd > to) to = date.ymd;
  }
  if (out.length === 0) return { ok: false, error: "La exportación no trae comprobantes que pueda leer." };
  return { ok: true, direction, rows: out, skipped, from, to };
}
