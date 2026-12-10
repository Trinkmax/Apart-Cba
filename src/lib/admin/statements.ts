/**
 * De un archivo o de la API de Mercado Pago a renglones de extracto
 * (`admin_statement_lines`). Puro: sin base y sin zona horaria (quien llama
 * convierte el día local a un instante).
 *
 * El `external_id` es lo que hace idempotente la importación: el mismo
 * movimiento, venga por la API, por el reporte o por un archivo bajado dos
 * veces, cae en el mismo renglón.
 */
import type { LineKind, LineSource } from "./types";
import { columnIndex, findTable, foldKey, parseAmountLoose, parseDateLoose, stableHash } from "./tabular";

export type NewLine = {
  source: LineSource;
  external_id: string;
  /** Un instante exacto (Mercado Pago) o un día local sin zona (un extracto bancario). */
  occurred: { iso: string } | { ymd: string; time: string | null };
  direction: "in" | "out";
  amount: number;
  gross_amount: number | null;
  fee_amount: number | null;
  tax_amount: number | null;
  /** null = la moneda de la cuenta. */
  currency: string | null;
  kind: LineKind;
  description: string | null;
  counterparty: string | null;
  payment_method: string | null;
  reference: string | null;
  status: string | null;
  balance_after: number | null;
  raw: Record<string, unknown>;
};

export type ParsedStatement =
  | {
      ok: true;
      format: "mercadopago" | "generico";
      lines: NewLine[];
      skipped: number;
      /** Renglones con plata que no se pudieron leer (sin fecha o sin número de operación). */
      unreadable?: number;
      /** Saldo que informa el archivo al final, si lo trae. */
      closingBalance: number | null;
      from: string | null;
      to: string | null;
      columns: Record<string, string>;
    }
  | {
      ok: false;
      error: string;
      /** El archivo se leyó bien y no trae movimientos (no es que no se pudieron leer). */
      empty?: boolean;
    };

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const clean = (s: string | null | undefined, max = 240): string | null => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};

function ymdOf(line: NewLine): string {
  return "iso" in line.occurred ? line.occurred.iso.slice(0, 10) : line.occurred.ymd;
}

function span(lines: NewLine[]): { from: string | null; to: string | null } {
  let from: string | null = null;
  let to: string | null = null;
  for (const l of lines) {
    const d = ymdOf(l);
    if (!from || d < from) from = d;
    if (!to || d > to) to = d;
  }
  return { from, to };
}

// ── Mercado Pago: reporte «Dinero en cuenta» / Liberaciones ──────────────────

const MP = {
  date: ["DATE", "fecha de liberacion", "fecha de liquidacion", "fecha"],
  sourceId: ["SOURCE_ID", "id de operacion en mercado pago", "numero de operacion", "id de operacion"],
  reference: ["EXTERNAL_REFERENCE", "codigo de referencia", "referencia externa"],
  recordType: ["RECORD_TYPE", "tipo de registro"],
  description: ["DESCRIPTION", "descripcion"],
  credit: ["NET_CREDIT_AMOUNT", "monto neto acreditado", "monto neto de credito"],
  debit: ["NET_DEBIT_AMOUNT", "monto neto debitado", "monto neto de debito"],
  gross: ["GROSS_AMOUNT", "monto bruto de la operacion", "monto bruto"],
  fee: ["MP_FEE_AMOUNT", "comision de mercado pago", "comision mas iva", "comision"],
  financingFee: ["FINANCING_FEE_AMOUNT", "comision por ofrecer cuotas sin interes", "costo de financiacion"],
  shippingFee: ["SHIPPING_FEE_AMOUNT", "costo de envio"],
  taxes: ["TAXES_AMOUNT", "impuestos cobrados por retenciones iibb", "impuestos"],
  method: ["PAYMENT_METHOD", "medio de pago"],
  methodType: ["PAYMENT_METHOD_TYPE", "tipo de medio de pago"],
  approved: ["TRANSACTION_APPROVAL_DATE", "fecha de aprobacion"],
  payer: ["PAYER_NAME", "nombre de quien hace el pago", "pagador"],
  balance: ["BALANCE_AMOUNT", "saldo"],
  currency: ["CURRENCY", "moneda"],
  payoutAccount: ["PAYOUT_BANK_ACCOUNT_NUMBER", "cuenta de destino del retiro"],
} as const;

