/**
 * Tipos del módulo Administración (migración 084). Client-safe: sin imports
 * de servidor. Las filas reflejan las tablas `apartcba.admin_*`; los `numeric`
 * llegan de PostgREST como string o number, así que quien lee pasa por `num()`.
 */

export type EntityKind = "sociedad" | "persona";

export type TaxCondition = "responsable_inscripto" | "monotributo" | "exento" | "no_alcanzado";

/** Titular de cuentas: la sociedad (S.A.S.) o una persona. */
export interface AdminEntity {
  id: string;
  organization_id: string;
  kind: EntityKind;
  name: string;
  legal_name: string | null;
  cuit: string | null;
  tax_condition: TaxCondition | null;
  color: string | null;
  is_primary: boolean;
  active: boolean;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export type CategoryGroup =
  | "operacion"
  | "servicios"
  | "personal"
  | "impuestos"
  | "comercial"
  | "administracion"
  | "financieros"
  | "otros"
  /** Las etiquetas de ingreso (migración 088). */
  | "ingresos";

/** Etiqueta de gasto o de ingreso (migración 088). */
export type LabelKind = "gasto" | "ingreso";

/**
 * Cómo cuenta una etiqueta en el resultado del mes: `fijo` se paga todos los
 * meses, `variable` sube y baja con el trabajo, `fuera` es plata que se mueve
 * pero no es ganancia ni gasto (retiros y aportes de socios, garantías).
 */
export type LabelNature = "fijo" | "variable" | "fuera";

/** Las categorías de Caja en las que puede caer un gasto. */
export type ExpenseCashCategory =
  | "maintenance"
  | "cleaning"
  | "salary"
  | "utilities"
  | "tax"
  | "supplies"
  | "commission"
  | "other";

/**
 * Una etiqueta (en la 084 se llamaba «rubro»). Las de gasto caen en una
 * categoría de Caja; las de ingreso no la cambian nunca.
 */
export interface AdminCategory {
  id: string;
  organization_id: string;
  name: string;
  group_key: CategoryGroup;
  cash_category: ExpenseCashCategory;
  icon: string | null;
  color: string | null;
  /** Palabras que lo delatan en una descripción, separadas por coma. */
  keywords: string | null;
  active: boolean;
  display_order: number;
  created_at: string;
  /** Migración 088. Puede faltar si la columna todavía no existe. */
  kind?: LabelKind;
  nature?: LabelNature;
  hint?: string | null;
}

export interface AdminSupplier {
  id: string;
  organization_id: string;
  name: string;
  cuit: string | null;
  tax_condition: string | null;
  default_category_id: string | null;
  aliases: string[];
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export type DocDirection = "recibido" | "emitido";
export type DocStatus = "procesando" | "revisar" | "confirmado" | "descartado";
export type DocSource = "archivo" | "camara" | "qr" | "manual" | "tex" | "arca_ws" | "arca_csv";
export type DocKind = "factura" | "nota_credito" | "nota_debito" | "recibo" | "ticket" | "boleta_servicio" | "otro";
export type DocLetter = "A" | "B" | "C" | "E" | "M";
export type ArcaStatus = "sin_verificar" | "valido" | "observado" | "invalido" | "error" | "no_aplica";

export interface VatLine {
  /** Alícuota en % (21, 10.5, 27, 5, 2.5, 0). */
  rate: number;
  base: number | null;
  amount: number;
}

/** Lo que dice el QR fiscal de un comprobante electrónico (RG 4892). */
export interface FiscalQr {
  ver: number | null;
  fecha: string | null;
  cuit: string | null;
  ptoVta: number | null;
  tipoCmp: number | null;
  nroCmp: number | null;
  importe: number | null;
  moneda: string | null;
  ctz: number | null;
  tipoDocRec: number | null;
  nroDocRec: string | null;
  tipoCodAut: "E" | "A" | null;
  codAut: string | null;
}

/** Lo que leyó Tex del archivo (se guarda tal cual para auditar). */
export interface DocExtraction {
  es_comprobante: boolean;
  tipo: DocKind;
  letra: DocLetter | null;
  codigo_tipo: number | null;
  punto_de_venta: number | null;
  numero: number | null;
  fecha_emision: string | null;
  fecha_vencimiento: string | null;
  periodo_desde: string | null;
  periodo_hasta: string | null;
  emisor_nombre: string | null;
  emisor_cuit: string | null;
  receptor_nombre: string | null;
  receptor_documento: string | null;
  moneda: string;
  importe_neto: number | null;
  importe_no_gravado: number | null;
  importe_exento: number | null;
  importe_iva: number | null;
  importe_otros_tributos: number | null;
  importe_total: number | null;
  iva_detalle: Array<{ alicuota: number; base: number | null; importe: number }>;
  cae: string | null;
  cae_vencimiento: string | null;
  descripcion: string;
  categoria_sugerida: string | null;
  medio_de_pago: string | null;
  confianza: "alta" | "media" | "baja";
  avisos: string[];
}

export interface AdminDocument {
  id: string;
  organization_id: string;
  direction: DocDirection;
  status: DocStatus;
  source: DocSource;
  entity_id: string | null;
  supplier_id: string | null;
  category_id: string | null;
  doc_kind: DocKind | null;
  letter: DocLetter | null;
  cbte_tipo: number | null;
  point_of_sale: number | null;
  number: number | null;
  issue_date: string | null;
  due_date: string | null;
  service_from: string | null;
  service_to: string | null;
  issuer_cuit: string | null;
  issuer_name: string | null;
  receiver_doc_type: number | null;
  receiver_doc: string | null;
  receiver_name: string | null;
  currency: string;
  exchange_rate: number | null;
  net_amount: number | null;
  untaxed_amount: number | null;
  exempt_amount: number | null;
  vat_amount: number | null;
  other_taxes_amount: number | null;
  total_amount: number | null;
  vat_breakdown: VatLine[];
  cae: string | null;
  cae_due_date: string | null;
  auth_mode: "CAE" | "CAEA" | "CAI" | null;
  qr_data: FiscalQr | null;
  arca_status: ArcaStatus;
  arca_checked_at: string | null;
  arca_message: string | null;
  file_path: string | null;
  file_name: string | null;
  file_mime: string | null;
  file_size: number | null;
  file_sha256: string | null;
  extraction: DocExtraction | null;
  extraction_error: string | null;
  extracted_at: string | null;
  ai_cost_usd: number;
  description: string | null;
  notes: string | null;
  unit_id: string | null;
  billable_to: "apartcba" | "owner";
  movement_id: string | null;
  booking_id: string | null;
  duplicate_of: string | null;
  created_by: string | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  created_at: string;
  updated_at: string;
}

export type MpConnectionStatus = "activa" | "reconectar" | "error" | "desconectada";

export interface AdminMpConnection {
  id: string;
  organization_id: string;
  account_id: string | null;
  mp_user_id: number;
  nickname: string | null;
  email: string | null;
  full_name: string | null;
  site_id: string | null;
  access_token_secret_id: string | null;
  refresh_token_secret_id: string | null;
  token_expires_at: string | null;
  scope: string | null;
  live_mode: boolean | null;
  status: MpConnectionStatus;
  sync_from: string | null;
  synced_until: string | null;
  last_sync_at: string | null;
  last_sync_error: string | null;
  last_sync_summary: MpSyncSummary | null;
  report_requested_at: string | null;
  report_begin: string | null;
  report_end: string | null;
  reported_balance: number | null;
  reported_balance_at: string | null;
  connected_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface MpSyncSummary {
  fetched: number;
  inserted: number;
  updated: number;
  matched: number;
  report?: "pedido" | "leido" | "esperando" | "sin_permiso" | null;
  /** Lo que contestó Mercado Pago cuando no entregó el reporte (sin él sólo entran los cobros). */
  report_error?: string | null;
  /** Hasta cuándo no se le vuelve a pedir después de un rechazo. */
  report_retry_at?: string | null;
  /** Mientras se espera: en qué anda el pedido según Mercado Pago («lo está armando»…). */
  report_note?: string | null;
  note?: string | null;
}

export type LineSource = "mp_api" | "mp_reporte" | "archivo";
export type LineKind =
  | "cobro"
  | "pago"
  | "transferencia"
  | "retiro"
  | "devolucion"
  | "impuesto"
  | "comision"
  | "rendimiento"
  | "otro";
export type MatchStatus = "pendiente" | "conciliado" | "ignorado";

/** Un renglón del extracto real de una cuenta (lo que dice el banco / Mercado Pago). */
export interface AdminStatementLine {
  id: string;
  organization_id: string;
  account_id: string;
  connection_id: string | null;
  source: LineSource;
  external_id: string;
  occurred_at: string;
  direction: "in" | "out";
  amount: number;
  gross_amount: number | null;
  fee_amount: number | null;
  tax_amount: number | null;
  currency: string;
  kind: LineKind;
  description: string | null;
  counterparty: string | null;
  payment_method: string | null;
  reference: string | null;
  status: string | null;
  balance_after: number | null;
  match_status: MatchStatus;
  movement_id: string | null;
  match_kind: "auto" | "manual" | "creado" | null;
  matched_by: string | null;
  matched_at: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
}

export type ArcaEnvironment = "produccion" | "homologacion";
export type ArcaCredentialStatus = "esperando_certificado" | "lista" | "error" | "vencida";
export type ArcaService = "wsfe" | "wscdc";

export interface ArcaServiceState {
  ok: boolean;
  checked_at: string;
  message?: string | null;
}

export interface AdminArcaCredential {
  id: string;
  organization_id: string;
  entity_id: string;
  environment: ArcaEnvironment;
  cuit: string;
  alias: string;
  private_key_secret_id: string | null;
  csr_pem: string | null;
  certificate_pem: string | null;
  certificate_not_after: string | null;
  certificate_subject: string | null;
  status: ArcaCredentialStatus;
  services: Partial<Record<ArcaService, ArcaServiceState>>;
  last_error: string | null;
  last_check_at: string | null;
  created_at: string;
  updated_at: string;
}

/** Avance de la descarga por tipo de comprobante: del `lo` al `hi` ya están. */
export interface PosSyncState {
  hi: number;
  lo: number;
  done: boolean;
}

export interface AdminArcaPointOfSale {
  id: string;
  organization_id: string;
  entity_id: string;
  number: number;
  emission_type: string | null;
  blocked: boolean;
  dropped_on: string | null;
  label: string | null;
  sync_enabled: boolean;
  sync_state: Record<string, PosSyncState>;
  last_sync_at: string | null;
  last_sync_error: string | null;
  created_at: string;
  updated_at: string;
}

export type ImportKind = "arca_emitidos" | "arca_recibidos" | "mp_liberaciones" | "extracto";

export interface AdminImport {
  id: string;
  organization_id: string;
  kind: ImportKind;
  entity_id: string | null;
  account_id: string | null;
  file_name: string | null;
  period_from: string | null;
  period_to: string | null;
  rows_total: number;
  rows_new: number;
  rows_existing: number;
  rows_skipped: number;
  summary: Record<string, unknown> | null;
  created_by: string | null;
  created_at: string;
}

/** `numeric` de PostgREST → número finito (0 si no se puede). */
export function num(x: unknown): number {
  const n = typeof x === "string" ? Number(x) : typeof x === "number" ? x : 0;
  return Number.isFinite(n) ? n : 0;
}

/** Igual que `num`, pero conserva el null ("no lo sé" ≠ 0). */
export function numOrNull(x: unknown): number | null {
  if (x === null || x === undefined || x === "") return null;
  const n = typeof x === "string" ? Number(x) : typeof x === "number" ? x : NaN;
  return Number.isFinite(n) ? n : null;
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
