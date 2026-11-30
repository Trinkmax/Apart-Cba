/**
 * Tipos de comprobante de ARCA (ex AFIP) y cómo se escriben. Puro.
 *
 * El código (`CbteTipo`) es el que usan el QR fiscal, los web services y la
 * exportación de «Mis Comprobantes»: es la única forma confiable de saber si
 * algo es una factura o una nota de crédito.
 */
import type { DocKind, DocLetter, FiscalQr } from "./types";

export type CbteInfo = { code: number; label: string; kind: DocKind; letter: DocLetter | null };

const T = (code: number, label: string, kind: DocKind, letter: DocLetter | null): CbteInfo => ({ code, label, kind, letter });

export const CBTE_TYPES: readonly CbteInfo[] = [
  T(1, "Factura A", "factura", "A"),
  T(2, "Nota de débito A", "nota_debito", "A"),
  T(3, "Nota de crédito A", "nota_credito", "A"),
  T(4, "Recibo A", "recibo", "A"),
  T(6, "Factura B", "factura", "B"),
  T(7, "Nota de débito B", "nota_debito", "B"),
  T(8, "Nota de crédito B", "nota_credito", "B"),
  T(9, "Recibo B", "recibo", "B"),
  T(11, "Factura C", "factura", "C"),
  T(12, "Nota de débito C", "nota_debito", "C"),
  T(13, "Nota de crédito C", "nota_credito", "C"),
  T(15, "Recibo C", "recibo", "C"),
  T(19, "Factura E", "factura", "E"),
  T(20, "Nota de débito E", "nota_debito", "E"),
  T(21, "Nota de crédito E", "nota_credito", "E"),
  // Desde el 1/12/2025 (RG 5762) los ex «M» son «A con leyenda: operación sujeta a retención».
  T(51, "Factura A sujeta a retención", "factura", "M"),
  T(52, "Nota de débito A sujeta a retención", "nota_debito", "M"),
  T(53, "Nota de crédito A sujeta a retención", "nota_credito", "M"),
  T(54, "Recibo A sujeto a retención", "recibo", "M"),
  T(81, "Tique factura A", "ticket", "A"),
  T(82, "Tique factura B", "ticket", "B"),
  T(83, "Tique", "ticket", null),
  T(109, "Tique C", "ticket", "C"),
  T(110, "Tique nota de crédito", "nota_credito", null),
  T(111, "Tique factura C", "ticket", "C"),
  T(112, "Tique nota de crédito A", "nota_credito", "A"),
  T(113, "Tique nota de crédito B", "nota_credito", "B"),
  T(114, "Tique nota de crédito C", "nota_credito", "C"),
  T(115, "Tique nota de débito A", "nota_debito", "A"),
  T(116, "Tique nota de débito B", "nota_debito", "B"),
  T(117, "Tique nota de débito C", "nota_debito", "C"),
  T(201, "Factura de crédito electrónica A", "factura", "A"),
  T(202, "Nota de débito electrónica A", "nota_debito", "A"),
  T(203, "Nota de crédito electrónica A", "nota_credito", "A"),
  T(206, "Factura de crédito electrónica B", "factura", "B"),
  T(207, "Nota de débito electrónica B", "nota_debito", "B"),
  T(208, "Nota de crédito electrónica B", "nota_credito", "B"),
  T(211, "Factura de crédito electrónica C", "factura", "C"),
  T(212, "Nota de débito electrónica C", "nota_debito", "C"),
  T(213, "Nota de crédito electrónica C", "nota_credito", "C"),
];

const BY_CODE = new Map(CBTE_TYPES.map((t) => [t.code, t]));

export function cbteInfo(code: number | null | undefined): CbteInfo | null {
  if (code === null || code === undefined) return null;
  return BY_CODE.get(Number(code)) ?? null;
}

const BASE_CODE: Partial<Record<DocKind, Partial<Record<DocLetter, number>>>> = {
  factura: { A: 1, B: 6, C: 11, E: 19, M: 51 },
  nota_debito: { A: 2, B: 7, C: 12, E: 20, M: 52 },
  nota_credito: { A: 3, B: 8, C: 13, E: 21, M: 53 },
  recibo: { A: 4, B: 9, C: 15, M: 54 },
  ticket: { A: 81, B: 82, C: 111 },
};

/** El código de ARCA para «Factura B», «Nota de crédito C»… null si no hay uno (un ticket común). */
export function cbteCodeFor(kind: DocKind | null | undefined, letter: DocLetter | null | undefined): number | null {
  if (!kind || !letter) return null;
  return BASE_CODE[kind]?.[letter] ?? null;
}

/** Los tipos que emite cada condición frente al IVA (para no preguntarle a ARCA por los que no puede). */
export function cbteCodesForTaxCondition(condition: string | null | undefined): number[] {
  if (condition === "monotributo" || condition === "exento") return [11, 12, 13];
  if (condition === "responsable_inscripto") return [1, 2, 3, 6, 7, 8];
  return [1, 2, 3, 6, 7, 8, 11, 12, 13];
}