const MP_KNOWN = Object.values(MP).flat();

/** Las columnas que se le piden a Mercado Pago al crear la configuración del reporte: las que este archivo sabe leer. */
export const MP_REPORT_COLUMNS: readonly string[] = Object.values(MP).map((names) => names[0]);

/** Mercado Pago pide las fechas del reporte en UTC, con «Z» y sin milisegundos. */
export function mpReportDate(iso: string): string {
  return new Date(iso).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export type MpReportState = { requestedAt: string | null; begin: string | null; end: string | null; syncFrom: string | null };

/**
 * Qué reporte pedir. Estados de las tres columnas:
 *   - pedido y esperando: `requestedAt` con `begin`/`end`;
 *   - leído hasta `end`: sin `requestedAt` ni `begin`;
 *   - nunca leído: sin `end`, o lo que dejaba el código viejo cuando Mercado
 *     Pago rechazaba el pedido (`begin` y `end` sin `requestedAt`). Ese caso
 *     tiene que volver a pedir DESDE QUE SE CONECTÓ: si no, el primer reporte,
 *     el que trae la historia, no se pide nunca.
 * El primero cubre desde `syncFrom`; después, los últimos días (un movimiento
 * puede liberarse tarde, y el `external_id` evita duplicados).
 */
export function planMpReport(s: MpReportState, nowMs: number, everyMs: number): { due: false } | { due: true; begin: string; end: string } {
  if (s.requestedAt) return { due: false };
  const DAY = 86_400_000;
  const readUntil = !s.begin && s.end ? Date.parse(s.end) : null;
  if (readUntil !== null && nowMs - readUntil < everyMs) return { due: false };
  const from = readUntil !== null ? readUntil - 3 * DAY : s.syncFrom ? Date.parse(s.syncFrom) : nowMs - 45 * DAY;
  return { due: true, begin: mpReportDate(new Date(from).toISOString()), end: mpReportDate(new Date(nowMs).toISOString()) };
}

/**
 * Las tres columnas cuando se abandona un pedido (no apareció, no se pudo
 * leer): vuelven a «leído hasta» `begin + 3 días`, que es exactamente lo que
 * hace que el próximo pedido arranque en el mismo `begin` (planMpReport pide
 * desde 3 días antes de lo leído). Así nunca se saltea un día, y un pedido de
 * los últimos días no vuelve a pedir toda la historia desde que se conectó.
 */
export function reportCursorAfterFailure(begin: string | null): { report_requested_at: null; report_begin: null; report_end: string | null } {
  const b = begin ? Date.parse(begin) : NaN;
  return { report_requested_at: null, report_begin: null, report_end: Number.isFinite(b) ? new Date(b + 3 * 86_400_000).toISOString() : null };
}

/**
 * Un reporte tal como lo devuelve Mercado Pago. Son dos cosas distintas:
 *   - `/v1/account/release_report/search` lista ARCHIVOS: traen `file_name`
 *     (lo único con lo que se baja) y `date_created`;
 *   - `/v1/account/release_report/list` lista PEDIDOS: `status` pending →
 *     processed, `generation_date`, y desde 2024 ya no trae `file_name`. Por
 *     eso el reporte se pedía bien y no se leía nunca (Apart CBA, del 01/12
 *     al 10/12/2026: «esperando» en las cuatro cuentas, ni una salida).
 */
export type MpReportFile = {
  id?: number | string | null;
  file_name?: string | null;
  begin_date?: string | null;
  end_date?: string | null;
  date_created?: string | null;
  generation_date?: string | null;
  status?: string | null;
};

/** El pedido que se está esperando: el período pedido y cuándo se pidió. */
export type MpReportRequest = { begin: string; end: string; requestedAt: string };

/** Mercado Pago puede correr el período a días enteros en la zona del reporte: se acepta hasta un día de diferencia en cada punta. */
const REPORT_SLACK_MS = 26 * 3_600_000;
/** Lo creado antes del pedido es de otro pedido (con un margen para los relojes). */
const REPORT_CLOCK_MS = 10 * 60_000;
const DEAD_REPORT = /^(deleted|disabled|error|failed|rejected|cancell?ed)$/i;

function reportCreatedAt(f: MpReportFile): number {
  return Date.parse(f.date_created ?? f.generation_date ?? "");
}

function reportDistance(f: MpReportFile, wanted: MpReportRequest): number {
  return Math.abs(Date.parse(f.begin_date ?? "") - Date.parse(wanted.begin)) + Math.abs(Date.parse(f.end_date ?? "") - Date.parse(wanted.end));
}

/** ¿Este reporte (archivo o pedido) es el que se pidió? Mismo período (con margen) y creado después del pedido. */
export function isRequestedReport(f: MpReportFile, wanted: MpReportRequest): boolean {
  const begin = Date.parse(f.begin_date ?? "");
  const end = Date.parse(f.end_date ?? "");
  if (!Number.isFinite(begin) || !Number.isFinite(end)) return false;
  if (Math.abs(begin - Date.parse(wanted.begin)) > REPORT_SLACK_MS || Math.abs(end - Date.parse(wanted.end)) > REPORT_SLACK_MS) return false;
  const created = reportCreatedAt(f);
  return !Number.isFinite(created) || created >= Date.parse(wanted.requestedAt) - REPORT_CLOCK_MS;
}

/** El archivo para bajar del reporte pedido: el del período más parecido y, entre iguales, el más nuevo. */
export function pickMpReport(files: readonly MpReportFile[], wanted: MpReportRequest): (MpReportFile & { file_name: string }) | null {
  const ready = files.filter(
    (f): f is MpReportFile & { file_name: string } => typeof f.file_name === "string" && f.file_name.trim() !== "" && !DEAD_REPORT.test(f.status ?? "") && isRequestedReport(f, wanted),
  );
  ready.sort((a, b) => reportDistance(a, wanted) - reportDistance(b, wanted) || (reportCreatedAt(b) || 0) - (reportCreatedAt(a) || 0));
  return ready[0] ?? null;
}

/** En qué anda el pedido, en criollo, para la tarjeta de la cuenta (y para saber qué pasó si no llega). */
export function describeReportWait(tasks: readonly MpReportFile[], wanted: MpReportRequest): string {
  const task = tasks.filter((t) => isRequestedReport(t, wanted)).sort((a, b) => (reportCreatedAt(b) || 0) - (reportCreatedAt(a) || 0))[0];
  if (!task) return "Mercado Pago todavía no muestra el pedido del reporte.";
  const status = (task.status ?? "").trim();
  if (/^(pending|processing|in_progress|waiting)$/i.test(status)) return "Mercado Pago lo está armando.";
  if (/^(processed|enabled|ready|done)$/i.test(status)) return "Mercado Pago ya lo armó; falta que aparezca el archivo.";
  return `Mercado Pago dejó el pedido en «${status || "sin estado"}».`;
}

/** `payment`, `refund`, `tax_iibb_cordoba`… → de qué se trata, en criollo. */
export function mpDescriptionKind(description: string, direction: "in" | "out"): { kind: LineKind; label: string } {
  const d = foldKey(description).replace(/ /g, "_");
  // Plata que Mercado Pago aparta y después suelta (`reserve_for_payment`: un gasto por confirmar;
  // `reserve_for_debt_payment`, `restriction`…): no es un pago ni un cobro. Va antes que todo lo
  // demás porque varias dicen «payment», «refund» o «shipping» y se leían como tales.
  if (d.startsWith("reserve") || d.startsWith("restriction") || d.startsWith("shipping_return")) {
    return { kind: "otro", label: direction === "out" ? "Plata reservada por Mercado Pago" : "Reserva liberada" };
  }
  if (d === "payment" || d.startsWith("pago")) {
    return direction === "in" ? { kind: "cobro", label: "Cobro" } : { kind: "pago", label: "Pago" };
  }
  // Los impuestos van antes que los retiros: `tax_withholding_payout` es un impuesto, no un retiro.
  if (d.startsWith("tax") || d.includes("withdholding") || d.includes("withholding") || d.startsWith("percepcion") || d.startsWith("retencion") || d.startsWith("impuesto")) {
    if (d.includes("iibb") || d.includes("ibcf") || d.includes("ibex")) return { kind: "impuesto", label: "Ingresos Brutos" };
    if (d.includes("iva")) return { kind: "impuesto", label: "Percepción de IVA" };
    if (d.includes("credit_debit") || d.includes("payer") || d.includes("collector") || d.includes("payout") || d.includes("shipping")) {
      return { kind: "impuesto", label: "Impuesto a los débitos y créditos" };
    }
    // `tax_withdholding` (así, sin la h): en Argentina sólo son retenciones de Ingresos Brutos.
    if (d.includes("withdholding") || d.includes("withholding")) return { kind: "impuesto", label: "Ingresos Brutos" };
    return { kind: "impuesto", label: "Impuesto" };
  }
  // `payout` es todo lo que sale a otra cuenta: un retiro al banco o una transferencia a un CBU/CVU.
  if (d.includes("payout") || d.includes("withdraw") || d.startsWith("retiro") || d.startsWith("extraccion")) {
    return { kind: "retiro", label: "Retiro o transferencia" };
  }
  if (d.includes("refund") || d.startsWith("devolucion") || d.includes("shipping_cancel")) {
    return { kind: "devolucion", label: "Devolución" };
  }
  if (d.includes("chargeback") || d.startsWith("contracargo")) return { kind: "devolucion", label: "Contracargo" };
  if (d.includes("mediation") || d.includes("dispute") || d.startsWith("reclamo")) return { kind: "devolucion", label: "Reclamo" };
  if (d.includes("fee") || d.startsWith("shipping") || d.startsWith("comision") || d.startsWith("tarifa") || d.startsWith("costo")) {
    return { kind: "comision", label: "Comisión" };
  }
  if (d.includes("asset_management") || d.startsWith("rendimiento")) return { kind: "rendimiento", label: "Rendimiento" };
  if (d.includes("credit_payment")) return { kind: "pago", label: "Cuota de préstamo" };
  if (d.includes("money_transfer") || d.includes("transfer")) return { kind: "transferencia", label: "Transferencia" };
  return { kind: "otro", label: clean(description, 60) ?? "Movimiento" };
}

/**
 * La clave de un renglón del reporte dentro de su `SOURCE_ID`. El pago en sí
 * (un cobro, un pago o una transferencia) usa `payment`, la misma que el
 * renglón que trajo la API: si no, entraba dos veces. Lo demás (devolución,
 * retiro, impuesto, reserva) lleva su descripción y SU momento: una misma
 * operación puede tener dos devoluciones o una reserva y su liberación en días
 * distintos, y los reportes se piden en ventanas que se pisan; numerarlas por
 * archivo (#2) hacía que la segunda, sola en el reporte siguiente, se tomara
 * por la primera y no entrara nunca.
 */
function mpOperationKey(descriptionRaw: string, kind: LineKind, stamp: string): string {
  const folded = foldKey(descriptionRaw);
  if (kind === "cobro" || kind === "transferencia") return "payment";
  if (kind === "pago" && /^(payment|pago)/.test(folded)) return "payment";
  return `${folded.replace(/ /g, "_") || "mov"}@${stamp}`;
}

function isSummaryRecord(recordType: string): boolean {
  const t = foldKey(recordType);
  if (!t) return false;
  return (
    t.includes("initial") ||
    t.includes("subtotal") ||
    t === "total" ||
    t.includes("available balance") ||
    t.includes("saldo inicial") ||
    t.includes("periodo anterior") ||
    t.includes("saldo disponible")
  );
}

/** Reporte de Mercado Pago (API o bajado a mano) → renglones. */
export function parseMpReleaseReport(rows: string[][]): ParsedStatement {
  const table = findTable(rows, MP_KNOWN);
  if (!table) return { ok: false, error: "No parece un reporte de Mercado Pago: no encontré sus columnas." };
  const h = table.headers;
  const col = {
    date: columnIndex(h, MP.date),
    sourceId: columnIndex(h, MP.sourceId),
    reference: columnIndex(h, MP.reference),
    recordType: columnIndex(h, MP.recordType),
    description: columnIndex(h, MP.description),
    credit: columnIndex(h, MP.credit),
    debit: columnIndex(h, MP.debit),
    gross: columnIndex(h, MP.gross),
    fee: columnIndex(h, MP.fee),
    financingFee: columnIndex(h, MP.financingFee),
    shippingFee: columnIndex(h, MP.shippingFee),
    taxes: columnIndex(h, MP.taxes),
    method: columnIndex(h, MP.method),
    methodType: columnIndex(h, MP.methodType),
    approved: columnIndex(h, MP.approved),
    payer: columnIndex(h, MP.payer),
    balance: columnIndex(h, MP.balance),
    currency: columnIndex(h, MP.currency),
    payoutAccount: columnIndex(h, MP.payoutAccount),
  };
  if (col.date < 0 || col.credit < 0 || col.debit < 0 || col.sourceId < 0) {
    return { ok: false, error: "Al reporte de Mercado Pago le faltan columnas (fecha, operación, acreditado y debitado)." };
  }

  const at = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "") : "");
  const lines: NewLine[] = [];
  const seen = new Map<string, number>();
  let skipped = 0;
  let unreadable = 0;
  let closingBalance: number | null = null;

  for (const r of table.records) {
    const recordType = at(r, col.recordType);
    if (isSummaryRecord(recordType)) {
      // El «total» del final es el saldo disponible al cierre del período.
      if (foldKey(recordType) === "total") {
        const c = parseAmountLoose(at(r, col.credit)) ?? 0;
        const d = parseAmountLoose(at(r, col.debit)) ?? 0;
        if (c || d) closingBalance = r2(c - d);
      }
      continue;
    }
    const credit = Math.abs(parseAmountLoose(at(r, col.credit)) ?? 0);
    const debit = Math.abs(parseAmountLoose(at(r, col.debit)) ?? 0);
    const sourceId = at(r, col.sourceId).trim();
    const date = parseDateLoose(at(r, col.date));
    const net = r2(credit - debit);
    if (Math.abs(net) < 0.005) {
      skipped++;
      continue;
    }
    if (!date || !sourceId) {
      // Plata que se movió y no se pudo leer: que no pase por un reporte vacío.
      skipped++;
      unreadable++;
      continue;
    }
    // Bloqueos y desbloqueos se compensan: no son plata que entró o salió.
    const rt = foldKey(recordType);
    if (rt.includes("block") || rt.includes("bloque")) {
      skipped++;
      continue;
    }

    const direction: "in" | "out" = net > 0 ? "in" : "out";
    const descriptionRaw = at(r, col.description);
    const { kind, label } = mpDescriptionKind(descriptionRaw, direction);
    const rawDate = at(r, col.date);
    const isoLike = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(rawDate) && /(Z|[+-]\d{2}:?\d{2})$/.test(rawDate.trim());
    const occurred: NewLine["occurred"] = isoLike ? { iso: new Date(rawDate.trim()).toISOString() } : { ymd: date.ymd, time: date.time };
    const stamp = "iso" in occurred ? occurred.iso.replace(/\.\d{3}Z$/, "Z") : `${occurred.ymd}${occurred.time ? `T${occurred.time}` : ""}`;
    const baseId = `${sourceId}:${mpOperationKey(descriptionRaw, kind, stamp)}`;
    const n = (seen.get(baseId) ?? 0) + 1;
    seen.set(baseId, n);

    const gross = parseAmountLoose(at(r, col.gross));
    const fee =
      Math.abs(parseAmountLoose(at(r, col.fee)) ?? 0) +
      Math.abs(parseAmountLoose(at(r, col.financingFee)) ?? 0) +
      Math.abs(parseAmountLoose(at(r, col.shippingFee)) ?? 0);
    const taxes = Math.abs(parseAmountLoose(at(r, col.taxes)) ?? 0);
    const payer = clean(at(r, col.payer), 120);
    const payout = clean(at(r, col.payoutAccount), 60);
    const approved = parseDateLoose(at(r, col.approved));
    const balance = parseAmountLoose(at(r, col.balance));
    if (balance !== null && col.balance >= 0) closingBalance = r2(balance);

    lines.push({
      source: "mp_reporte",
      external_id: n === 1 ? baseId : `${baseId}#${n}`,
      occurred,
      direction,
      amount: Math.abs(net),
      gross_amount: gross !== null && Math.abs(gross) > 0.004 ? r2(Math.abs(gross)) : null,
      fee_amount: fee > 0.004 ? r2(fee) : null,
      tax_amount: taxes > 0.004 ? r2(taxes) : null,
      currency: clean(at(r, col.currency), 3)?.toUpperCase() ?? null,
      kind,
      description: label,
      counterparty: payer ?? (kind === "retiro" && payout ? `Cuenta ${payout}` : null),
      payment_method: clean([at(r, col.methodType), at(r, col.method)].filter(Boolean).join(" · "), 80),
      reference: clean(at(r, col.reference), 120),
      status: null,
      balance_after: balance !== null && col.balance >= 0 ? r2(balance) : null,
      raw: { source_id: sourceId, record_type: recordType, description: descriptionRaw, approved: approved?.ymd ?? null },
    });
  }
  if (lines.length === 0) {
    if (unreadable > 0) return { ok: false, error: `No pude leer ${unreadable === 1 ? "un movimiento" : `${unreadable} movimientos`} del reporte (sin fecha o sin número de operación).` };
    return { ok: false, error: "El reporte no trae movimientos en ese período.", empty: true };
  }
  return { ok: true, format: "mercadopago", lines, skipped, unreadable, closingBalance, ...span(lines), columns: { fecha: h[col.date], operacion: h[col.sourceId] } };
}

