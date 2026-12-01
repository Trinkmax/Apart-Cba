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
      /** Saldo que informa el archivo al final, si lo trae. */
      closingBalance: number | null;
      from: string | null;
      to: string | null;
      columns: Record<string, string>;
    }
  | { ok: false; error: string };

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

/** `payment`, `refund`, `tax_iibb_cordoba`… → de qué se trata, en criollo. */
export function mpDescriptionKind(description: string, direction: "in" | "out"): { kind: LineKind; label: string } {
  const d = foldKey(description).replace(/ /g, "_");
  if (d === "payment" || d.startsWith("pago")) {
    return direction === "in" ? { kind: "cobro", label: "Cobro" } : { kind: "pago", label: "Pago" };
  }
  // Los impuestos van antes que los retiros: `tax_withholding_payout` es un impuesto, no un retiro.
  if (d.startsWith("tax") || d.includes("withdholding") || d.includes("withholding") || d.startsWith("percepcion") || d.startsWith("retencion") || d.startsWith("impuesto")) {
    if (d.includes("iibb") || d.includes("ibcf") || d.includes("ibex")) return { kind: "impuesto", label: "Ingresos Brutos" };
    if (d.includes("iva")) return { kind: "impuesto", label: "Percepción de IVA" };
    if (d.includes("credit_debit") || d.includes("payer") || d.includes("collector") || d.includes("payout")) {
      return { kind: "impuesto", label: "Impuesto a los débitos y créditos" };
    }
    return { kind: "impuesto", label: "Impuesto" };
  }
  if (d.includes("payout") || d.includes("withdraw") || d.startsWith("retiro") || d.startsWith("extraccion")) {
    return { kind: "retiro", label: "Retiro de dinero" };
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
    if (!date || !sourceId || Math.abs(net) < 0.005) {
      skipped++;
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
    const descKey = kind === "cobro" || (kind === "pago" && /^(payment|pago)/.test(foldKey(descriptionRaw))) ? "payment" : foldKey(descriptionRaw).replace(/ /g, "_") || "mov";
    const baseId = `${sourceId}:${descKey}`;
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
    const rawDate = at(r, col.date);
    const isoLike = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(rawDate) && /(Z|[+-]\d{2}:?\d{2})$/.test(rawDate.trim());
    const balance = parseAmountLoose(at(r, col.balance));
    if (balance !== null && col.balance >= 0) closingBalance = r2(balance);

    lines.push({
      source: "mp_reporte",
      external_id: n === 1 ? baseId : `${baseId}#${n}`,
      occurred: isoLike ? { iso: new Date(rawDate.trim()).toISOString() } : { ymd: date.ymd, time: date.time },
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
  if (lines.length === 0) return { ok: false, error: "El reporte no trae movimientos en ese período." };
  return { ok: true, format: "mercadopago", lines, skipped, closingBalance, ...span(lines), columns: { fecha: h[col.date], operacion: h[col.sourceId] } };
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