export const DOC_KIND_LABEL: Record<DocKind, string> = {
  factura: "Factura",
  nota_credito: "Nota de crédito",
  nota_debito: "Nota de débito",
  recibo: "Recibo",
  ticket: "Ticket",
  boleta_servicio: "Boleta de servicio",
  otro: "Otro comprobante",
};

/** "00003-00001234" (5 dígitos de punto de venta, 8 de número). */
export function formatCbteNumber(pointOfSale: number | null | undefined, number: number | null | undefined): string | null {
  if (number === null || number === undefined) return null;
  const n = String(Math.trunc(Number(number))).padStart(8, "0");
  if (pointOfSale === null || pointOfSale === undefined) return n;
  return `${String(Math.trunc(Number(pointOfSale))).padStart(5, "0")}-${n}`;
}

type DocLike = {
  cbte_tipo?: number | null;
  doc_kind?: DocKind | null;
  letter?: DocLetter | null;
  point_of_sale?: number | null;
  number?: number | null;
};

/** "Factura B 00003-00001234", "Ticket", "Boleta de servicio". */
export function docTitle(doc: DocLike): string {
  const info = cbteInfo(doc.cbte_tipo);
  const kind = info?.label ?? (doc.doc_kind ? `${DOC_KIND_LABEL[doc.doc_kind]}${doc.letter ? ` ${doc.letter}` : ""}` : "Comprobante");
  const numberText = formatCbteNumber(doc.point_of_sale, doc.number);
  return numberText ? `${kind} ${numberText}` : kind;
}

/** Una nota de crédito resta: lo facturado de verdad es facturas + débitos − créditos. */
export function isCreditNote(doc: { cbte_tipo?: number | null; doc_kind?: DocKind | null }): boolean {
  const info = cbteInfo(doc.cbte_tipo);
  return (info?.kind ?? doc.doc_kind) === "nota_credito";
}

export function signedTotal(doc: { cbte_tipo?: number | null; doc_kind?: DocKind | null; total_amount?: number | string | null }): number {
  const total = Number(doc.total_amount ?? 0);
  if (!Number.isFinite(total)) return 0;
  return isCreditNote(doc) ? -Math.abs(total) : total;
}

// ── QR fiscal (RG 4892/2020) ─────────────────────────────────────────────────

const QR_CURRENCY: Record<string, string> = { PES: "ARS", DOL: "USD", "060": "EUR", "012": "BRL", "011": "UYU", "033": "CLP" };

/** "PES" → "ARS". Lo desconocido se devuelve tal cual (la revisión lo muestra). */
export function qrCurrency(moneda: string | null | undefined): string | null {
  if (!moneda) return null;
  return QR_CURRENCY[moneda.toUpperCase()] ?? null;
}

function decodeBase64(input: string): string | null {
  try {
    let b64 = input.trim().replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4 !== 0) b64 += "=";
    const binary = atob(b64);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return null;
  }
}

function intOrNull(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v.trim()) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function floatOrNull(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v.trim().replace(",", ".")) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * Lee el contenido de un QR fiscal: la URL de ARCA con `?p=<base64>` (o el
 * base64 / el JSON solos). Devuelve null si no es un QR de comprobante: un QR
 * de pago o de un menú no tiene `cuit` + `nroCmp`.
 */
export function parseFiscalQr(text: string | null | undefined): FiscalQr | null {
  if (!text) return null;
  let payload = text.trim();
  if (!payload || payload.length > 4000) return null;

  const pMatch = /[?&]p=([^&#\s]+)/.exec(payload);
  if (pMatch) {
    try {
      payload = decodeURIComponent(pMatch[1]);
    } catch {
      payload = pMatch[1];
    }
  }
  const json = payload.startsWith("{") ? payload : decodeBase64(payload);
  if (!json) return null;

  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    raw = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  const cuit = String(raw.cuit ?? "").replace(/\D/g, "");
  const nroCmp = intOrNull(raw.nroCmp);
  if (cuit.length !== 11 || nroCmp === null) return null;

  const fecha = typeof raw.fecha === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.fecha) ? raw.fecha : null;
  const codAutDigits = String(raw.codAut ?? "").replace(/\D/g, "");
  const tipoCodAut = raw.tipoCodAut === "E" || raw.tipoCodAut === "A" ? raw.tipoCodAut : null;
  const nroDocRec = String(raw.nroDocRec ?? "").replace(/\D/g, "");

  return {
    ver: intOrNull(raw.ver),
    fecha,
    cuit,
    ptoVta: intOrNull(raw.ptoVta),
    tipoCmp: intOrNull(raw.tipoCmp),
    nroCmp,
    importe: floatOrNull(raw.importe),
    moneda: typeof raw.moneda === "string" ? raw.moneda.toUpperCase() : null,
    ctz: floatOrNull(raw.ctz),
    tipoDocRec: intOrNull(raw.tipoDocRec),
    nroDocRec: nroDocRec && nroDocRec !== "0" ? nroDocRec : null,
    tipoCodAut,
    codAut: codAutDigits.length === 14 ? codAutDigits : null,
  };
}

/** Tipos de documento del receptor que usa ARCA. */
export const RECEIVER_DOC_TYPE: Record<number, string> = { 80: "CUIT", 86: "CUIL", 87: "CDI", 96: "DNI", 94: "Pasaporte", 99: "Consumidor final" };