// ── Mercado Pago: un pago de la API (/v1/payments/search) ────────────────────

export type MpPayment = {
  id: number | string;
  status?: string | null;
  status_detail?: string | null;
  date_created?: string | null;
  date_approved?: string | null;
  operation_type?: string | null;
  payment_method_id?: string | null;
  payment_type_id?: string | null;
  currency_id?: string | null;
  description?: string | null;
  external_reference?: string | null;
  collector_id?: number | string | null;
  transaction_amount?: number | null;
  transaction_amount_refunded?: number | null;
  transaction_details?: { net_received_amount?: number | null; total_paid_amount?: number | null } | null;
  fee_details?: Array<{ type?: string | null; amount?: number | null; fee_payer?: string | null }> | null;
  payer?: {
    id?: number | string | null;
    email?: string | null;
    first_name?: string | null;
    last_name?: string | null;
    identification?: { type?: string | null; number?: string | null } | null;
  } | null;
};

const MP_METHOD_LABEL: Record<string, string> = {
  account_money: "Dinero en cuenta",
  credit_card: "Tarjeta de crédito",
  debit_card: "Tarjeta de débito",
  bank_transfer: "Transferencia",
  ticket: "Efectivo (Rapipago / Pago Fácil)",
  prepaid_card: "Tarjeta prepaga",
  digital_wallet: "Billetera",
};

