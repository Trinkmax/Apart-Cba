/**
 * Cómo se llama cada cosa del módulo Administración en la pantalla. Client-safe.
 * Castellano simple: «para revisar», «por pagar», «sin conciliar».
 */
import type {
  ArcaCredentialStatus,
  ArcaStatus,
  DocSource,
  DocStatus,
  EntityKind,
  LineKind,
  LineSource,
  MatchStatus,
  MpConnectionStatus,
  MpSyncSummary,
  TaxCondition,
} from "./types";

export type Meta = { label: string; color: string; description?: string };

/** Acento del módulo: índigo, distinto del teal de Tradicionales y del verde de Caja. */
export const ADMIN_ACCENT = "#4f46e5";

export const DOC_STATUS_META: Record<DocStatus, Meta> = {
  procesando: { label: "Leyendo…", color: "#6366f1", description: "Tex está leyendo el comprobante." },
  revisar: { label: "Para revisar", color: "#f59e0b", description: "Falta que alguien lo mire y lo confirme." },
  confirmado: { label: "Confirmado", color: "#10b981" },
  descartado: { label: "Descartado", color: "#94a3b8" },
};

export const ARCA_STATUS_META: Record<ArcaStatus, Meta> = {
  sin_verificar: { label: "Sin verificar", color: "#94a3b8", description: "Todavía no se consultó en ARCA." },
  valido: { label: "Válido en ARCA", color: "#10b981", description: "ARCA confirmó que el comprobante existe con esos datos." },
  observado: { label: "Con observaciones", color: "#f59e0b", description: "ARCA lo reconoce, pero algún dato no coincide." },
  invalido: { label: "No figura en ARCA", color: "#ef4444", description: "ARCA no reconoce ese comprobante con esos datos." },
  error: { label: "No se pudo verificar", color: "#f97316", description: "Falló la consulta a ARCA; se puede reintentar." },
  no_aplica: { label: "No lleva CAE", color: "#94a3b8", description: "Un ticket o recibo sin autorización electrónica." },
};

export const DOC_SOURCE_LABEL: Record<DocSource, string> = {
  archivo: "Archivo subido",
  camara: "Foto desde el celular",
  qr: "QR fiscal",
  manual: "Cargado a mano",
  tex: "Cargado con Tex",
  arca_ws: "ARCA (web service)",
  arca_csv: "ARCA (Mis Comprobantes)",
};

export const ENTITY_KIND_LABEL: Record<EntityKind, string> = { sociedad: "Sociedad", persona: "Persona" };

export const TAX_CONDITION_LABEL: Record<TaxCondition, string> = {
  responsable_inscripto: "Responsable inscripto",
  monotributo: "Monotributo",
  exento: "Exento",
  no_alcanzado: "No alcanzado",
};

export const LINE_KIND_LABEL: Record<LineKind, string> = {
  cobro: "Cobro",
  pago: "Pago",
  transferencia: "Transferencia",
  retiro: "Retiro",
  devolucion: "Devolución",
  impuesto: "Impuesto",
  comision: "Comisión",
  rendimiento: "Rendimiento",
  otro: "Movimiento",
};

export const LINE_SOURCE_LABEL: Record<LineSource, string> = {
  mp_api: "Mercado Pago",
  mp_reporte: "Mercado Pago",
  archivo: "Extracto importado",
};

export const MATCH_STATUS_META: Record<MatchStatus, Meta> = {
  pendiente: { label: "Sin conciliar", color: "#f59e0b" },
  conciliado: { label: "Conciliado", color: "#10b981" },
  ignorado: { label: "No va", color: "#94a3b8" },
};

export const MP_STATUS_META: Record<MpConnectionStatus, Meta> = {
  activa: { label: "Conectada", color: "#10b981" },
  reconectar: { label: "Hay que reconectar", color: "#f59e0b", description: "El permiso venció o se revocó desde Mercado Pago." },
  error: { label: "Con errores", color: "#ef4444" },
  desconectada: { label: "Desconectada", color: "#94a3b8" },
};

export const ARCA_CREDENTIAL_META: Record<ArcaCredentialStatus, Meta> = {
  esperando_certificado: { label: "Falta el certificado", color: "#f59e0b" },
  lista: { label: "Conectada", color: "#10b981" },
  error: { label: "Con errores", color: "#ef4444" },
  vencida: { label: "Certificado vencido", color: "#ef4444" },
};

export const ACCOUNT_TYPE_LABEL: Record<string, string> = {
  efectivo: "Efectivo",
  banco: "Banco",
  mp: "Billetera",
  crypto: "Cripto",
  tarjeta: "Tarjeta",
  otro: "Otra",
};

/** "hace 5 min", "hace 3 h", "ayer", "hace 4 días". */
export function agoLabel(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "nunca";
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return "nunca";
  if (ms < 90_000) return "recién";
  const min = Math.round(ms / 60_000);
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24);
  if (d === 1) return "ayer";
  if (d < 31) return `hace ${d} días`;
  const months = Math.round(d / 30);
  return months <= 1 ? "hace un mes" : `hace ${months} meses`;
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Qué pasó con el reporte de Mercado Pago en una sincronización: es lo único
 * que trae las salidas (retiros, pagos, impuestos). Para el aviso al tocar
 * «Traer de Mercado Pago».
 */
export function mpReportMessage(s: Pick<MpSyncSummary, "report" | "report_note" | "note">): string | undefined {
  switch (s.report) {
    case "pedido":
      return "Le pedí a Mercado Pago el reporte con las salidas (retiros, pagos e impuestos). Lo arma en unos minutos y entra solo.";
    case "esperando":
      return `Esperando el reporte con las salidas.${s.report_note ? ` ${s.report_note}` : ""} Entra solo apenas esté.`;
    case "leido":
      return `Llegó el reporte de Mercado Pago: ya están las salidas y el saldo de la cuenta.${s.report_note ? ` ${s.report_note}` : ""}`;
    case "sin_permiso":
      return "Sólo entraron los cobros: Mercado Pago no entregó el reporte con las salidas. Se vuelve a pedir solo.";
    default:
      return s.note ?? undefined;
  }
}