/** Un pago aprobado → renglón. null si no movió plata de esta cuenta (rechazado, pendiente, ajeno). */
export function mpPaymentToLine(payment: MpPayment, mpUserId: number | string): NewLine | null {
  const status = payment.status ?? "";
  if (!["approved", "refunded", "charged_back", "partially_refunded"].includes(status)) return null;
  const me = String(mpUserId);
  const isCollector = String(payment.collector_id ?? "") === me;
  const isPayer = String(payment.payer?.id ?? "") === me;
  if (!isCollector && !isPayer) return null;
  const direction: "in" | "out" = isCollector ? "in" : "out";

  const gross = Math.abs(Number(payment.transaction_amount ?? 0));
  const net = direction === "in" ? Number(payment.transaction_details?.net_received_amount ?? gross) : Number(payment.transaction_details?.total_paid_amount ?? gross);
  const amount = r2(Math.abs(Number.isFinite(net) && net > 0 ? net : gross));
  if (!(amount > 0)) return null;
  const when = payment.date_approved ?? payment.date_created;
  if (!when || Number.isNaN(Date.parse(when))) return null;

  const fee = (payment.fee_details ?? [])
    .filter((f) => (f.fee_payer ?? "collector") === "collector")
    .reduce((s, f) => s + Math.abs(Number(f.amount ?? 0)), 0);
  const op = payment.operation_type ?? "";
  const kind: LineKind = op === "money_transfer" || op === "account_fund" ? "transferencia" : direction === "in" ? "cobro" : "pago";
  const payerName = clean([payment.payer?.first_name, payment.payer?.last_name].filter(Boolean).join(" "), 120);
  const label =
    clean(payment.description, 120) ??
    (kind === "transferencia" ? (direction === "in" ? "Transferencia recibida" : "Transferencia enviada") : direction === "in" ? "Cobro" : "Pago");

  return {
    source: "mp_api",
    external_id: `${payment.id}:payment`,
    occurred: { iso: new Date(when).toISOString() },
    direction,
    amount,
    gross_amount: gross > 0.004 && Math.abs(gross - amount) > 0.004 ? r2(gross) : null,
    fee_amount: direction === "in" && fee > 0.004 ? r2(fee) : null,
    tax_amount: null,
    currency: payment.currency_id ?? null,
    kind,
    description: label,
    counterparty: direction === "in" ? (payerName ?? clean(payment.payer?.email, 120)) : null,
    payment_method: clean(MP_METHOD_LABEL[payment.payment_type_id ?? ""] ?? payment.payment_type_id ?? payment.payment_method_id, 80),
    reference: clean(payment.external_reference, 120),
    status,
    balance_after: null,
    raw: { id: payment.id, operation_type: op, status_detail: payment.status_detail ?? null, payment_method_id: payment.payment_method_id ?? null },
  };
}

// ── Cualquier extracto (banco, billetera) ────────────────────────────────────

const GENERIC = {
  date: ["fecha", "date", "fecha operacion", "fecha de operacion", "fecha movimiento", "fecha de movimiento", "fecha valor", "dia", "release_date", "fecha de acreditacion", "fecha y hora"],
  description: ["descripcion", "concepto", "detalle", "movimiento", "description", "leyenda", "operacion", "tipo de operacion", "transaction_type", "tipo de movimiento", "motivo"],
  amount: ["importe", "monto", "amount", "valor", "transaction_net_amount", "monto neto", "importe neto", "total"],
  debit: ["debito", "debitos", "debe", "egreso", "egresos", "salida", "salidas", "cargo", "cargos", "retiros", "debito en pesos"],
  credit: ["credito", "creditos", "haber", "ingreso", "ingresos", "entrada", "entradas", "abono", "abonos", "depositos", "credito en pesos"],
  balance: ["saldo", "balance", "partial_balance", "saldo parcial", "saldo disponible"],
  counterparty: ["titular", "contraparte", "origen destino", "origen", "destino", "nombre", "razon social", "destinatario", "ordenante", "beneficiario", "de para"],
  reference: ["referencia", "comprobante", "nro de comprobante", "numero de comprobante", "nro operacion", "numero de operacion", "id", "codigo", "reference_id", "nro", "numero"],
  type: ["tipo", "debito credito", "d c", "sentido"],
  currency: ["moneda", "currency", "divisa"],
} as const;

const GENERIC_KNOWN = Object.values(GENERIC).flat();

function typeDirection(value: string): "in" | "out" | null {
  const t = foldKey(value);
  if (!t) return null;
  if (/^(deb|egre|sal|d$|db$|pago|compra|retiro|extrac|out)/.test(t)) return "out";
  if (/^(cre|ingr|ent|c$|cr$|dep|cobro|acredit|in$)/.test(t)) return "in";
  return null;
}

function guessKind(description: string | null, direction: "in" | "out"): LineKind {
  const d = foldKey(description);
  if (/transf|cvu|cbu|debin|envio de dinero/.test(d)) return "transferencia";
  if (/extrac|retiro|cajero/.test(d)) return "retiro";
  if (/devolu|reintegro|reverso|contracargo/.test(d)) return "devolucion";
  if (/impuesto|iibb|ingresos brutos|percep|retenc|sircreb|ley 25413|debitos y creditos|\biva\b/.test(d)) return "impuesto";
  if (/comision|mantenimiento de cuenta|cargo por|arancel/.test(d)) return "comision";
  if (/rendimiento|interes ganado|intereses ganados/.test(d)) return "rendimiento";
  return direction === "in" ? "cobro" : "pago";
}

/** Un extracto de cualquier banco o billetera → renglones, adivinando las columnas por su nombre. */
export function parseGenericStatement(rows: string[][]): ParsedStatement {
  const table = findTable(rows, GENERIC_KNOWN);
  if (!table) {
    return { ok: false, error: "No encontré una tabla con fecha e importe. Probá exportar el extracto como CSV o Excel." };
  }
  const h = table.headers;
  const col = {
    date: columnIndex(h, GENERIC.date),
    description: columnIndex(h, GENERIC.description),
    amount: columnIndex(h, GENERIC.amount),
    debit: columnIndex(h, GENERIC.debit),
    credit: columnIndex(h, GENERIC.credit),
    balance: columnIndex(h, GENERIC.balance),
    counterparty: columnIndex(h, GENERIC.counterparty),
    reference: columnIndex(h, GENERIC.reference),
    type: columnIndex(h, GENERIC.type),
    currency: columnIndex(h, GENERIC.currency),
  };
  if (col.date < 0) return { ok: false, error: "No encontré la columna de la fecha." };
  const split = col.debit >= 0 || col.credit >= 0;
  if (!split && col.amount < 0) return { ok: false, error: "No encontré la columna del importe (ni débitos y créditos)." };

  const at = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "") : "");
  const lines: NewLine[] = [];
  const seen = new Map<string, number>();
  let skipped = 0;
  let closingBalance: number | null = null;

  for (const r of table.records) {
    const date = parseDateLoose(at(r, col.date));
    if (!date) {
      skipped++;
      continue;
    }
    let signed: number | null = null;
    if (split) {
      const credit = Math.abs(parseAmountLoose(at(r, col.credit)) ?? 0);
      const debit = Math.abs(parseAmountLoose(at(r, col.debit)) ?? 0);
      if (credit > 0.004 || debit > 0.004) signed = credit - debit;
    }
    if (signed === null && col.amount >= 0) {
      const amount = parseAmountLoose(at(r, col.amount));
      if (amount !== null) {
        const byType = typeDirection(at(r, col.type));
        signed = byType === "out" ? -Math.abs(amount) : byType === "in" ? Math.abs(amount) : amount;
      }
    }
    if (signed === null || Math.abs(signed) < 0.005) {
      skipped++;
      continue;
    }
    const direction: "in" | "out" = signed > 0 ? "in" : "out";
    const amount = r2(Math.abs(signed));
    const description = clean(at(r, col.description));
    const reference = clean(at(r, col.reference), 120);
    const balance = parseAmountLoose(at(r, col.balance));
    if (balance !== null && col.balance >= 0) closingBalance = r2(balance);

    const key = `${date.ymd}|${direction}|${amount.toFixed(2)}|${foldKey(description)}|${foldKey(reference)}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);

    lines.push({
      source: "archivo",
      external_id: `f:${stableHash(key)}${n > 1 ? `#${n}` : ""}`,
      occurred: { ymd: date.ymd, time: date.time },
      direction,
      amount,
      gross_amount: null,
      fee_amount: null,
      tax_amount: null,
      currency: clean(at(r, col.currency), 3)?.toUpperCase() ?? null,
      kind: guessKind(description, direction),
      description,
      counterparty: clean(at(r, col.counterparty), 120),
      payment_method: null,
      reference,
      status: null,
      balance_after: balance !== null && col.balance >= 0 ? r2(balance) : null,
      raw: Object.fromEntries(h.map((name, i) => [name || `col${i + 1}`, r[i] ?? ""]).filter(([, v]) => v !== "")),
    });
  }
  if (lines.length === 0) return { ok: false, error: "El archivo no trae movimientos que pueda leer." };

  // Los extractos suelen venir del más nuevo al más viejo: el saldo de cierre es el del día más reciente.
  const { from, to } = span(lines);
  const newest = lines.filter((l) => ymdOf(l) === to && l.balance_after !== null);
  if (newest.length > 0) {
    const first = lines[0];
    const last = lines[lines.length - 1];
    const descending = ymdOf(first) >= ymdOf(last);
    closingBalance = (descending ? newest[0] : newest[newest.length - 1]).balance_after;
  }
  const columns: Record<string, string> = {};
  for (const [k, i] of Object.entries(col)) if (i >= 0) columns[k] = h[i];
  return { ok: true, format: "generico", lines, skipped, closingBalance, from, to, columns };
}

/** Detecta si es un reporte de Mercado Pago o un extracto cualquiera y lo lee. */
export function parseStatementRows(rows: string[][]): ParsedStatement {
  const flat = new Set(rows.slice(0, 40).flatMap((r) => r.map(foldKey)));
  const looksMp = (flat.has("source id") || flat.has("id de operacion en mercado pago")) && (flat.has("net credit amount") || flat.has("monto neto acreditado"));
  return looksMp ? parseMpReleaseReport(rows) : parseGenericStatement(rows);
}
