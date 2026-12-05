"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/server";
import { getCurrentOrg, getOrganizationBranding } from "./org";
import { requireSession } from "./auth";
import { can } from "@/lib/permissions";
import { formatMoney, formatDate } from "@/lib/format";
import {
  describeAuditChange,
  EDITABLE_STATUSES,
  MANUAL_SETTLEMENT_STATUSES,
  type ManualSettlementStatus,
  MAX_PERIOD_CYCLE,
  MAX_PERIOD_NOTE_LENGTH,
  MAX_UNIT_PERIODS,
  describeSettlementPeriod,
  formatPeriod,
  formatPeriodFull,
  formatSettlementPeriodFull,
  hasUnitPeriods,
  nextPeriodInCycle,
  parseUnitPeriods,
  type PeriodSuggestion,
  type UnitPeriods,
} from "@/lib/settlements/labels";
import { zonedTimeToUtc, addDaysYmd } from "@/lib/dates";
import { monthBounds, monthOverlapNights } from "@/lib/finance/prorate";
import { pickChargeOwner, type UnitOwnerLite } from "@/lib/settlements/charge-owner";
import {
  PAYMENT_UNDO_REASON_MAX,
  PAYMENT_UNDO_REASON_MIN,
  parsePaymentUndoRpcMovements,
  paymentMovementKind,
  paymentUndoErrorMessage,
  settlementRegenerateHint,
  sortPaymentUndoMovements,
  summarizePaymentUndo,
  type PaymentUndoMovement,
  type PaymentUndoPreview,
  type PaymentUndoResult,
} from "@/lib/settlements/payment-undo";
import {
  SETTLEMENT_PAYMENT_NOTES_MAX,
  settlementPaymentInvalidMessage,
} from "@/lib/settlements/payment-input";
import {
  computeBookingEconomics,
  channelCommissionPctFor,
  resolveCommissionPct,
  DEFAULT_COMMISSION_BASE,
  type CommissionBase,
} from "@/lib/finance/booking-economics";
import { BOOKING_SOURCE_META } from "@/lib/constants";
import type {
  OwnerSettlement,
  SettlementLine,
  SettlementLineMeta,
  SettlementStatus,
  SettlementAuditEntry,
} from "@/lib/types/database";
import {
  buildStatementModel,
  statementInputFromRecord,
  type StatementRecord,
} from "@/lib/settlements/statement-model";
import { buildOwnerSettlementEmail } from "@/lib/settlements/owner-email";
import { getOwnerScope, ownerFilter, scopeFilter } from "@/lib/auth/owner-scope";
import {
  revertKeepReason,
  summarizePeriodRevert,
  type PeriodRevertCandidate,
  type PeriodRevertPreview,
} from "@/lib/settlements/period-revert";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Códigos de las unidades con período propio (migración 074), para nombrarlas
 * fuera del documento: egreso de Caja, historial, avisos. Una sola lectura, y
 * sólo cuando algún documento va por departamento.
 */
async function unitCodesForPeriods(
  admin: Admin,
  organizationId: string,
  ...rawPeriods: unknown[]
): Promise<Map<string, string>> {
  const ids = Array.from(
    new Set(rawPeriods.flatMap((raw) => Object.keys(parseUnitPeriods(raw)))),
  );
  if (ids.length === 0) return new Map();
  const { data } = await admin
    .from("units")
    .select("id, code")
    .eq("organization_id", organizationId)
    .in("id", ids);
  return new Map(
    (data ?? []).map((u) => [
      String(u.id).toLowerCase(),
      String(u.code ?? "").trim(),
    ]),
  );
}

/** "Octubre 2026 · Período 1/3" o "Octubre 2026 · DF-1 2/3 · DF-2 3/3". */
async function settlementPeriodText(
  admin: Admin,
  organizationId: string,
  s: {
    period_year: number;
    period_month: number;
    period_index?: number | null;
    period_cycle?: number | null;
    unit_periods?: unknown;
  },
): Promise<string> {
  const codes = await unitCodesForPeriods(admin, organizationId, s.unit_periods);
  return formatSettlementPeriodFull(s, codes);
}

const LINE_TYPES = [
  "booking_revenue",
  "commission",
  "channel_commission",
  "maintenance_charge",
  "cleaning_charge",
  "adjustment",
  "monthly_rent_fraction",
  "expenses_fraction",
  "owner_collected",
] as const;

/**
 * Estados de reserva que se liquidan. Incluye "pendiente" (reserva sin
 * confirmar / sin pagar) — se liquida lo que está pago y lo que no.
 * Quedan afuera "cancelada" y "no_show" (no se liquida una estadía que no
 * ocurrió; pagos/reintegros de canceladas se manejan aparte en Caja).
 */
const SETTLEMENT_BOOKING_STATUSES = [
  "pendiente",
  "confirmada",
  "check_in",
  "check_out",
] as const;

/** Moneda base de la org: siempre se genera su liquidación (como hasta hoy). */
const BASE_CURRENCY = "ARS";

interface ComputedLine {
  line_type: SettlementLine["line_type"];
  ref_type: string | null;
  ref_id: string | null;
  unit_id: string | null;
  description: string;
  amount: number;
  sign: "+" | "-";
  /** Moneda nativa de la línea (preserva la moneda de la reserva original). */
  currency: string;
  meta: SettlementLineMeta | null;
}

// NO exportar tipos desde un archivo "use server" (rompe el proxy de acciones
// del cliente y los componentes que importan acciones de este módulo no montan).
interface PeriodGenerationResult {
  owner_id: string;
  owner_name: string;
  ok: boolean;
  net?: number;
  currency?: string;
  lines?: number;
  skipped?: string;
}

class NoUnitsError extends Error {
  constructor() {
    super("NO_UNITS");
    this.name = "NoUnitsError";
  }
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** Días entre dos fechas ISO (mediodía para evitar saltos de DST). */
function dayDiff(fromISO: string, toISO: string): number {
  const a = new Date(fromISO + "T12:00:00").getTime();
  const b = new Date(toISO + "T12:00:00").getTime();
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/**
 * Modelo de totales unificado. Vale para líneas auto y ajustes manuales:
 *   • gross   = Σ de líneas con signo '+'
 *   • commission = Σ de líneas line_type='commission' (siempre '-')
 *   • deductions = Σ del resto de líneas con signo '-'
 *   • net     = Σ con signo (── + suma, ── − resta)
 *
 * La comisión del canal (`channel_commission`, migración 058) entra en
 * `deductions`: `owner_settlements` no tiene columna propia para ella y no
 * vale la pena agregarla sólo para persistir un desglose. Es el modelo de la
 * planilla (`statement-model.ts`) el que la separa de "Gastos" para mostrarla
 * en su propia columna; el neto es el mismo por los dos caminos.
 *
 * Multi-moneda: cada línea trae su `currency`. Si difiere de `baseCurrency`,
 * el importe se convierte usando `exchangeRates[currency]`. Si no hay tasa
 * definida para esa moneda, esa línea cuenta como 0 (la UI debe mostrar un
 * aviso al usuario para que cargue el TC).
 */
function convertToBase(
  amount: number,
  currency: string,
  baseCurrency: string,
  exchangeRates: Record<string, number>,
): number {
  if (currency === baseCurrency) return amount;
  const rate = Number(exchangeRates?.[currency] ?? 0);
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  return amount * rate;
}

function computeTotals(
  lines: Array<{
    amount: number;
    sign: "+" | "-";
    line_type: SettlementLine["line_type"];
    currency?: string;
  }>,
  baseCurrency: string = BASE_CURRENCY,
  exchangeRates: Record<string, number> = {},
) {
  let gross = 0;
  let commission = 0;
  let deductions = 0;
  let net = 0;
  for (const l of lines) {
    const raw = Number(l.amount) || 0;
    const amt = convertToBase(
      raw,
      l.currency ?? baseCurrency,
      baseCurrency,
      exchangeRates,
    );
    if (l.sign === "+") {
      gross += amt;
      net += amt;
    } else {
      net -= amt;
      if (l.line_type === "commission") commission += amt;
      else deductions += amt;
    }
  }
  return {
    gross_revenue: round2(gross),
    commission_amount: round2(commission),
    deductions_amount: round2(deductions),
    net_payable: round2(net),
  };
}

/** Lo lanza persistSettlement ante una liquidación manual (073); lo traducen sus callers. */
const MANUAL_SETTLEMENT_ERROR = "MANUAL_SETTLEMENT";
const MANUAL_SETTLEMENT_MESSAGE =
  "Es una liquidación armada a mano: no se regenera con las reservas del sistema (duplicaría lo cargado). Editá sus filas en el detalle.";

function revalidateSettlement(id?: string) {
  // Ambas vistas (Por propietario / Por período) viven ahora en esta única ruta.
  revalidatePath("/dashboard/liquidaciones");
  // Resultados muestra el estado de la liquidación de cada propietario.
  revalidatePath("/dashboard/resultados");
  if (id) revalidatePath(`/dashboard/liquidaciones/${id}`);
}

/**
 * Diagnóstico de una generación: explica por qué una liquidación quedó vacía
 * (la causa típica: reservas que ocupan el mes pero hacen check-out en otro).
 * Lo consume la previsualización del diálogo "Generar liquidación".
 */
interface SettlementBuildStats {
  /** Reservas que tocan el mes (cualquier modo, antes de filtrar). */
  bookingsInWindow: number;
  /** Reservas que efectivamente generaron líneas. */
  bookingsIncluded: number;
  /** Temporarias que ocupan el mes pero se liquidan en otro (check-out afuera). */
  temporarioCheckoutOutside: Array<{
    id: string;
    unitCode: string;
    guest_name: string | null;
    check_in_date: string;
    check_out_date: string;
  }>;
  /** Mensuales salteadas (0 días ocupados o sin renta cargada). */
  mensualSkipped: number;
  ticketCount: number;
  expenseCount: number;
}

// ════════════════════════════════════════════════════════════════════════════
// Core de cálculo. Reutilizado por single + lote + previsualización.
// Snapshotea `meta` sobre la línea de ingreso para reconstruir la planilla
// por unidad sin re-derivar de bookings que pueden cambiar después.
//
// Única escritura: libera los tickets cobrados a un BORRADOR del mismo
// owner+período (ver abajo). Con `dryRun` no escribe nada.
// ════════════════════════════════════════════════════════════════════════════
async function buildSettlementLines(opts: {
  admin: Admin;
  organizationId: string;
  ownerId: string;
  year: number;
  month: number;
  /** Base de la comisión de administración (por org, migración 058). */
  commissionBase: CommissionBase;
  /** true = previsualización: mismas líneas, cero escrituras. */
  dryRun?: boolean;
}): Promise<{
  lines: ComputedLine[];
  ticketIds: string[];
  stats: SettlementBuildStats;
}> {
  const { admin, organizationId, ownerId, year, month, commissionBase } = opts;
  const dryRun = opts.dryRun === true;

  // % de canal por defecto de la org. Una reserva guarda `channel_commission_pct`
  // NULL cuando el canal no estaba configurado al escribirla; si después la
  // administración carga "Booking 15%", la liquidación tiene que aplicarlo igual
  // (es lo que hace Resultados). Un valor guardado, incluso 0, siempre gana.
  const { data: orgRow } = await admin
    .from("organizations")
    .select("channel_commissions, commission_by_source, default_commission_pct")
    .eq("id", organizationId)
    .maybeSingle();
  const channelCommissions =
    (orgRow?.channel_commissions as Partial<Record<string, number>> | null) ?? {};
  // Comisión de administración por canal (migración 059). Vacío = como siempre.
  const commissionBySource =
    (orgRow?.commission_by_source as Partial<Record<string, number>> | null) ?? {};
  const orgCommissionPct = (orgRow?.default_commission_pct as number | null) ?? null;

  const { data: unitOwners } = await admin
    .from("unit_owners")
    .select(
      "unit_id, ownership_pct, commission_pct_override, is_primary, unit:units(id, code, name, default_commission_pct)",
    )
    .eq("owner_id", ownerId);

  if (!unitOwners || unitOwners.length === 0) throw new NoUnitsError();

  const unitIds = unitOwners.map((uo) => uo.unit_id);
  // Strings `YYYY-MM-DD` sin `Date` local: la zona del proceso no mueve el mes.
  const bounds = monthBounds(year, month);
  const periodStart = bounds.start;
  const periodEnd = addDaysYmd(bounds.endExclusive, -1);
  const daysInMonth = bounds.days;

  // Regen-safe: si ya hay una liquidación BORRADOR de este owner+período,
  // liberamos sus tickets ya cobrados para volver a evaluarlos. Sin esto, al
  // regenerar el borrador la línea de mantenimiento desaparecía (el ticket
  // quedaba con charged_to_owner_at y se excluía, y las líneas auto se reescriben).
  const { data: draftSettlements } = await admin
    .from("owner_settlements")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("owner_id", ownerId)
    .eq("period_year", year)
    .eq("period_month", month)
    .eq("status", "borrador");
  const draftIds = (draftSettlements ?? []).map((s) => s.id as string);
  // En previsualización NO liberamos: si lo hiciéramos sin que después
  // `persistSettlement` los vuelva a marcar, el borrador quedaría con una
  // línea de mantenimiento cuyo ticket ya no figura cobrado → se cobraría dos
  // veces en la próxima generación. La lectura de abajo los incluye igual.
  if (draftIds.length > 0 && !dryRun) {
    await admin
      .from("maintenance_tickets")
      .update({ charged_to_owner_at: null, charged_to_settlement_id: null })
      .in("charged_to_settlement_id", draftIds);
  }

  // Multi-moneda: traemos las reservas SIN filtrar por moneda. Cada línea
  // luego persiste su `currency` y los totales se computan convirtiendo a la
  // moneda base via `owner_settlements.exchange_rates`.
  const { data: bookings } = await admin
    .from("bookings")
    .select("*, guest:guests(full_name)")
    .in("unit_id", unitIds)
    .in("status", SETTLEMENT_BOOKING_STATUSES as unknown as string[])
    .eq("is_block", false) // los bloqueos OTA no se liquidan
    .lte("check_in_date", periodEnd)
    .gte("check_out_date", periodStart);

  // Tickets sin cobrar + los ya cobrados al borrador de este período: tras la
  // liberación de arriba son la misma cosa; en dryRun la segunda rama es la
  // que hace que la previsualización dé exactamente lo que daría generar.
  const { data: tickets } = await admin
    .from("maintenance_tickets")
    .select("*")
    .in("unit_id", unitIds)
    .eq("billable_to", "owner")
    .eq("related_owner_id", ownerId)
    .or(
      draftIds.length > 0
        ? `charged_to_owner_at.is.null,charged_to_settlement_id.in.(${draftIds.join(",")})`
        : "charged_to_owner_at.is.null",
    )
    .not("actual_cost", "is", null);

  const lines: ComputedLine[] = [];
  const stats: SettlementBuildStats = {
    bookingsInWindow: (bookings ?? []).length,
    bookingsIncluded: 0,
    temporarioCheckoutOutside: [],
    mensualSkipped: 0,
    ticketCount: 0,
    expenseCount: 0,
  };

  for (const b of bookings ?? []) {
    const uo = unitOwners.find((x) => x.unit_id === b.unit_id);
    const ownerShare = Number(uo?.ownership_pct ?? 100) / 100;
    const unit = uo?.unit as unknown as
      | { code?: string; default_commission_pct?: number }
      | undefined;
    const unitCode = unit?.code ?? "—";
    const guestName =
      (b.guest as unknown as { full_name?: string } | null)?.full_name ?? null;
    const source = (b.source as string | null) ?? null;
    // Acuerdo con el propietario → política por canal → unidad → org → 20.
    // Una sola función para toda la app (ver booking-economics.ts).
    const commissionResolved = resolveCommissionPct({
      source,
      ownerOverride: uo?.commission_pct_override,
      bySource: commissionBySource,
      unitPct: unit?.default_commission_pct,
      orgPct: orgCommissionPct,
    });
    const commissionPct = commissionResolved.pct;
    const mode = (b.mode as "temporario" | "mensual" | undefined) ?? "temporario";
    const bookingCurrency = (b.currency as string | null) ?? BASE_CURRENCY;

    if (mode === "mensual") {
      // ── Mensual: prorratear renta + expensas por días ocupados del mes ──
      // Las fechas son las que se leen en la fila (del 11 al 30), pero las
      // noches se cuentan con el fin de mes EXCLUSIVO, igual que el check-out:
      // con `dayDiff(overlapStart, periodEnd)` una estadía que seguía después
      // de fin de mes perdía su última noche (mes completo = 29/30, 30/31).
      const overlapStart = b.check_in_date > periodStart ? b.check_in_date : periodStart;
      const overlapEnd = b.check_out_date < periodEnd ? b.check_out_date : periodEnd;
      const occupiedDays = monthOverlapNights(b.check_in_date, b.check_out_date, year, month);
      if (occupiedDays === 0) {
        stats.mensualSkipped++;
        continue;
      }

      const monthlyRent = Number(b.monthly_rent ?? 0);
      const monthlyExpenses = Number(b.monthly_expenses ?? 0);
      if (monthlyRent <= 0) {
        stats.mensualSkipped++;
        continue;
      }
      stats.bookingsIncluded++;

      const proratedRent = round2((monthlyRent / daysInMonth) * occupiedDays * ownerShare);
      const proratedExpenses = round2(
        (monthlyExpenses / daysInMonth) * occupiedDays * ownerShare,
      );
      const commission = round2(proratedRent * (commissionPct / 100));

      lines.push({
        line_type: "monthly_rent_fraction",
        ref_type: "booking",
        ref_id: b.id,
        unit_id: b.unit_id,
        description: `Renta mensual ${overlapStart} → ${overlapEnd} (${occupiedDays}/${daysInMonth} días) — ${unitCode}`,
        amount: proratedRent,
        sign: "+",
        currency: bookingCurrency,
        meta: {
          guest_name: guestName,
          nights: occupiedDays,
          check_in: overlapStart,
          check_out: overlapEnd,
          source,
          mode: "mensual",
          commission_pct: commissionPct,
          prorate_days: occupiedDays,
          prorate_of: daysInMonth,
        },
      });
      lines.push({
        line_type: "commission",
        ref_type: "booking",
        ref_id: b.id,
        unit_id: b.unit_id,
        description: `Comisión ${commissionPct}% (mensual prorrateada)`,
        amount: commission,
        sign: "-",
        currency: bookingCurrency,
        meta: null,
      });
      if (proratedExpenses > 0) {
        lines.push({
          line_type: "expenses_fraction",
          ref_type: "booking",
          ref_id: b.id,
          unit_id: b.unit_id,
          description: `Expensas prorrateadas (${occupiedDays}/${daysInMonth} días)`,
          amount: proratedExpenses,
          sign: "-",
          currency: bookingCurrency,
          meta: null,
        });
      }
      continue;
    }

    // ── Temporario: liquida en el mes del check_out ──
    if (b.check_out_date < periodStart || b.check_out_date > periodEnd) {
      stats.temporarioCheckoutOutside.push({
        id: b.id,
        unitCode,
        guest_name: guestName,
        check_in_date: b.check_in_date,
        check_out_date: b.check_out_date,
      });
      continue;
    }
    stats.bookingsIncluded++;
    // Canal, base y comisión salen de la fuente única en booking-economics.ts.
    // Con canal 0 y base net_of_channel da exactamente lo de siempre:
    // round2(total × share) y comisión sobre eso.
    const econ = computeBookingEconomics({
      total: b.total_amount,
      cleaningFee: b.cleaning_fee,
      channelPct:
        b.channel_commission_pct ??
        channelCommissionPctFor(channelCommissions, b.source as string | null),
      commissionPct,
      commissionBase,
      ownerShare,
    });
    // La limpieza NO sale de `econ`: el helper la topea al total (min(fee, total))
    // y acá se cobra entera aunque el huésped haya pagado menos — una reserva
    // de OTA que entró en $0 (el iCal no trae precio) igual se limpió y ese
    // costo lo carga el propietario. Es lo que la liquidación hizo siempre.
    const cleaningCharge = round2(Number(b.cleaning_fee ?? 0) * ownerShare);
    const nights = dayDiff(b.check_in_date, b.check_out_date);

    lines.push({
      line_type: "booking_revenue",
      ref_type: "booking",
      ref_id: b.id,
      unit_id: b.unit_id,
      description: `Reserva ${b.check_in_date} → ${b.check_out_date} (${unitCode})`,
      amount: econ.total,
      sign: "+",
      currency: bookingCurrency,
      meta: {
        guest_name: guestName,
        nights,
        check_in: b.check_in_date,
        check_out: b.check_out_date,
        source,
        mode: "temporario",
        commission_pct: commissionPct,
        // De dónde salió ese % (acuerdo con el propietario / canal / unidad).
        // Sin esto, un 27,5% en una liquidación vieja es imposible de auditar.
        commission_origin: commissionResolved.origin,
        channel_commission_pct: econ.channelPct > 0 ? econ.channelPct : null,
        commission_base: commissionBase,
        // Huella de la reserva al armar la fila: si después la reserva cambia
        // (total, limpieza), la liquidación lo detecta aunque la fila se haya
        // editado a mano — ver listSettlementBookingDrift.
        booking_total: Number(b.total_amount ?? 0),
        booking_cleaning_fee: Number(b.cleaning_fee ?? 0),
      },
    });
    // Lo que se lleva la plataforma (Booking, Airbnb…). Sólo si hay %: así
    // las liquidaciones sin canal regeneran con las mismas 3 líneas de hoy.
    if (econ.channelCommission > 0) {
      const sourceLabel =
        (source && BOOKING_SOURCE_META[source as keyof typeof BOOKING_SOURCE_META]?.label) ||
        "canal";
      lines.push({
        line_type: "channel_commission",
        ref_type: "booking",
        ref_id: b.id,
        unit_id: b.unit_id,
        description: `Comisión ${sourceLabel} ${econ.channelPct}%`,
        amount: econ.channelCommission,
        sign: "-",
        currency: bookingCurrency,
        meta: null,
      });
    }
    lines.push({
      line_type: "commission",
      ref_type: "booking",
      ref_id: b.id,
      unit_id: b.unit_id,
      description: `Comisión ${commissionPct}%`,
      amount: econ.commission,
      sign: "-",
      currency: bookingCurrency,
      meta: null,
    });

    if (cleaningCharge > 0) {
      lines.push({
        line_type: "cleaning_charge",
        ref_type: "booking",
        ref_id: b.id,
        unit_id: b.unit_id,
        description: "Fee de limpieza",
        amount: cleaningCharge,
        sign: "-",
        currency: bookingCurrency,
        meta: null,
      });
    }
  }

  for (const t of tickets ?? []) {
    const cost = Number(t.actual_cost ?? 0);
    if (cost > 0) {
      stats.ticketCount++;
      lines.push({
        line_type: "maintenance_charge",
        ref_type: "ticket",
        ref_id: t.id,
        unit_id: t.unit_id,
        description: `Mantenimiento: ${t.title}`,
        amount: round2(cost),
        sign: "-",
        currency: (t.cost_currency as string | null) ?? BASE_CURRENCY,
        meta: null,
      });
    }
  }

  // ── Egresos de Caja "Lo paga: Propietario" imputados a este dueño ──────────
  // Un egreso con `billable_to='owner'` se descuenta en la liquidación del
  // propietario (rentOS pagó al proveedor desde Caja; el dueño lo reintegra).
  // Se imputa por `owner_id` directo o por unidad de la que es dueño PRINCIPAL
  // (decisión de negocio: completo al principal, sin prorrateo). Se excluyen:
  //   • ref_type='ticket' → el mantenimiento ya se carga por su propio camino
  //     (arriba), no dos veces.
  //   • category='owner_settlement' + ref_type settlement_* → son pagos/ajustes
  //     de liquidación (también billable_to='owner'), NO gastos del inmueble.
  //   • 'transfer' → movimientos entre cuentas propias.
  // Período = mes del egreso (rango de día AR), regen-safe (no lleva marcador).
  // Unidades donde ESTE dueño es el que absorbe los gastos (1 dueño / principal
  // / mayor %). Traemos TODOS los dueños de las units del owner para resolverlo
  // — no alcanza con is_primary, que suele venir sin flaguear.
  const { data: allUnitOwners } = await admin
    .from("unit_owners")
    .select("unit_id, owner_id, is_primary, ownership_pct")
    .in("unit_id", unitIds);
  const ownersByUnit = new Map<string, UnitOwnerLite[]>();
  for (const uo of (allUnitOwners ?? []) as Array<
    UnitOwnerLite & { unit_id: string }
  >) {
    const arr = ownersByUnit.get(uo.unit_id) ?? [];
    arr.push(uo);
    ownersByUnit.set(uo.unit_id, arr);
  }
  const chargeOwnerUnitIds = unitIds.filter(
    (uid) => pickChargeOwner(ownersByUnit.get(uid) ?? []) === ownerId,
  );
  const ownerMatch = [`owner_id.eq.${ownerId}`];
  if (chargeOwnerUnitIds.length > 0) {
    ownerMatch.push(
      `and(owner_id.is.null,unit_id.in.(${chargeOwnerUnitIds.join(",")}))`,
    );
  }
  const periodStartTs = zonedTimeToUtc(periodStart, "00:00").toISOString();
  const periodEndExclusiveTs = zonedTimeToUtc(
    addDaysYmd(periodEnd, 1),
    "00:00",
  ).toISOString();

  // Egresos que ya se cargan por otro camino (tickets → maintenance_charge) o
  // que son de la propia liquidación (pagos/ajustes). Se filtran en JS para no
  // depender de `not.in` anidado en un `.or()` de PostgREST (el set es chico).
  const EXCLUDED_EXPENSE_REF_TYPES = new Set([
    "ticket",
    "settlement_payment",
    "settlement_adjustment",
  ]);
  const { data: expenseMovs } = await admin
    .from("cash_movements")
    .select("id, amount, currency, description, unit_id, category, ref_type")
    .eq("organization_id", organizationId)
    .eq("billable_to", "owner")
    .eq("direction", "out")
    .gte("occurred_at", periodStartTs)
    .lt("occurred_at", periodEndExclusiveTs)
    .not("category", "in", "(owner_settlement,transfer)")
    .or(ownerMatch.join(","));

  for (const m of expenseMovs ?? []) {
    const amt = Number(m.amount);
    if (!(amt > 0)) continue;
    const rt = m.ref_type as string | null;
    if (rt && EXCLUDED_EXPENSE_REF_TYPES.has(rt)) continue;
    // Alquileres tradicionales (migración 068) liquida sus propios gastos en
    // las rendiciones del módulo: acá se descontarían dos veces.
    if (rt && rt.startsWith("rental_")) continue;
    const desc = (m.description as string | null)?.trim();
    stats.expenseCount++;
    lines.push({
      line_type: "adjustment",
      ref_type: "cash_movement",
      ref_id: m.id as string,
      unit_id: (m.unit_id as string | null) ?? null,
      description: desc ? `Gasto: ${desc}` : "Gasto imputado al propietario",
      amount: round2(amt),
      sign: "-",
      currency: (m.currency as string | null) ?? BASE_CURRENCY,
      meta: null,
    });
  }

  return { lines, ticketIds: (tickets ?? []).map((t) => t.id), stats };
}

// ════════════════════════════════════════════════════════════════════════════
// generateOne — genera/regenera 1 liquidación SIN revalidar (lo hace el caller).
// Preserva las líneas is_manual=true al regenerar.
// ════════════════════════════════════════════════════════════════════════════
async function persistSettlement(opts: {
  admin: Admin;
  organizationId: string;
  ownerId: string;
  year: number;
  month: number;
  currency: string;
  userId: string;
  autoLines: ComputedLine[];
  ticketIds: string[];
}): Promise<{ settlement: OwnerSettlement; lineCount: number }> {
  const {
    admin,
    organizationId,
    ownerId,
    year,
    month,
    currency,
    userId,
    autoLines,
    ticketIds,
  } = opts;

  // Buscamos TODAS las liquidaciones del owner para el período (mono y multi
  // moneda). Una será el "principal" (la que casa con `currency`, default ARS);
  // el resto son "hermanas" históricas que vamos a anular y mergear.
  const { data: candidates } = await admin
    .from("owner_settlements")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("owner_id", ownerId)
    .eq("period_year", year)
    .eq("period_month", month);

  const existing =
    (candidates ?? []).find((s) => s.currency === currency) ?? null;
  const siblings = (candidates ?? []).filter(
    (s) => s.id !== existing?.id && s.status !== "anulada",
  );

  if (existing?.origin === "manual") {
    // Una liquidación armada en blanco (073) se carga a mano: regenerarla
    // conservaría esas filas pero les SUMARÍA las reservas del sistema, y lo
    // tipeado quedaría duplicado. Ni «Regenerar» ni «Generar todas» la tocan.
    throw new Error(MANUAL_SETTLEMENT_ERROR);
  }
  if (existing && existing.status !== "borrador") {
    // "ya está" lo usan generateSettlement y el lote para reconocer el caso;
    // el resto es la salida, la misma que muestra el diálogo «Generar».
    throw new Error(
      `Esta liquidación ya está ${existing.status}; no se puede regenerar. ${settlementRegenerateHint(existing.status)}`,
    );
  }
  for (const sib of siblings) {
    if (sib.status === "pagada" || sib.paid_movement_id) {
      // Una pagada no se puede anular a mano: la salida es anular el PAGO
      // (migración 069), que la deja revisada y sí se puede unificar.
      throw new Error(
        `La liquidación de ${sib.currency} ${year}-${String(month).padStart(2, "0")} ya está pagada y no se puede unificar. Si ese pago no se hizo, abrila y usá «Anular el pago» en su estado; después volvé a regenerar.`,
      );
    }
  }

  // Preservar ajustes manuales del settlement principal Y de las hermanas.
  // Las hermanas se anulan al final (status='anulada') y sus líneas manuales
  // se "trasladan" al principal manteniendo su currency original.
  let manualLines: SettlementLine[] = [];
  if (existing) {
    const { data: ml } = await admin
      .from("settlement_lines")
      .select("*")
      .eq("settlement_id", existing.id)
      .eq("is_manual", true);
    manualLines = (ml as SettlementLine[]) ?? [];
    await admin
      .from("settlement_lines")
      .delete()
      .eq("settlement_id", existing.id)
      .eq("is_manual", false);
  }

  const siblingManualLines: SettlementLine[] = [];
  if (siblings.length > 0) {
    const { data: sml } = await admin
      .from("settlement_lines")
      .select("*")
      .in(
        "settlement_id",
        siblings.map((s) => s.id),
      )
      .eq("is_manual", true);
    if (sml && sml.length > 0) {
      siblingManualLines.push(...(sml as SettlementLine[]));
    }
  }

  // Reservas cuya fila fue editada a mano: updateSettlementBookingRow marca sus
  // líneas con is_manual=true, así que ya quedaron preservadas arriba. NO volver
  // a insertar la línea automática de esas reservas — duplicaría ingreso y
  // comisión para el mismo ref_id, y entonces el editor mostraría la suma de
  // ambas líneas mientras la edición solo toca una ("se guarda pero no cambia").
  // Clave compuesta ref_type:ref_id (no solo ref_id): si una línea auto fue
  // editada a mano (booking, ticket o cash_movement), quedó preservada como
  // manual arriba; no la re-insertamos como auto para no duplicarla.
  const editedRefKeys = new Set(
    [...manualLines, ...siblingManualLines]
      .filter((l) => l.ref_type != null && l.ref_id != null)
      .map((l) => `${l.ref_type}:${l.ref_id}`),
  );
  const autoLinesToInsert = autoLines.filter(
    (l) =>
      !(
        l.ref_type != null &&
        l.ref_id != null &&
        editedRefKeys.has(`${l.ref_type}:${l.ref_id}`)
      ),
  );

  // Tasas de cambio existentes del settlement principal (las del usuario). Las
  // preservamos al regenerar — el cliente las edita aparte vía
  // setSettlementExchangeRate.
  const exchangeRates: Record<string, number> =
    (existing?.exchange_rates as Record<string, number> | null) ?? {};

  const totals = computeTotals(
    [
      ...autoLinesToInsert.map((l) => ({
        amount: l.amount,
        sign: l.sign,
        line_type: l.line_type,
        currency: l.currency,
      })),
      ...manualLines.map((l) => ({
        amount: Number(l.amount),
        sign: l.sign,
        line_type: l.line_type,
        currency: l.currency ?? currency,
      })),
      ...siblingManualLines.map((l) => ({
        amount: Number(l.amount),
        sign: l.sign,
        line_type: l.line_type,
        currency: l.currency ?? currency,
      })),
    ],
    currency,
    exchangeRates,
  );

  const payload = {
    organization_id: organizationId,
    owner_id: ownerId,
    period_year: year,
    period_month: month,
    currency,
    status: "borrador" as const,
    ...totals,
    generated_by: userId,
    generated_at: new Date().toISOString(),
  };

  let settlementId: string;
  if (existing) {
    const { error } = await admin
      .from("owner_settlements")
      .update(payload)
      .eq("id", existing.id);
    if (error) throw new Error(error.message);
    settlementId = existing.id;
  } else {
    const { data, error } = await admin
      .from("owner_settlements")
      .insert(payload)
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    settlementId = data.id as string;
  }

  if (autoLinesToInsert.length > 0) {
    const { error } = await admin.from("settlement_lines").insert(
      autoLinesToInsert.map((l, idx) => ({
        settlement_id: settlementId,
        line_type: l.line_type,
        ref_type: l.ref_type,
        ref_id: l.ref_id,
        unit_id: l.unit_id,
        description: l.description,
        amount: l.amount,
        sign: l.sign,
        currency: l.currency,
        is_manual: false,
        meta: l.meta,
        display_order: idx,
      })),
    );
    if (error) throw new Error(error.message);
  }

  // Reordenar los ajustes manuales del principal después de las líneas auto.
  // Updates independientes (distinto id c/u) → en paralelo, no en serie.
  if (manualLines.length > 0) {
    await Promise.all(
      manualLines.map((ml, i) =>
        admin
          .from("settlement_lines")
          .update({ display_order: autoLinesToInsert.length + i })
          .eq("id", ml.id),
      ),
    );
  }

  // Mergear hermanas: COPIAR (INSERT) las líneas manuales al settlement
  // principal y anular el documento original. Mantenemos las líneas en la
  // hermana intactas — queda como snapshot histórico read-only del documento
  // previo (auditoría). El filtro de `siblings` excluye anuladas, así que la
  // próxima regeneración no las re-procesa.
  if (siblingManualLines.length > 0) {
    const baseOffset = autoLinesToInsert.length + manualLines.length;
    const now = new Date().toISOString();
    const copies = siblingManualLines.map((l, i) => ({
      settlement_id: settlementId,
      line_type: l.line_type,
      ref_type: l.ref_type,
      ref_id: l.ref_id,
      unit_id: l.unit_id,
      description: l.description,
      amount: Number(l.amount),
      sign: l.sign,
      currency: l.currency ?? currency,
      is_manual: true,
      meta: l.meta,
      display_order: baseOffset + i,
      created_by: l.created_by ?? userId,
      updated_by: userId,
      updated_at: now,
    }));
    const { error } = await admin.from("settlement_lines").insert(copies);
    if (error) throw new Error(error.message);
  }
  if (siblings.length > 0) {
    // Sólo cambiamos status — NO tocamos líneas. La hermana anulada conserva
    // su detalle completo (totals persistidos + líneas originales) para que
    // el detalle siga mostrando el documento tal como estaba al cierre.
    await admin
      .from("owner_settlements")
      .update({
        status: "anulada",
        notes: `Mergeada al regenerar en ${currency}`,
        last_edited_by: userId,
        last_edited_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .in(
        "id",
        siblings.map((s) => s.id),
      );
  }

  if (ticketIds.length > 0) {
    await admin
      .from("maintenance_tickets")
      .update({
        charged_to_owner_at: new Date().toISOString(),
        charged_to_settlement_id: settlementId,
      })
      .in("id", ticketIds);
  }

  const { data: settlement } = await admin
    .from("owner_settlements")
    .select("*")
    .eq("id", settlementId)
    .single();

  return {
    settlement: settlement as OwnerSettlement,
    lineCount: autoLines.length + manualLines.length,
  };
}

/** Calcula las líneas y persiste 1 liquidación owner+moneda. Sin revalidar. */
async function generateOne(opts: {
  admin: Admin;
  organizationId: string;
  ownerId: string;
  year: number;
  month: number;
  currency: string;
  userId: string;
  commissionBase: CommissionBase;
}): Promise<{ settlement: OwnerSettlement; lineCount: number }> {
  const { admin, organizationId, ownerId, year, month, commissionBase } = opts;
  const { lines: autoLines, ticketIds } = await buildSettlementLines({
    admin,
    organizationId,
    ownerId,
    year,
    month,
    commissionBase,
  });
  return persistSettlement({ ...opts, autoLines, ticketIds });
}

/**
 * Base de la comisión de administración de la org. `?? DEFAULT` porque hasta
 * que se aplique la migración 058 la columna no existe y el contexto de
 * sesión la trae undefined.
 */
function commissionBaseOf(org: { commission_base?: CommissionBase | null }): CommissionBase {
  return org.commission_base ?? DEFAULT_COMMISSION_BASE;
}

// Helpers removidos en migración 027 (settlements multi-moneda):
//   • ownerUnitIds — el caller ya no necesitaba el listado de unidades para
//     "saltear" propietarios sin units; ahora persistSettlement lanza
//     NoUnitsError vía buildSettlementLines y el caller reporta el error.
//   • ownerCurrenciesForPeriod — el modelo viejo creaba un settlement por
//     moneda. Ahora hay un único settlement por owner+período que absorbe
//     todas las monedas en sus líneas.

/**
 * Genera (o regenera) la liquidación de un owner para un período mes/año.
 * Si está revisada/enviada/pagada, error. Preserva ajustes manuales.
 *
 * **Importante (Next.js prod):** errores esperados se devuelven como
 * `{ ok: false, reason, message }` en lugar de `throw`, porque Next.js
 * sanitiza el mensaje de cualquier excepción lanzada por un Server Action
 * en builds de producción (el cliente recibiría "An error occurred in the
 * Server Components render…" sin la causa real). Errores realmente
 * inesperados (DB, permisos) sí pueden seguir lanzándose.
 */
export async function generateSettlement(
  ownerId: string,
  year: number,
  month: number,
): Promise<
  | { ok: true; settlement: OwnerSettlement; lines: SettlementLine[] }
  | {
      ok: false;
      reason: "no_units" | "already_closed" | "manual" | "forbidden" | "unknown";
      message: string;
    }
> {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "create")) {
    return {
      ok: false,
      reason: "forbidden",
      message: "No tenés permisos para generar liquidaciones",
    };
  }
  const admin = createAdminClient();

  // Defensa multi-tenant: el ownerId viene del cliente. Validamos que sea de
  // esta org antes de generar (buildSettlementLines lee unit_owners/bookings/
  // tickets por owner/unidad, sin filtro de org — sin este check se podría
  // filtrar data de otra organización).
  const { data: ownerRow } = await admin
    .from("owners")
    .select("id")
    .eq("id", ownerId)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!ownerRow) {
    return {
      ok: false,
      reason: "unknown",
      message: "Propietario no encontrado",
    };
  }

  // Regenerar reescribe TODAS las líneas: es la acción más destructiva del
  // documento y hasta ahora no dejaba rastro en el historial. Fotografiamos el
  // estado previo (si la liquidación ya existía) para poder deshacerla.
  const { data: existing } = await admin
    .from("owner_settlements")
    .select("id, status")
    .eq("organization_id", organization.id)
    .eq("owner_id", ownerId)
    .eq("period_year", year)
    .eq("period_month", month)
    .eq("currency", BASE_CURRENCY)
    .maybeSingle();
  const priorSnapshot = existing
    ? await captureSettlementSnapshot(admin, existing.id)
    : null;

  let res: { settlement: OwnerSettlement; lineCount: number };
  try {
    res = await generateOne({
      admin,
      organizationId: organization.id,
      ownerId,
      year,
      month,
      // Las liquidaciones SIEMPRE se generan en ARS (moneda base). Las reservas
      // o cargos en otra moneda se incluyen en su moneda nativa y se convierten
      // al total cargando el TC del día en el detalle ("Tipos de cambio").
      currency: BASE_CURRENCY,
      userId: session.userId,
      commissionBase: commissionBaseOf(organization),
    });
  } catch (e) {
    const msg = (e as Error).message;
    if (msg === "NO_UNITS") {
      return {
        ok: false,
        reason: "no_units",
        message: "El propietario no tiene unidades asignadas",
      };
    }
    if (msg === MANUAL_SETTLEMENT_ERROR) {
      return { ok: false, reason: "manual", message: MANUAL_SETTLEMENT_MESSAGE };
    }
    if (/ya está/.test(msg)) {
      return { ok: false, reason: "already_closed", message: msg };
    }
    return { ok: false, reason: "unknown", message: msg };
  }

  // Multi-moneda: ya no creamos liquidaciones "hermanas" por moneda. La
  // liquidación principal absorbe TODAS las reservas (cada línea persiste su
  // currency) y el usuario ingresa el TC en el detalle (`exchange_rates`).
  // `persistSettlement` además anula y mergea hermanas en borrador que
  // hubieran quedado del modelo viejo (compat backward).

  const { data: linesData } = await admin
    .from("settlement_lines")
    .select("*")
    .eq("settlement_id", res.settlement.id)
    .order("display_order");

  // Sólo auditamos la REgeneración de un documento preexistente: crear una
  // liquidación nueva no tiene estado anterior que restaurar.
  if (priorSnapshot && existing?.id === res.settlement.id) {
    await admin.from("settlement_audit").insert({
      organization_id: organization.id,
      settlement_id: res.settlement.id,
      action: "regenerate",
      actor_user_id: session.userId,
      actor_name: actorNameOf(session),
      changes: {
        kind: "regenerate",
        lineas: {
          from: priorSnapshot.lines.length,
          to: (linesData ?? []).length,
        },
      },
      side_effects: [],
      snapshot: priorSnapshot,
    });
    await dropRedoStack(admin, res.settlement.id);
  }

  revalidateSettlement(res.settlement.id);
  return {
    ok: true,
    settlement: res.settlement,
    lines: (linesData as SettlementLine[]) ?? [],
  };
}

const blankSettlementSchema = z.object({
  ownerId: z.string().uuid(),
  year: z.number().int().min(2020).max(2100),
  month: z.number().int().min(1).max(12),
});

/**
 * Crea una liquidación EN BLANCO (migración 073): el documento vacío del
 * propietario para el período, sin ninguna línea automática. Se carga a mano
 * en el detalle con «Agregar reserva» / «Agregar cargo» y desde ahí sigue el
 * camino de cualquier otra (revisar, enviar, «Registrar pago» → Caja).
 *
 * Queda `origin = 'manual'`: persistSettlement se niega a regenerarla, así
 * «Regenerar» y «Generar todas» nunca le suman las reservas del sistema a lo
 * que la persona cargó.
 *
 * Una por propietario y período (el índice único ignora el estado): si ya hay
 * una, se devuelve su id para abrirla en lugar de crear otra.
 */
export async function createBlankSettlement(
  input: z.input<typeof blankSettlementSchema>,
): Promise<
  | { ok: true; settlementId: string }
  | {
      ok: false;
      reason: "exists" | "forbidden" | "invalid";
      message: string;
      settlementId?: string;
    }
> {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "create")) {
    return {
      ok: false,
      reason: "forbidden",
      message: "No tenés permisos para crear liquidaciones",
    };
  }
  const parsed = blankSettlementSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, reason: "invalid", message: "Elegí el propietario y el período" };
  }
  const { ownerId, year, month } = parsed.data;
  const admin = createAdminClient();

  const { data: owner } = await admin
    .from("owners")
    .select("id, full_name")
    .eq("id", ownerId)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!owner) {
    return { ok: false, reason: "invalid", message: "Propietario no encontrado" };
  }

  const period = formatPeriod(year, month);
  const name = (owner.full_name as string).trim();
  const findExisting = () =>
    admin
      .from("owner_settlements")
      .select("id, status")
      .eq("organization_id", organization.id)
      .eq("owner_id", ownerId)
      .eq("period_year", year)
      .eq("period_month", month)
      .eq("currency", BASE_CURRENCY)
      .maybeSingle();
  const existsResult = (row: { id: string; status: string }) => ({
    ok: false as const,
    reason: "exists" as const,
    settlementId: row.id,
    message:
      row.status === "anulada"
        ? `Hay una liquidación anulada de ${period} para ${name} y bloquea crear otra: eliminala desde la lista de Liquidaciones.`
        : `${name} ya tiene una liquidación de ${period}. Abrila y cargale lo que falte.`,
  });

  const { data: existing } = await findExisting();
  if (existing) return existsResult(existing as { id: string; status: string });

  const now = new Date().toISOString();
  const { data, error } = await admin
    .from("owner_settlements")
    .insert({
      organization_id: organization.id,
      owner_id: ownerId,
      period_year: year,
      period_month: month,
      currency: BASE_CURRENCY,
      status: "borrador",
      origin: "manual",
      generated_by: session.userId,
      generated_at: now,
      last_edited_by: session.userId,
      last_edited_at: now,
    })
    .select("id")
    .single();
  if (error) {
    // Doble click / dos personas a la vez: la otra ya la creó.
    if (error.code === "23505") {
      const { data: raced } = await findExisting();
      if (raced) return existsResult(raced as { id: string; status: string });
    }
    throw new Error(error.message);
  }
  const settlementId = data.id as string;

  // Sin snapshot: no es un cambio que se deshaga, es el nacimiento del
  // documento (deshacer sólo recorre entradas con foto).
  await admin.from("settlement_audit").insert({
    organization_id: organization.id,
    settlement_id: settlementId,
    action: "create",
    actor_user_id: session.userId,
    actor_name: actorNameOf(session),
    changes: { kind: "create_blank", periodo: period },
    side_effects: [],
  });

  revalidateSettlement(settlementId);
  return { ok: true, settlementId };
}

/** Totales de la previsualización, por moneda nativa (sin convertir). */
interface PreviewCurrencyTotals {
  gross: number;
  channelCommission: number;
  commission: number;
  /** Gastos SIN la comisión del canal (a diferencia de `deductions_amount`). */
  deductions: number;
  net: number;
}

/**
 * Previsualización de "Generar liquidación": las mismas líneas que produciría
 * la generación, con cero escrituras (dryRun). Sirve para que el diálogo
 * muestre qué va a entrar ANTES de crear el documento y, cuando no entra nada,
 * explique por qué (temporarias con check-out en otro mes, etc.).
 *
 * Los totales van por moneda nativa: todavía no existe el settlement que
 * guarda los tipos de cambio, así que no hay forma honesta de sumar en ARS.
 * Sólo cuenta las líneas automáticas — los ajustes manuales de un borrador
 * previo se conservan al regenerar, pero no son parte de "lo que entra".
 */
export async function previewSettlement(
  ownerId: string,
  year: number,
  month: number,
): Promise<
  | {
      ok: true;
      /** Reservas distintas que generan líneas. */
      bookings: number;
      lines: number;
      byCurrency: Record<string, PreviewCurrencyTotals>;
      stats: SettlementBuildStats;
      /** Liquidación ya existente para owner+período (moneda base), si la hay. */
      existing: { id: string; status: SettlementStatus; origin: "auto" | "manual" } | null;
    }
  | { ok: false; reason: "no_units" | "forbidden" | "unknown"; message: string }
> {
  await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "view")) {
    return {
      ok: false,
      reason: "forbidden",
      message: "No tenés permisos para ver liquidaciones",
    };
  }
  // Un propietario sólo puede previsualizar lo suyo.
  const ownerScope = await getOwnerScope();
  if (ownerScope && ownerScope.ownerId !== ownerId) {
    return {
      ok: false,
      reason: "forbidden",
      message: "No tenés permisos para ver liquidaciones",
    };
  }
  const parsed = z
    .object({
      ownerId: z.string().uuid(),
      year: z.coerce.number().int().min(2000).max(2100),
      month: z.coerce.number().int().min(1).max(12),
    })
    .safeParse({ ownerId, year, month });
  if (!parsed.success) {
    return { ok: false, reason: "unknown", message: "Parámetros inválidos" };
  }
  const admin = createAdminClient();

  // Misma defensa multi-tenant que generateSettlement: buildSettlementLines
  // lee por owner/unidad sin filtro de org.
  const { data: ownerRow } = await admin
    .from("owners")
    .select("id")
    .eq("id", parsed.data.ownerId)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!ownerRow) {
    return { ok: false, reason: "unknown", message: "Propietario no encontrado" };
  }

  let built: Awaited<ReturnType<typeof buildSettlementLines>>;
  try {
    built = await buildSettlementLines({
      admin,
      organizationId: organization.id,
      ownerId: parsed.data.ownerId,
      year: parsed.data.year,
      month: parsed.data.month,
      commissionBase: commissionBaseOf(organization),
      dryRun: true,
    });
  } catch (e) {
    const msg = (e as Error).message;
    if (msg === "NO_UNITS") {
      return {
        ok: false,
        reason: "no_units",
        message: "El propietario no tiene unidades asignadas",
      };
    }
    return { ok: false, reason: "unknown", message: msg };
  }

  const byCurrency: Record<string, PreviewCurrencyTotals> = {};
  const bookingIds = new Set<string>();
  for (const l of built.lines) {
    if (l.ref_type === "booking" && l.ref_id) bookingIds.add(l.ref_id);
    const t = (byCurrency[l.currency] ??= {
      gross: 0,
      channelCommission: 0,
      commission: 0,
      deductions: 0,
      net: 0,
    });
    const amt = Number(l.amount) || 0;
    if (l.sign === "+") {
      t.gross += amt;
      t.net += amt;
    } else {
      t.net -= amt;
      if (l.line_type === "commission") t.commission += amt;
      else if (l.line_type === "channel_commission") t.channelCommission += amt;
      else t.deductions += amt;
    }
  }
  for (const t of Object.values(byCurrency)) {
    t.gross = round2(t.gross);
    t.channelCommission = round2(t.channelCommission);
    t.commission = round2(t.commission);
    t.deductions = round2(t.deductions);
    t.net = round2(t.net);
  }

  const { data: existing } = await admin
    .from("owner_settlements")
    .select("id, status, origin")
    .eq("organization_id", organization.id)
    .eq("owner_id", parsed.data.ownerId)
    .eq("period_year", parsed.data.year)
    .eq("period_month", parsed.data.month)
    .eq("currency", BASE_CURRENCY)
    .maybeSingle();

  return {
    ok: true,
    bookings: bookingIds.size,
    lines: built.lines.length,
    byCurrency,
    stats: built.stats,
    existing: existing
      ? {
          id: existing.id as string,
          status: existing.status as SettlementStatus,
          origin: (existing.origin as "auto" | "manual" | null) ?? "auto",
        }
      : null,
  };
}

/**
 * Genera/regenera en lote todas las liquidaciones de un período para todos los
 * propietarios activos de la org. No pisa liquidaciones cerradas (las saltea).
 */
export async function generateSettlementsForPeriod(
  year: number,
  month: number,
): Promise<PeriodGenerationResult[]> {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "create")) {
    throw new Error("No tenés permisos para generar liquidaciones");
  }
  const admin = createAdminClient();

  const { data: owners } = await admin
    .from("owners")
    .select("id, full_name")
    .eq("organization_id", organization.id)
    .eq("active", true)
    .order("full_name");

  // Cada owner es independiente: sus settlements/líneas son disjuntos por
  // owner_id y los tickets se filtran por related_owner_id (un ticket pertenece
  // a un solo owner), así que NO hay race de doble cobro. Procesamos en tandas
  // acotadas para cortar el wall-clock serial (era O(owners) × ~10 queries en
  // serie) sin saturar el pooler con orgs de muchos propietarios.
  const processOwner = async (o: {
    id: string;
    full_name: string;
  }): Promise<PeriodGenerationResult> => {
    try {
      const { lines: autoLines, ticketIds } = await buildSettlementLines({
        admin,
        organizationId: organization.id,
        ownerId: o.id,
        year,
        month,
        commissionBase: commissionBaseOf(organization),
      });

      // Mismo tratamiento que la regeneración individual: si la liquidación ya
      // existía, esto la REescribe. Sin snapshot ni entrada de auditoría, el
      // siguiente "Deshacer" saltaría por encima de la regeneración y
      // restauraría un estado anterior a ella sin avisar.
      const { data: prior } = await admin
        .from("owner_settlements")
        .select("id")
        .eq("organization_id", organization.id)
        .eq("owner_id", o.id)
        .eq("period_year", year)
        .eq("period_month", month)
        .eq("currency", BASE_CURRENCY)
        .maybeSingle();
      const priorSnapshot = prior
        ? await captureSettlementSnapshot(admin, prior.id)
        : null;

      const r = await persistSettlement({
        admin,
        organizationId: organization.id,
        ownerId: o.id,
        year,
        month,
        currency: BASE_CURRENCY,
        userId: session.userId,
        autoLines,
        ticketIds,
      });

      if (priorSnapshot && prior?.id === r.settlement.id) {
        await admin.from("settlement_audit").insert({
          organization_id: organization.id,
          settlement_id: r.settlement.id,
          action: "regenerate",
          actor_user_id: session.userId,
          actor_name: actorNameOf(session),
          changes: {
            kind: "regenerate",
            lote: true,
            lineas: { from: priorSnapshot.lines.length, to: r.lineCount },
          },
          side_effects: [],
          snapshot: priorSnapshot,
        });
        await dropRedoStack(admin, r.settlement.id);
      }

      return {
        owner_id: o.id,
        owner_name: o.full_name,
        ok: true,
        net: Number(r.settlement.net_payable),
        currency: BASE_CURRENCY,
        lines: r.lineCount,
      };
    } catch (e) {
      const msg = (e as Error).message;
      return {
        owner_id: o.id,
        owner_name: o.full_name,
        ok: false,
        currency: BASE_CURRENCY,
        skipped:
          msg === "NO_UNITS"
            ? "Sin unidades asignadas"
            : msg === MANUAL_SETTLEMENT_ERROR
              ? "Armada a mano (no se regenera)"
              : /ya está/.test(msg)
              ? "Ya cerrada (no se regenera)"
              : msg,
      };
    }
  };

  const CONCURRENCY = 8;
  const ownerList = owners ?? [];
  const results: PeriodGenerationResult[] = [];
  for (let i = 0; i < ownerList.length; i += CONCURRENCY) {
    const chunk = ownerList.slice(i, i + CONCURRENCY);
    results.push(...(await Promise.all(chunk.map(processOwner))));
  }

  revalidateSettlement();
  return results;
}

// ════════════════════════════════════════════════════════════════════════════
// Edición de líneas + impacto en Caja + auditoría
//
// Regla de negocio (confirmada con el usuario): editar una liquidación YA
// PAGADA NO reescribe el egreso original. Postea un asiento de AJUSTE en Caja
// por la diferencia de neto (ref_type='settlement_adjustment', vinculado a la
// liquidación) y deja registro en settlement_audit de quién lo hizo y qué
// cambió. Editar antes del pago solo recalcula el neto (impacta Caja al pagar).
// ════════════════════════════════════════════════════════════════════════════

type EditableSettlement = {
  id: string;
  status: string;
  organization_id: string;
  owner_id: string;
  period_year: number;
  period_month: number;
  /** Período del ciclo de ajuste — viaja al detalle del asiento de Caja. */
  period_index: number | null;
  period_cycle: number | null;
  /** Período por departamento (074), crudo de la base. */
  unit_periods: unknown;
  currency: string;
  net_payable: number;
  paid_movement_id: string | null;
  /** Estado del documento ANTES de la mutación en curso (migración 047). */
  snapshot: SettlementSnapshot;
};

// ════════════════════════════════════════════════════════════════════════════
// Deshacer / Rehacer — snapshots del documento (migración 047)
//
// Cada mutación guarda en su entrada de `settlement_audit` el estado COMPLETO
// del documento previo al cambio. Deshacer restaura ese estado vía el RPC
// `settlement_restore_snapshot` (atómico). Ver el encabezado de la migración
// para el modelo completo.
//
// Los totales NO se snapshotean: son derivados y los recalcula
// `reconcileAfterEdit` a partir de las líneas restauradas.
// ════════════════════════════════════════════════════════════════════════════

export interface SettlementSnapshot {
  v: 1;
  header: {
    unit_order: unknown;
    exchange_rates: unknown;
    period_index: number | null;
    period_cycle: number | null;
    period_note: string | null;
    /**
     * Período por departamento (migración 074). Opcional: los snapshots
     * anteriores no lo traen y el RPC los restaura con `{}`.
     */
    unit_periods?: UnitPeriods;
  };
  lines: Record<string, unknown>[];
  /**
   * Tickets de mantenimiento cobrados a esta liquidación. Generar los marca y
   * borrar la liquidación los libera: sin esto, deshacer una regeneración
   * dejaría tickets marcados como "ya cobrados" sin línea que los cobre — no
   * volverían a aparecer en ninguna liquidación futura.
   */
  tickets: { id: string; charged_to_owner_at: string | null }[];
}

/**
 * Fotografía restaurable de la liquidación. Se toma ANTES de mutar, desde los
 * dos puntos por los que pasan todas las acciones de edición
 * (`loadEditableSettlement` / `loadEditableSettlementMinimal`), así ninguna
 * acción nueva puede olvidarse de registrarla.
 */
async function captureSettlementSnapshot(
  admin: Admin,
  settlementId: string,
): Promise<SettlementSnapshot> {
  const [{ data: lines }, { data: header }, { data: tickets }] =
    await Promise.all([
      admin
        .from("settlement_lines")
        .select("*")
        .eq("settlement_id", settlementId)
        .order("display_order", { ascending: true }),
      admin
        .from("owner_settlements")
        .select(
          "unit_order, exchange_rates, period_index, period_cycle, period_note, unit_periods",
        )
        .eq("id", settlementId)
        .maybeSingle(),
      admin
        .from("maintenance_tickets")
        .select("id, charged_to_owner_at")
        .eq("charged_to_settlement_id", settlementId),
    ]);

  return {
    v: 1,
    header: {
      unit_order: header?.unit_order ?? [],
      exchange_rates: header?.exchange_rates ?? {},
      period_index: header?.period_index ?? null,
      period_cycle: header?.period_cycle ?? null,
      period_note: header?.period_note ?? null,
      // Tal cual está en la base (ya validado por el CHECK): restaurarlo
      // "limpio" podría perder una entrada que el documento todavía usa.
      unit_periods: (header?.unit_periods ?? {}) as UnitPeriods,
    },
    lines: (lines ?? []) as Record<string, unknown>[],
    tickets: (tickets ?? []) as {
      id: string;
      charged_to_owner_at: string | null;
    }[],
  };
}

/**
 * Una edición nueva descarta la pila de rehacer (comportamiento clásico de
 * undo/redo: si deshacés y después editás, la rama deshecha se abandona).
 * `undone_at` se conserva — el historial es inmutable y tiene que seguir
 * mostrando que ese cambio existió y se deshizo.
 */
async function dropRedoStack(admin: Admin, settlementId: string) {
  await admin
    .from("settlement_audit")
    .update({ redo_snapshot: null })
    .eq("settlement_id", settlementId)
    .not("undone_at", "is", null)
    .not("redo_snapshot", "is", null);
}

async function recomputeSettlementTotals(admin: Admin, settlementId: string) {
  // Multi-moneda: leemos también `currency` de cada línea + `currency`
  // (base) y `exchange_rates` del settlement padre, así un cambio de TC
  // recalcula correctamente sin que tengamos que rehidratar nada más.
  const [{ data: lines }, { data: parent }] = await Promise.all([
    admin
      .from("settlement_lines")
      .select("amount, sign, line_type, currency")
      .eq("settlement_id", settlementId),
    admin
      .from("owner_settlements")
      .select("currency, exchange_rates")
      .eq("id", settlementId)
      .maybeSingle(),
  ]);
  const baseCurrency = (parent?.currency as string | null) ?? BASE_CURRENCY;
  const exchangeRates =
    (parent?.exchange_rates as Record<string, number> | null) ?? {};
  const totals = computeTotals(
    (lines ?? []).map((l) => ({
      amount: Number(l.amount),
      sign: l.sign as "+" | "-",
      line_type: l.line_type as SettlementLine["line_type"],
      currency: (l.currency as string | null) ?? baseCurrency,
    })),
    baseCurrency,
    exchangeRates,
  );
  await admin.from("owner_settlements").update(totals).eq("id", settlementId);
  return totals;
}

/** Liquidación de la org y editable (cualquier estado salvo "anulada"). */
async function loadEditableSettlement(
  admin: Admin,
  organizationId: string,
  settlementId: string,
): Promise<EditableSettlement> {
  const { data: s } = await admin
    .from("owner_settlements")
    .select(
      "id, status, organization_id, owner_id, period_year, period_month, period_index, period_cycle, unit_periods, currency, net_payable, paid_movement_id",
    )
    .eq("id", settlementId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!s) throw new Error("Liquidación no encontrada");
  if (!EDITABLE_STATUSES.includes(s.status as SettlementStatus)) {
    // Sólo "anulada" queda afuera de EDITABLE_STATUSES. Antes decía "anulá o
    // regenerá antes de editar": ya está anulada y una anulada no se regenera.
    throw new Error(`La liquidación está ${s.status}: no se puede editar.`);
  }
  const snapshot = await captureSettlementSnapshot(admin, settlementId);
  return {
    ...s,
    net_payable: Number(s.net_payable),
    snapshot,
  } as EditableSettlement;
}

function actorNameOf(
  session: Awaited<ReturnType<typeof requireSession>>,
): string {
  return session.profile.full_name?.trim() || session.email || "Usuario";
}

/**
 * Cierra cualquier mutación de líneas: recalcula totales; si la liquidación ya
 * tiene pago registrado postea el asiento de ajuste por el delta de neto;
 * escribe la auditoría; sella last_edited_*; revalida (incluida Caja si hubo
 * asiento). Idempotente respecto a la lectura del neto previo (`before`).
 */
async function reconcileAfterEdit(opts: {
  admin: Admin;
  before: EditableSettlement;
  userId: string;
  actorName: string;
  action: SettlementAuditEntry["action"];
  changes: Record<string, unknown>;
  /** Línea humana de qué cambió (va en la descripción del asiento de Caja). */
  reason: string;
  /**
   * false = "solo visual": aplica el cambio al documento y recalcula el neto,
   * pero NO postea el asiento de ajuste en Caja aunque la liquidación esté
   * pagada (el egreso original queda intacto). Default true.
   */
  impactCaja?: boolean;
  /**
   * false = la entrada NO entra en la pila de deshacer y no descarta la rama
   * de rehacer. Lo usan `undoSettlementEdit` / `redoSettlementEdit`: quedan
   * registradas en el historial, pero no son ellas mismas deshacibles (para eso
   * está el botón contrario). Default true.
   */
  undoable?: boolean;
}): Promise<{
  netBefore: number;
  netAfter: number;
  delta: number;
  adjustmentId: string | null;
  visualOnly: boolean;
}> {
  const { admin, before, userId, actorName, action, changes, reason } = opts;
  const impactCaja = opts.impactCaja !== false;
  const netBefore = round2(Number(before.net_payable));

  const totals = await recomputeSettlementTotals(admin, before.id);
  const netAfter = round2(Number(totals.net_payable));
  const delta = round2(netAfter - netBefore);

  const sideEffects: string[] = [];
  if (Math.abs(delta) >= 0.005) {
    sideEffects.push(
      `Neto ${formatMoney(netBefore, before.currency)} → ${formatMoney(netAfter, before.currency)}`,
    );
  }

  // ── Impacto en Caja: solo si ya hay pago registrado Y el usuario lo pidió ──
  const visualOnly = !impactCaja;
  let adjustmentId: string | null = null;
  let adjustmentAccountId: string | null = null;
  if (before.paid_movement_id && Math.abs(delta) >= 0.01 && impactCaja) {
    const { data: payMov } = await admin
      .from("cash_movements")
      .select("account_id")
      .eq("id", before.paid_movement_id)
      .maybeSingle();
    if (payMov) {
      const periodLabel = await settlementPeriodText(
        admin,
        before.organization_id,
        before,
      );
      const direction = delta > 0 ? "out" : "in";
      const amount = round2(Math.abs(delta));
      const { data: adj, error: adjErr } = await admin
        .from("cash_movements")
        .insert({
          organization_id: before.organization_id,
          account_id: payMov.account_id,
          direction,
          amount,
          currency: before.currency,
          category: "owner_settlement",
          ref_type: "settlement_adjustment",
          ref_id: before.id,
          owner_id: before.owner_id,
          billable_to: "owner",
          description: `Ajuste liquidación ${periodLabel} · ${reason} · por ${actorName}`,
          occurred_at: new Date().toISOString(),
          created_by: userId,
        })
        .select("id")
        .single();
      if (adjErr) {
        throw new Error(
          `No se pudo registrar el ajuste en Caja: ${adjErr.message}`,
        );
      }
      // Carrera con «Anular el pago» (migración 069): si el pago se anuló
      // mientras se editaba, este ajuste quedaría colgado de una liquidación
      // revisada, protegido por el candado de Caja y sin forma de borrarlo.
      // El UPDATE espera el candado de fila del RPC y, si el pago ya no es el
      // mismo, no matchea: se borra el ajuste recién creado. Si la consulta
      // falla, el ajuste queda (es lo que pasaba siempre).
      const { data: stillPaid, error: stillPaidErr } = await admin
        .from("owner_settlements")
        .update({ last_edited_by: userId, last_edited_at: new Date().toISOString() })
        .eq("id", before.id)
        .eq("organization_id", before.organization_id)
        .eq("paid_movement_id", before.paid_movement_id)
        .select("id");
      if (!stillPaidErr && (!stillPaid || stillPaid.length === 0)) {
        await admin
          .from("cash_movements")
          .delete()
          .eq("id", adj.id)
          .eq("organization_id", before.organization_id);
        sideEffects.push(
          "Sin impacto en Caja: el pago se anuló mientras se editaba",
        );
      } else {
        adjustmentId = adj.id as string;
        adjustmentAccountId = payMov.account_id as string;
        sideEffects.push(
          `${direction === "out" ? "Egreso" : "Ingreso"} de ajuste en Caja ${formatMoney(amount, before.currency)}`,
        );
      }
    }
  } else if (
    before.paid_movement_id &&
    Math.abs(delta) >= 0.01 &&
    !impactCaja
  ) {
    sideEffects.push("Solo visual — sin impacto en Caja (egreso intacto)");
  } else if (!before.paid_movement_id && Math.abs(delta) >= 0.01) {
    sideEffects.push(
      impactCaja
        ? "Impacta en Caja al registrar el pago"
        : "Solo visual — sin impacto en Caja",
    );
  }

  const now = new Date().toISOString();
  await admin
    .from("owner_settlements")
    .update({ last_edited_by: userId, last_edited_at: now, updated_at: now })
    .eq("id", before.id);

  await admin.from("settlement_audit").insert({
    organization_id: before.organization_id,
    settlement_id: before.id,
    action,
    actor_user_id: userId,
    actor_name: actorName,
    changes: { ...changes, caja: impactCaja ? "impacto" : "solo_visual" },
    side_effects: sideEffects,
    // `undoable: false` → deshacer/rehacer, que no se apilan sobre sí mismos.
    snapshot: opts.undoable === false ? null : before.snapshot,
  });

  // Una edición normal abandona la rama deshecha; deshacer/rehacer la conservan.
  if (opts.undoable !== false) {
    await dropRedoStack(admin, before.id);
  }

  revalidateSettlement(before.id);
  if (adjustmentId) {
    revalidatePath("/dashboard/caja");
    if (adjustmentAccountId) {
      revalidatePath(`/dashboard/caja/${adjustmentAccountId}`);
    }
    revalidatePath("/dashboard/alertas");
    revalidatePath("/dashboard");
  }

  return { netBefore, netAfter, delta, adjustmentId, visualOnly };
}

const lineInputSchema = z.object({
  settlement_id: z.string().uuid(),
  line_type: z.enum(LINE_TYPES),
  description: z.string().min(2, "Describí el ajuste").max(200),
  unit_id: z.string().uuid().optional().nullable(),
  amount: z.coerce.number().positive("El importe debe ser mayor a 0"),
  sign: z.enum(["+", "-"]),
  /**
   * Moneda del cargo. Default 'ARS' (la base). Útil cuando el propietario
   * recibe un gasto en USD que querés reflejar sin convertir en el documento.
   */
  currency: z.string().min(3).max(8).optional(),
  /** false = solo visual (no postea ajuste en Caja). Default true. */
  impact_caja: z.boolean().optional(),
});

export async function addSettlementLine(input: z.input<typeof lineInputSchema>) {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    throw new Error("No tenés permisos para editar liquidaciones");
  }
  const v = lineInputSchema.parse(input);
  // Lo que cobró el propietario siempre resta: es plata que ya tiene él.
  if (v.line_type === "owner_collected") v.sign = "-";
  const admin = createAdminClient();
  const before = await loadEditableSettlement(
    admin,
    organization.id,
    v.settlement_id,
  );

  const { data: last } = await admin
    .from("settlement_lines")
    .select("display_order")
    .eq("settlement_id", v.settlement_id)
    .order("display_order", { ascending: false })
    .limit(1)
    .maybeSingle();
  const nextOrder = (Number(last?.display_order ?? -1) || 0) + 1;

  const { error } = await admin.from("settlement_lines").insert({
    settlement_id: v.settlement_id,
    line_type: v.line_type,
    ref_type: "manual",
    ref_id: null,
    unit_id: v.unit_id ?? null,
    description: v.description,
    amount: v.amount,
    sign: v.sign,
    currency: v.currency ?? before.currency,
    is_manual: true,
    meta: null,
    display_order: nextOrder,
    created_by: session.userId,
    updated_by: session.userId,
    updated_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);

  return reconcileAfterEdit({
    admin,
    before,
    userId: session.userId,
    actorName: actorNameOf(session),
    action: "line_add",
    changes: {
      description: v.description,
      amount: { from: 0, to: v.amount },
      sign: v.sign,
    },
    reason: `agregó "${v.description}" (${v.sign}${formatMoney(v.amount, before.currency)})`,
    impactCaja: v.impact_caja,
  });
}

const lineUpdateSchema = z.object({
  id: z.string().uuid(),
  description: z.string().min(2).max(200).optional(),
  amount: z.coerce.number().positive().optional(),
  sign: z.enum(["+", "-"]).optional(),
  line_type: z.enum(LINE_TYPES).optional(),
  unit_id: z.string().uuid().nullable().optional(),
  /**
   * Moneda de la línea. Necesario para corregir líneas heredadas de
   * liquidaciones mono-moneda viejas (pre-027) donde el monto en pesos quedó
   * marcado como USD y al aplicar TC se multiplica al pedo.
   */
  currency: z.string().min(3).max(8).optional(),
  /** false = solo visual (no postea ajuste en Caja). Default true. */
  impact_caja: z.boolean().optional(),
});

/** Editar una línea suelta (típicamente un "otro cargo"/ajuste). Queda
 * is_manual=true para sobrevivir una regeneración. */
export async function updateSettlementLine(
  input: z.input<typeof lineUpdateSchema>,
) {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    throw new Error("No tenés permisos para editar liquidaciones");
  }
  const v = lineUpdateSchema.parse(input);
  const admin = createAdminClient();

  const { data: line } = await admin
    .from("settlement_lines")
    .select("id, settlement_id, description, amount, sign, line_type, currency")
    .eq("id", v.id)
    .maybeSingle();
  if (!line) throw new Error("Línea no encontrada");
  const before = await loadEditableSettlement(
    admin,
    organization.id,
    line.settlement_id,
  );
  // Lo que cobró el propietario siempre resta (también al pasar un ajuste a
  // ese tipo).
  if ((v.line_type ?? line.line_type) === "owner_collected") v.sign = "-";

  const patch: Record<string, unknown> = {
    is_manual: true,
    updated_by: session.userId,
    updated_at: new Date().toISOString(),
  };
  if (v.description !== undefined) patch.description = v.description;
  if (v.amount !== undefined) patch.amount = v.amount;
  if (v.sign !== undefined) patch.sign = v.sign;
  if (v.line_type !== undefined) patch.line_type = v.line_type;
  if (v.unit_id !== undefined) patch.unit_id = v.unit_id;
  if (v.currency !== undefined) patch.currency = v.currency;

  const { error } = await admin
    .from("settlement_lines")
    .update(patch)
    .eq("id", v.id);
  if (error) throw new Error(error.message);

  const changes: Record<string, unknown> = {};
  if (v.amount !== undefined && Number(line.amount) !== v.amount) {
    changes.amount = { from: Number(line.amount), to: v.amount };
  }
  if (v.sign !== undefined && line.sign !== v.sign) {
    changes.sign = { from: line.sign, to: v.sign };
  }
  if (v.description !== undefined && line.description !== v.description) {
    changes.description = { from: line.description, to: v.description };
  }
  if (v.currency !== undefined && line.currency !== v.currency) {
    changes.currency = { from: line.currency, to: v.currency };
  }

  return reconcileAfterEdit({
    admin,
    before,
    userId: session.userId,
    actorName: actorNameOf(session),
    action: "line_update",
    changes: { line: line.description, ...changes },
    reason: `editó "${line.description}"`,
    impactCaja: v.impact_caja,
  });
}

export async function deleteSettlementLine(
  lineId: string,
  impactCaja: boolean = true,
) {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    throw new Error("No tenés permisos para editar liquidaciones");
  }
  const id = z.string().uuid().parse(lineId);
  const admin = createAdminClient();

  const { data: line } = await admin
    .from("settlement_lines")
    .select("id, settlement_id, description, amount, sign")
    .eq("id", id)
    .maybeSingle();
  if (!line) throw new Error("Línea no encontrada");
  const before = await loadEditableSettlement(
    admin,
    organization.id,
    line.settlement_id,
  );

  const { error } = await admin.from("settlement_lines").delete().eq("id", id);
  if (error) throw new Error(error.message);

  return reconcileAfterEdit({
    admin,
    before,
    userId: session.userId,
    actorName: actorNameOf(session),
    action: "line_delete",
    changes: {
      description: line.description,
      amount: { from: Number(line.amount), to: 0 },
      sign: line.sign,
    },
    reason: `eliminó "${line.description}"`,
    impactCaja,
  });
}

/** Quita una reserva completa de la liquidación (todas las líneas del grupo)
 * en una sola operación → un único asiento de ajuste si está pagada. */
export async function removeSettlementBookingRow(input: {
  settlement_id: string;
  ref_id: string;
  impact_caja?: boolean;
}) {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    throw new Error("No tenés permisos para editar liquidaciones");
  }
  const settlementId = z.string().uuid().parse(input.settlement_id);
  const refId = z.string().uuid().parse(input.ref_id);
  const admin = createAdminClient();
  const before = await loadEditableSettlement(
    admin,
    organization.id,
    settlementId,
  );

  const { data: group } = await admin
    .from("settlement_lines")
    .select("id, description, meta")
    .eq("settlement_id", settlementId)
    .eq("ref_type", "booking")
    .eq("ref_id", refId);
  if (!group || group.length === 0) {
    throw new Error("Reserva no encontrada en la liquidación");
  }
  const label =
    (group.find((g) => g.meta)?.meta as SettlementLineMeta | null)
      ?.guest_name ?? "Reserva";

  const { error } = await admin
    .from("settlement_lines")
    .delete()
    .eq("settlement_id", settlementId)
    .eq("ref_type", "booking")
    .eq("ref_id", refId);
  if (error) throw new Error(error.message);

  return reconcileAfterEdit({
    admin,
    before,
    userId: session.userId,
    actorName: actorNameOf(session),
    action: "line_delete",
    changes: { reserva: label, lineas_eliminadas: group.length },
    reason: `quitó la reserva de ${label}`,
    impactCaja: input.impact_caja,
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Editar una fila de reserva de la planilla — "liquidar más/menos noches".
// Toca de forma atómica las 3 líneas del grupo (ingreso + comisión + gastos),
// actualiza el snapshot meta (noches/fechas/huésped) y reconcilia Caja+audit.
// ════════════════════════════════════════════════════════════════════════════
const bookingRowSchema = z.object({
  settlement_id: z.string().uuid(),
  ref_id: z.string().uuid(),
  nights: z.coerce.number().int().min(0).max(366),
  gross: z.coerce.number().min(0, "El bruto no puede ser negativo"),
  commission: z.coerce.number().min(0),
  expenses: z.coerce.number().min(0),
  /**
   * Comisión del canal (Booking, Airbnb…). Opcional: si no viene, la línea
   * `channel_commission` del grupo queda como está (no se pisa ni se borra).
   */
  channel_commission: z.coerce.number().min(0).optional(),
  guest_name: z.string().max(160).optional().nullable(),
  check_in: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  check_out: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  /**
   * Moneda del grupo. Se aplica a las 3 líneas (ingreso + comisión + gastos)
   * para mantener consistencia: una reserva vive en una sola moneda.
   * Si no se manda, las líneas conservan su currency actual.
   */
  currency: z.string().min(3).max(8).optional(),
  /** false = solo visual (no postea ajuste en Caja). Default true. */
  impact_caja: z.boolean().optional(),
});

export async function updateSettlementBookingRow(
  input: z.input<typeof bookingRowSchema>,
) {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    throw new Error("No tenés permisos para editar liquidaciones");
  }
  const v = bookingRowSchema.parse(input);
  const admin = createAdminClient();
  const before = await loadEditableSettlement(
    admin,
    organization.id,
    v.settlement_id,
  );

  const { data: groupRaw } = await admin
    .from("settlement_lines")
    .select("*, unit:units(id, code, name)")
    .eq("settlement_id", v.settlement_id)
    .eq("ref_type", "booking")
    .eq("ref_id", v.ref_id)
    .order("display_order");
  const group = (groupRaw ?? []) as Array<
    SettlementLine & { unit: { id: string; code: string; name: string } | null }
  >;
  if (group.length === 0) throw new Error("Reserva no encontrada en la liquidación");

  // Una reserva puede tener líneas de ingreso/comisión DUPLICADAS para el mismo
  // ref_id (regeneraciones previas las generaban). statement-model las SUMA al
  // dibujar la fila, así que el editor abre con esa suma; pero la edición solo
  // toca una línea. Tomamos la primera como canónica y colapsamos las sobrantes
  // —igual que ya se hace con los gastos— para que la liquidación quede sana y
  // la edición se refleje 1:1.
  const primaryRevenueLines = group.filter(
    (g) =>
      g.sign === "+" &&
      (g.line_type === "booking_revenue" ||
        g.line_type === "monthly_rent_fraction"),
  );
  const revenueLines =
    primaryRevenueLines.length > 0
      ? primaryRevenueLines
      : group.filter((g) => g.sign === "+");
  const revenue = revenueLines[0];
  if (!revenue) throw new Error("La reserva no tiene línea de ingreso");
  const commissionLines = group.filter((g) => g.line_type === "commission");
  const commissionLine = commissionLines[0];
  // La comisión del canal tiene su propia columna en la planilla: NO entra en
  // el colapso a "Gastos" de abajo (si entrara, la primera edición de la fila
  // la fundiría con la limpieza y la línea desaparecería).
  const channelLines = group.filter((g) => g.line_type === "channel_commission");
  const channelLine = channelLines[0];
  const deductionLines = group.filter(
    (g) =>
      g.sign === "-" &&
      g.line_type !== "commission" &&
      g.line_type !== "channel_commission",
  );
  // Líneas de ingreso/comisión duplicadas a eliminar (queda solo la primera).
  const staleDuplicateIds = [
    ...revenueLines.slice(1),
    ...commissionLines.slice(1),
    ...channelLines.slice(1),
  ].map((g) => g.id);

  const oldMeta: SettlementLineMeta = revenue.meta ?? {};
  const oldNights = oldMeta.nights ?? null;
  // Los valores "viejos" para el historial reflejan lo que el usuario veía en
  // la planilla: la SUMA del grupo (statement-model agrupa por ref_id y suma).
  const oldGross = round2(
    revenueLines.reduce((a, g) => a + Number(g.amount), 0),
  );
  const oldCommission = round2(
    commissionLines.reduce((a, g) => a + Number(g.amount), 0),
  );
  const oldExpenses = round2(
    deductionLines.reduce((a, g) => a + Number(g.amount), 0),
  );
  const oldChannel = round2(
    channelLines.reduce((a, g) => a + Number(g.amount), 0),
  );
  // undefined = "no tocar": la línea del canal se conserva tal cual.
  const newChannel =
    v.channel_commission !== undefined ? round2(v.channel_commission) : oldChannel;

  const unitCode = revenue.unit?.code ?? "—";
  const checkIn = v.check_in ?? oldMeta.check_in ?? null;
  const checkOut = v.check_out ?? oldMeta.check_out ?? null;
  const guestName = v.guest_name?.trim() || oldMeta.guest_name || null;
  // El % se guarda sobre la MISMA base con la que el editor lo recalcula
  // (booking-economics): bruto, o bruto − canal si la fila se liquidó
  // net_of_channel. Si se guardara siempre sobre el bruto, una fila con canal
  // derivaría el % en cada guardado (17% en vez de 20%) y el próximo recálculo
  // del editor pagaría de más al propietario. Filas viejas sin base = bruto.
  const rowBase: CommissionBase = oldMeta.commission_base ?? "gross";
  const pctBaseAmount =
    rowBase === "net_of_channel" ? round2(v.gross - newChannel) : v.gross;
  const commissionPct =
    pctBaseAmount > 0
      ? round2((v.commission / pctBaseAmount) * 100)
      : oldMeta.commission_pct ?? null;
  const isMensual = oldMeta.mode === "mensual";
  const rangeLabel =
    checkIn && checkOut ? `${checkIn} → ${checkOut}` : `${v.nights} noches`;
  const newDescription = isMensual
    ? `Renta mensual ${rangeLabel} (${v.nights}${oldMeta.prorate_of ? `/${oldMeta.prorate_of}` : ""} días) — ${unitCode}`
    : `Reserva ${rangeLabel} (${unitCode})`;
  const newMeta: SettlementLineMeta = {
    ...oldMeta,
    nights: v.nights,
    check_in: checkIn,
    check_out: checkOut,
    guest_name: guestName,
    commission_pct: commissionPct,
  };

  const now = new Date().toISOString();
  // El grupo siempre vive en una sola moneda — si el usuario la cambió, la
  // aplicamos a todas las líneas que toquemos abajo. Si no, conservamos la
  // que ya tenía la línea de ingreso (que define la moneda del grupo).
  const groupCurrency = v.currency ?? revenue.currency;
  const stamp = {
    is_manual: true,
    updated_by: session.userId,
    updated_at: now,
  };
  const stampCurrency =
    v.currency !== undefined ? { currency: groupCurrency } : {};

  // 1) Línea de ingreso
  {
    const { error } = await admin
      .from("settlement_lines")
      .update({
        ...stamp,
        ...stampCurrency,
        amount: round2(v.gross),
        description: newDescription,
        meta: newMeta,
      })
      .eq("id", revenue.id);
    if (error) throw new Error(error.message);
  }

  // 2) Comisión
  if (commissionLine) {
    const { error } = await admin
      .from("settlement_lines")
      .update({
        ...stamp,
        ...stampCurrency,
        amount: round2(v.commission),
        description: `Comisión${commissionPct != null ? ` ${commissionPct}%` : ""}${isMensual ? " (mensual prorrateada)" : ""}`,
      })
      .eq("id", commissionLine.id);
    if (error) throw new Error(error.message);
  } else if (v.commission > 0) {
    const { error } = await admin.from("settlement_lines").insert({
      settlement_id: v.settlement_id,
      line_type: "commission",
      ref_type: "booking",
      ref_id: v.ref_id,
      unit_id: revenue.unit_id,
      description: `Comisión${commissionPct != null ? ` ${commissionPct}%` : ""}`,
      amount: round2(v.commission),
      sign: "-",
      currency: groupCurrency,
      meta: null,
      display_order: (revenue.display_order ?? 0) + 1,
      created_by: session.userId,
      ...stamp,
    });
    if (error) throw new Error(error.message);
  }

  // 2b) Comisión del canal — misma mecánica que la comisión, pero opcional:
  //     sólo si el editor la mandó. En 0 se borra (no dejamos una línea vacía
  //     que haga aparecer la columna "Canal" en el documento).
  if (v.channel_commission !== undefined) {
    if (channelLine && newChannel > 0) {
      const { error } = await admin
        .from("settlement_lines")
        .update({
          ...stamp,
          ...stampCurrency,
          amount: newChannel,
        })
        .eq("id", channelLine.id);
      if (error) throw new Error(error.message);
    } else if (channelLine) {
      const { error } = await admin
        .from("settlement_lines")
        .delete()
        .eq("id", channelLine.id);
      if (error) throw new Error(error.message);
    } else if (newChannel > 0) {
      const { error } = await admin.from("settlement_lines").insert({
        settlement_id: v.settlement_id,
        line_type: "channel_commission",
        ref_type: "booking",
        ref_id: v.ref_id,
        unit_id: revenue.unit_id,
        description: "Comisión del canal",
        amount: newChannel,
        sign: "-",
        currency: groupCurrency,
        meta: null,
        display_order: (revenue.display_order ?? 0) + 1,
        created_by: session.userId,
        ...stamp,
      });
      if (error) throw new Error(error.message);
    }
  }

  // 3) Gastos — colapsamos a una sola línea "Gastos" (lo que muestra la
  //    planilla por fila). Reescribimos la primera, borramos sobrantes.
  if (v.expenses > 0) {
    if (deductionLines.length > 0) {
      const keep = deductionLines[0];
      const { error } = await admin
        .from("settlement_lines")
        .update({
          ...stamp,
          ...stampCurrency,
          line_type: "expenses_fraction",
          amount: round2(v.expenses),
          description: "Gastos",
        })
        .eq("id", keep.id);
      if (error) throw new Error(error.message);
      const extra = deductionLines.slice(1).map((g) => g.id);
      if (extra.length > 0) {
        await admin.from("settlement_lines").delete().in("id", extra);
      }
    } else {
      const { error } = await admin.from("settlement_lines").insert({
        settlement_id: v.settlement_id,
        line_type: "expenses_fraction",
        ref_type: "booking",
        ref_id: v.ref_id,
        unit_id: revenue.unit_id,
        description: "Gastos",
        amount: round2(v.expenses),
        sign: "-",
        currency: groupCurrency,
        meta: null,
        display_order: (revenue.display_order ?? 0) + 2,
        created_by: session.userId,
        ...stamp,
      });
      if (error) throw new Error(error.message);
    }
  } else if (deductionLines.length > 0) {
    await admin
      .from("settlement_lines")
      .delete()
      .in(
        "id",
        deductionLines.map((g) => g.id),
      );
  }

  // 4) Eliminar las líneas de ingreso/comisión duplicadas del grupo. Esto
  //    auto-sana las liquidaciones afectadas por la duplicación histórica: con
  //    una sola línea de cada tipo, recomputeSettlementTotals vuelve a dar el
  //    total correcto y la fila pasa a mostrar exactamente lo editado.
  if (staleDuplicateIds.length > 0) {
    const { error } = await admin
      .from("settlement_lines")
      .delete()
      .in("id", staleDuplicateIds);
    if (error) throw new Error(error.message);
  }

  const currencyChanged =
    v.currency !== undefined && v.currency !== revenue.currency;

  return reconcileAfterEdit({
    admin,
    before,
    userId: session.userId,
    actorName: actorNameOf(session),
    action: "row_update",
    changes: {
      reserva: guestName ?? unitCode,
      noches: { from: oldNights, to: v.nights },
      bruto: { from: oldGross, to: round2(v.gross) },
      comision: { from: oldCommission, to: round2(v.commission) },
      ...(oldChannel !== newChannel
        ? { comision_canal: { from: oldChannel, to: newChannel } }
        : {}),
      gastos: { from: oldExpenses, to: round2(v.expenses) },
      ...(currencyChanged
        ? { moneda: { from: revenue.currency, to: groupCurrency } }
        : {}),
    },
    reason:
      oldNights != null && oldNights !== v.nights
        ? `${guestName ?? unitCode}: ${oldNights}→${v.nights} noches`
        : `${guestName ?? unitCode}: bruto ${formatMoney(oldGross, before.currency)} → ${formatMoney(v.gross, before.currency)}`,
    impactCaja: v.impact_caja,
  });
}

/**
 * "Traer datos de la reserva": rearma la fila de UNA reserva con lo que dice
 * hoy el calendario (bruto, comisión, canal, limpieza), con las mismas reglas
 * que la generación.
 *
 * Existe porque "Regenerar" respeta las filas editadas a mano — a propósito:
 * ahí vive la tarifa acordada con el propietario —, y entonces una fila editada
 * (aunque sólo se hayan tocado los gastos) ya no seguía los cambios de su
 * reserva. Habitana 24/09/2026: Beatriz Soria quedó en $72.500 con la reserva
 * en $120.000.
 *
 * Los "Gastos" cargados a mano en la fila se conservan (reemplazan a la
 * limpieza automática, como en el editor). Si no quedan, la fila vuelve a ser
 * automática y "Regenerar" la sigue actualizando sola.
 */
export async function refreshSettlementBookingRow(input: {
  settlement_id: string;
  ref_id: string;
  impact_caja?: boolean;
}): Promise<
  | { ok: true; delta: number; adjustmentId: string | null; visualOnly: boolean; keptExpenses: boolean }
  | { ok: false; error: string }
> {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    return { ok: false, error: "No tenés permisos para editar liquidaciones" };
  }
  const v = z
    .object({
      settlement_id: z.string().uuid(),
      ref_id: z.string().uuid(),
      impact_caja: z.boolean().optional(),
    })
    .safeParse(input);
  if (!v.success) return { ok: false, error: "Datos inválidos" };
  const admin = createAdminClient();

  let before: EditableSettlement;
  try {
    before = await loadEditableSettlement(admin, organization.id, v.data.settlement_id);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }

  const { data: groupRaw } = await admin
    .from("settlement_lines")
    .select("*")
    .eq("settlement_id", before.id)
    .eq("ref_type", "booking")
    .eq("ref_id", v.data.ref_id)
    .order("display_order");
  const group = (groupRaw ?? []) as SettlementLine[];
  if (group.length === 0) {
    return { ok: false, error: "Esa reserva no está en la liquidación" };
  }
  const { data: booking } = await admin
    .from("bookings")
    .select("id")
    .eq("id", v.data.ref_id)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!booking) {
    return {
      ok: false,
      error: "Esta fila se cargó a mano: no tiene una reserva en el calendario de donde traer datos.",
    };
  }

  const { lines } = await buildSettlementLines({
    admin,
    organizationId: organization.id,
    ownerId: before.owner_id,
    year: before.period_year,
    month: before.period_month,
    commissionBase: commissionBaseOf(organization),
    dryRun: true,
  });
  const fresh = lines.filter(
    (l) => l.ref_type === "booking" && l.ref_id === v.data.ref_id,
  );
  if (fresh.length === 0) {
    return {
      ok: false,
      error:
        "Esta reserva ya no entra en esta liquidación: cambió de fechas o de unidad, o se canceló. Si no corresponde, quitala de la liquidación.",
    };
  }

  const keptExpenses = group.filter(
    (l) => l.is_manual && l.line_type === "expenses_fraction",
  );
  const keepIds = new Set(keptExpenses.map((l) => l.id));
  const toInsert = fresh.filter(
    (l) => !(keptExpenses.length > 0 && l.line_type === "cleaning_charge"),
  );

  const sumOf = (ls: Array<{ line_type: string; amount: number | string }>, types: string[]) =>
    round2(ls.filter((l) => types.includes(l.line_type)).reduce((a, l) => a + Number(l.amount), 0));
  const REVENUE = ["booking_revenue", "monthly_rent_fraction"];
  const oldGross = sumOf(group, REVENUE);
  const oldCommission = sumOf(group, ["commission"]);
  const oldChannel = sumOf(group, ["channel_commission"]);
  const oldExpenses = round2(
    group
      .filter((l) => l.sign === "-" && !["commission", "channel_commission"].includes(l.line_type))
      .reduce((a, l) => a + Number(l.amount), 0),
  );
  const newGross = sumOf(toInsert, REVENUE);
  const newCommission = sumOf(toInsert, ["commission"]);
  const newChannel = sumOf(toInsert, ["channel_commission"]);
  const newExpenses = round2(
    sumOf(toInsert, ["cleaning_charge", "expenses_fraction"]) +
      keptExpenses.reduce((a, l) => a + Number(l.amount), 0),
  );

  const toDelete = group.filter((l) => !keepIds.has(l.id)).map((l) => l.id);
  if (toDelete.length > 0) {
    const { error } = await admin.from("settlement_lines").delete().in("id", toDelete);
    if (error) return { ok: false, error: error.message };
  }

  const now = new Date().toISOString();
  const baseOrder = Math.min(...group.map((l) => Number(l.display_order ?? 0)));
  // Mismas claves en todos los objetos: PostgREST manda NULL (no DEFAULT) a
  // las columnas que falten en alguno de un insert en lote.
  const rows = toInsert.map((l, i) => ({
    settlement_id: before.id,
    line_type: l.line_type,
    ref_type: l.ref_type,
    ref_id: l.ref_id,
    unit_id: l.unit_id,
    description: l.description,
    amount: l.amount,
    sign: l.sign,
    currency: l.currency,
    meta: l.meta,
    // Con gastos manuales la fila sigue siendo "editada": si volviera a ser
    // automática, Regenerar le sumaría también la limpieza.
    is_manual: keptExpenses.length > 0,
    display_order: baseOrder + i,
    created_by: session.userId,
    updated_by: session.userId,
    updated_at: now,
  }));
  const { error: insErr } = await admin.from("settlement_lines").insert(rows);
  if (insErr) return { ok: false, error: insErr.message };

  const guest =
    (fresh.find((l) => REVENUE.includes(l.line_type))?.meta?.guest_name as string | null | undefined) ??
    null;
  try {
    const res = await reconcileAfterEdit({
      admin,
      before,
      userId: session.userId,
      actorName: actorNameOf(session),
      action: "row_update",
      changes: {
        reserva: guest ?? "Reserva",
        origen: "Traída de la reserva",
        bruto: { from: oldGross, to: newGross },
        comision: { from: oldCommission, to: newCommission },
        ...(oldChannel !== newChannel
          ? { comision_canal: { from: oldChannel, to: newChannel } }
          : {}),
        gastos: { from: oldExpenses, to: newExpenses },
      },
      reason: `${guest ?? "Reserva"}: datos traídos de la reserva`,
      impactCaja: v.data.impact_caja,
    });
    return {
      ok: true,
      delta: res.delta,
      adjustmentId: res.adjustmentId,
      visualOnly: res.visualOnly,
      keptExpenses: keptExpenses.length > 0,
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Filas de la liquidación cuya reserva cambió después de armarlas. Compara la
 * huella guardada en el meta (`booking_total`, `booking_cleaning_fee`) con la
 * reserva de hoy — así una fila editada a mano a la tarifa del propietario NO
 * cuenta como diferencia, pero un cambio posterior de la reserva sí. Las filas
 * automáticas además comparan fechas y canal. Filas viejas sin huella: sólo
 * cancelación y (si son automáticas) fechas/canal.
 */
export async function listSettlementBookingDrift(
  settlementId: string,
): Promise<Array<{ ref_id: string; reasons: string[] }>> {
  await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) return [];
  const admin = createAdminClient();

  const { data: s } = await admin
    .from("owner_settlements")
    .select("id, status")
    .eq("id", settlementId)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!s || !EDITABLE_STATUSES.includes(s.status as SettlementStatus)) return [];

  const { data: linesRaw } = await admin
    .from("settlement_lines")
    .select("ref_id, line_type, is_manual, meta, currency")
    .eq("settlement_id", settlementId)
    .eq("ref_type", "booking")
    .eq("line_type", "booking_revenue");
  const revenue = (linesRaw ?? []) as Array<
    Pick<SettlementLine, "ref_id" | "line_type" | "is_manual" | "meta" | "currency">
  >;
  const refIds = [...new Set(revenue.map((l) => l.ref_id).filter((x): x is string => !!x))];
  if (refIds.length === 0) return [];

  const { data: bookings } = await admin
    .from("bookings")
    .select("id, status, total_amount, cleaning_fee, check_in_date, check_out_date, source, currency")
    .eq("organization_id", organization.id)
    .in("id", refIds);
  const byId = new Map((bookings ?? []).map((b) => [b.id as string, b]));

  const out: Array<{ ref_id: string; reasons: string[] }> = [];
  for (const l of revenue) {
    if (!l.ref_id) continue;
    const b = byId.get(l.ref_id);
    // Sin reserva detrás = fila cargada a mano (ref_id sintético): no hay con qué comparar.
    if (!b) continue;
    const m = l.meta ?? {};
    if (m.mode === "mensual") continue;
    const cur = (b.currency as string | null) ?? l.currency;
    const reasons: string[] = [];
    if (b.status === "cancelada" || b.status === "no_show") {
      reasons.push("La reserva está cancelada");
    }
    if (m.booking_total != null && round2(Number(b.total_amount ?? 0)) !== round2(Number(m.booking_total))) {
      reasons.push(
        `Total de la reserva: ${formatMoney(Number(m.booking_total), cur)} → ${formatMoney(Number(b.total_amount ?? 0), cur)}`,
      );
    }
    if (
      m.booking_cleaning_fee != null &&
      round2(Number(b.cleaning_fee ?? 0)) !== round2(Number(m.booking_cleaning_fee))
    ) {
      reasons.push(
        `Limpieza: ${formatMoney(Number(m.booking_cleaning_fee), cur)} → ${formatMoney(Number(b.cleaning_fee ?? 0), cur)}`,
      );
    }
    if (!l.is_manual) {
      if (m.check_in && m.check_out && (m.check_in !== b.check_in_date || m.check_out !== b.check_out_date)) {
        reasons.push(`Fechas: ${b.check_in_date} → ${b.check_out_date}`);
      }
      if (m.source && b.source && m.source !== b.source) {
        const label =
          BOOKING_SOURCE_META[b.source as keyof typeof BOOKING_SOURCE_META]?.label ?? b.source;
        reasons.push(`Canal: ${label}`);
      }
    }
    if (reasons.length > 0) out.push({ ref_id: l.ref_id, reasons });
  }
  return out;
}

const addBookingRowSchema = z.object({
  settlement_id: z.string().uuid(),
  unit_id: z.string().uuid(),
  guest_name: z.string().trim().max(160).optional().nullable(),
  check_in: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable(),
  check_out: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable(),
  nights: z.coerce.number().int().min(0).max(366),
  gross: z.coerce.number().min(0, "El bruto no puede ser negativo"),
  commission: z.coerce.number().min(0),
  expenses: z.coerce.number().min(0),
  /** Comisión del canal (Booking, Airbnb…), opcional. */
  channel_commission: z.coerce.number().min(0).optional(),
  /** Moneda de la reserva cargada a mano. Default = base del settlement. */
  currency: z.string().min(3).max(8).optional(),
});

/**
 * Agrega una reserva cargada a mano a la liquidación: un grupo de líneas
 * (ingreso + comisión + gastos) con ref_type='booking' y un ref_id SINTÉTICO
 * — no apunta a ninguna fila de `bookings`. Suma al neto del documento pero NO
 * crea una reserva en el calendario ni mueve Caja (reconcilia con
 * impactCaja=false). Queda is_manual=true: se edita/elimina como cualquier fila
 * y sobrevive a "Regenerar" (buildSettlementLines nunca recrea un ref_id que no
 * corresponde a una reserva real).
 */
export async function addSettlementBookingRow(
  input: z.input<typeof addBookingRowSchema>,
) {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    throw new Error("No tenés permisos para editar liquidaciones");
  }
  const v = addBookingRowSchema.parse(input);
  const admin = createAdminClient();
  const before = await loadEditableSettlement(
    admin,
    organization.id,
    v.settlement_id,
  );

  const { data: unit } = await admin
    .from("units")
    .select("id, code")
    .eq("id", v.unit_id)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!unit) throw new Error("Unidad no encontrada");

  // ref_id sintético: agrupa las líneas como una fila de reserva en la planilla
  // sin tocar la tabla `bookings`.
  const refId = randomUUID();
  const now = new Date().toISOString();

  const { data: last } = await admin
    .from("settlement_lines")
    .select("display_order")
    .eq("settlement_id", v.settlement_id)
    .order("display_order", { ascending: false })
    .limit(1)
    .maybeSingle();
  const baseOrder = (Number(last?.display_order ?? -1) || 0) + 1;

  // La fila nace con la base de la org; el % se guarda sobre esa misma base
  // (bruto, o bruto − canal) para que el editor lo lea y recalcule igual.
  const rowBase = commissionBaseOf(organization);
  const channelAmount = round2(v.channel_commission ?? 0);
  const pctBaseAmount =
    rowBase === "net_of_channel" ? round2(v.gross - channelAmount) : v.gross;
  const commissionPct =
    pctBaseAmount > 0 ? round2((v.commission / pctBaseAmount) * 100) : null;
  const guestName = v.guest_name?.trim() || null;
  const rangeLabel =
    v.check_in && v.check_out
      ? `${v.check_in} → ${v.check_out}`
      : `${v.nights} noches`;

  const lineCurrency = v.currency ?? before.currency;
  const stamp = {
    is_manual: true,
    created_by: session.userId,
    updated_by: session.userId,
    updated_at: now,
  };

  const lines: Array<Record<string, unknown>> = [
    {
      settlement_id: v.settlement_id,
      line_type: "booking_revenue",
      ref_type: "booking",
      ref_id: refId,
      unit_id: v.unit_id,
      description: `Reserva ${rangeLabel} (${unit.code})`,
      amount: round2(v.gross),
      sign: "+",
      currency: lineCurrency,
      meta: {
        guest_name: guestName,
        nights: v.nights,
        check_in: v.check_in ?? null,
        check_out: v.check_out ?? null,
        source: "manual",
        mode: "temporario",
        commission_pct: commissionPct,
        commission_base: rowBase,
      },
      display_order: baseOrder,
      ...stamp,
    },
  ];
  if (channelAmount > 0) {
    lines.push({
      settlement_id: v.settlement_id,
      line_type: "channel_commission",
      ref_type: "booking",
      ref_id: refId,
      unit_id: v.unit_id,
      description: "Comisión del canal",
      amount: channelAmount,
      sign: "-",
      currency: lineCurrency,
      meta: null,
      display_order: baseOrder + 1,
      ...stamp,
    });
  }
  if (v.commission > 0) {
    lines.push({
      settlement_id: v.settlement_id,
      line_type: "commission",
      ref_type: "booking",
      ref_id: refId,
      unit_id: v.unit_id,
      description: `Comisión${commissionPct != null ? ` ${commissionPct}%` : ""}`,
      amount: round2(v.commission),
      sign: "-",
      currency: lineCurrency,
      meta: null,
      display_order: baseOrder + 2,
      ...stamp,
    });
  }
  if (v.expenses > 0) {
    lines.push({
      settlement_id: v.settlement_id,
      line_type: "expenses_fraction",
      ref_type: "booking",
      ref_id: refId,
      unit_id: v.unit_id,
      description: "Gastos",
      amount: round2(v.expenses),
      sign: "-",
      currency: lineCurrency,
      meta: null,
      display_order: baseOrder + 3,
      ...stamp,
    });
  }

  const { error } = await admin.from("settlement_lines").insert(lines);
  if (error) throw new Error(error.message);

  return reconcileAfterEdit({
    admin,
    before,
    userId: session.userId,
    actorName: actorNameOf(session),
    action: "row_add",
    changes: {
      reserva: guestName ?? unit.code,
      bruto: { from: 0, to: round2(v.gross) },
      comision: { from: 0, to: round2(v.commission) },
      ...(channelAmount > 0
        ? { comision_canal: { from: 0, to: channelAmount } }
        : {}),
      gastos: { from: 0, to: round2(v.expenses) },
    },
    reason: `agregó la reserva de ${guestName ?? unit.code} (${formatMoney(v.gross, before.currency)})`,
    impactCaja: false,
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Reordenamiento y movimiento — no cambian totales ni neto, solo posiciones
// (display_order / unit_order). No reconcilian Caja porque no afectan saldo.
// Sí sellan last_edited_* + audit para que el cambio quede trazado.
// ════════════════════════════════════════════════════════════════════════════

async function loadEditableSettlementMinimal(
  admin: Admin,
  organizationId: string,
  settlementId: string,
): Promise<{
  id: string;
  status: string;
  organization_id: string;
  snapshot: SettlementSnapshot;
}> {
  const { data: s } = await admin
    .from("owner_settlements")
    .select("id, status, organization_id")
    .eq("id", settlementId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!s) throw new Error("Liquidación no encontrada");
  if (!EDITABLE_STATUSES.includes(s.status as SettlementStatus)) {
    // Sólo "anulada" queda afuera de EDITABLE_STATUSES. Antes decía "anulá o
    // regenerá antes de editar": ya está anulada y una anulada no se regenera.
    throw new Error(`La liquidación está ${s.status}: no se puede editar.`);
  }
  // Los reordenamientos también son deshacibles: sin snapshot, un drag&drop
  // desafortunado sobre un documento largo no tendría vuelta atrás.
  const snapshot = await captureSettlementSnapshot(admin, settlementId);
  return { ...s, snapshot } as {
    id: string;
    status: string;
    organization_id: string;
    snapshot: SettlementSnapshot;
  };
}

async function sealOrderEdit(
  admin: Admin,
  settlementId: string,
  organizationId: string,
  userId: string,
  actorName: string,
  action: SettlementAuditEntry["action"],
  changes: Record<string, unknown>,
  snapshot: SettlementSnapshot | null = null,
) {
  const now = new Date().toISOString();
  await admin
    .from("owner_settlements")
    .update({ last_edited_by: userId, last_edited_at: now, updated_at: now })
    .eq("id", settlementId);
  await admin.from("settlement_audit").insert({
    organization_id: organizationId,
    settlement_id: settlementId,
    action,
    actor_user_id: userId,
    actor_name: actorName,
    changes,
    side_effects: [],
    snapshot,
  });
  if (snapshot) await dropRedoStack(admin, settlementId);
  revalidateSettlement(settlementId);
}

const reorderLinesSchema = z.object({
  settlement_id: z.string().uuid(),
  ordered_line_ids: z.array(z.string().uuid()).min(1).max(500),
});

/**
 * Reordena los "Otros cargos" (líneas sueltas — ref_type != 'booking') de una
 * liquidación. Recibe el array completo de line IDs en el orden deseado y
 * reescribe `display_order` para reflejarlo. No toca líneas de booking ni
 * cambia totales.
 */
export async function reorderSettlementLines(
  input: z.input<typeof reorderLinesSchema>,
) {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    throw new Error("No tenés permisos para editar liquidaciones");
  }
  const v = reorderLinesSchema.parse(input);
  const admin = createAdminClient();
  const s = await loadEditableSettlementMinimal(
    admin,
    organization.id,
    v.settlement_id,
  );

  // Verifica que TODAS las líneas pertenezcan a este settlement y NO sean
  // de booking (los reorden de reservas usan otra action).
  const { data: lines } = await admin
    .from("settlement_lines")
    .select("id, ref_type, display_order")
    .eq("settlement_id", s.id)
    .in("id", v.ordered_line_ids);
  if (!lines || lines.length !== v.ordered_line_ids.length) {
    throw new Error("Líneas no encontradas o no pertenecen a esta liquidación");
  }
  if (lines.some((l) => l.ref_type === "booking")) {
    throw new Error(
      "No se pueden reordenar líneas de reserva desde acá (usá reorderSettlementBookings)",
    );
  }

  // Reservamos el bloque de display_order más alto para no chocar con valores
  // existentes durante el update (no hay constraint UNIQUE pero igual evita
  // estados intermedios visibles a otras lecturas).
  const { data: maxRow } = await admin
    .from("settlement_lines")
    .select("display_order")
    .eq("settlement_id", s.id)
    .order("display_order", { ascending: false })
    .limit(1)
    .maybeSingle();
  const base = Number(maxRow?.display_order ?? 0) + 1000;

  for (let i = 0; i < v.ordered_line_ids.length; i++) {
    const { error } = await admin
      .from("settlement_lines")
      .update({ display_order: base + i })
      .eq("id", v.ordered_line_ids[i])
      .eq("settlement_id", s.id);
    if (error) throw new Error(error.message);
  }

  await sealOrderEdit(
    admin,
    s.id,
    organization.id,
    session.userId,
    actorNameOf(session),
    "line_update",
    { kind: "reorder_lines", count: v.ordered_line_ids.length },
    s.snapshot,
  );

  return { ok: true as const };
}

const reorderBookingsSchema = z.object({
  settlement_id: z.string().uuid(),
  unit_id: z.string().uuid(),
  ordered_ref_ids: z.array(z.string().uuid()).min(1).max(500),
});

/**
 * Reordena las RESERVAS dentro de una unidad. Recibe los ref_id de los grupos
 * (cada grupo = 3 líneas: ingreso + comisión + gastos) y reescribe el
 * display_order de las 3 líneas de cada grupo, manteniendo el offset interno.
 */
export async function reorderSettlementBookings(
  input: z.input<typeof reorderBookingsSchema>,
) {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    throw new Error("No tenés permisos para editar liquidaciones");
  }
  const v = reorderBookingsSchema.parse(input);
  const admin = createAdminClient();
  const s = await loadEditableSettlementMinimal(
    admin,
    organization.id,
    v.settlement_id,
  );

  const { data: lines } = await admin
    .from("settlement_lines")
    .select("id, ref_id, line_type, display_order, unit_id")
    .eq("settlement_id", s.id)
    .eq("ref_type", "booking")
    .in("ref_id", v.ordered_ref_ids);
  if (!lines || lines.length === 0) {
    throw new Error("Reservas no encontradas");
  }

  // Agrupar por ref_id manteniendo el offset interno (booking_revenue=0,
  // commission=1, expenses_fraction/otros=2). Si la línea no es revenue ni
  // commission, asignamos offset según orden actual relativo dentro del grupo.
  const groups = new Map<
    string,
    Array<{ id: string; line_type: string; currentOrder: number }>
  >();
  for (const l of lines) {
    if (!l.ref_id) continue;
    const arr = groups.get(l.ref_id) ?? [];
    arr.push({
      id: l.id,
      line_type: l.line_type,
      currentOrder: Number(l.display_order ?? 0),
    });
    groups.set(l.ref_id, arr);
  }
  for (const ref of v.ordered_ref_ids) {
    if (!groups.has(ref)) {
      throw new Error("Una de las reservas no existe en la liquidación");
    }
  }

  // Reserva un bloque alto para evitar choques durante el update.
  const { data: maxRow } = await admin
    .from("settlement_lines")
    .select("display_order")
    .eq("settlement_id", s.id)
    .order("display_order", { ascending: false })
    .limit(1)
    .maybeSingle();
  const base = Number(maxRow?.display_order ?? 0) + 1000;

  // Cada grupo ocupa 10 slots — sobra para los <=3 líneas y deja "huecos"
  // por si se agregan más líneas al grupo a futuro.
  const STEP = 10;
  for (let i = 0; i < v.ordered_ref_ids.length; i++) {
    const ref = v.ordered_ref_ids[i];
    const grp = groups.get(ref)!;
    // Conservamos el orden relativo actual entre las líneas del grupo —
    // así revenue queda primero, comisión segundo, etc.
    grp.sort((a, b) => a.currentOrder - b.currentOrder);
    const slotBase = base + i * STEP;
    for (let j = 0; j < grp.length; j++) {
      const { error } = await admin
        .from("settlement_lines")
        .update({ display_order: slotBase + j })
        .eq("id", grp[j].id);
      if (error) throw new Error(error.message);
    }
  }

  await sealOrderEdit(
    admin,
    s.id,
    organization.id,
    session.userId,
    actorNameOf(session),
    "row_update",
    {
      kind: "reorder_bookings",
      unit_id: v.unit_id,
      count: v.ordered_ref_ids.length,
    },
    s.snapshot,
  );

  return { ok: true as const };
}

const reorderUnitsSchema = z.object({
  settlement_id: z.string().uuid(),
  ordered_unit_ids: z.array(z.string().uuid()).min(1).max(200),
});

/**
 * Persiste el orden personalizado de unidades del documento en
 * `owner_settlements.unit_order` (jsonb). Las unidades fuera del array caen
 * al final ordenadas alfabéticamente por code (ver buildStatementModel).
 */
export async function reorderSettlementUnits(
  input: z.input<typeof reorderUnitsSchema>,
) {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    throw new Error("No tenés permisos para editar liquidaciones");
  }
  const v = reorderUnitsSchema.parse(input);
  const admin = createAdminClient();
  const s = await loadEditableSettlementMinimal(
    admin,
    organization.id,
    v.settlement_id,
  );

  const now = new Date().toISOString();
  const { error } = await admin
    .from("owner_settlements")
    .update({
      unit_order: v.ordered_unit_ids,
      last_edited_by: session.userId,
      last_edited_at: now,
      updated_at: now,
    })
    .eq("id", s.id);
  if (error) throw new Error(error.message);

  await admin.from("settlement_audit").insert({
    organization_id: organization.id,
    settlement_id: s.id,
    action: "row_update",
    actor_user_id: session.userId,
    actor_name: actorNameOf(session),
    changes: { kind: "reorder_units", count: v.ordered_unit_ids.length },
    side_effects: [],
    snapshot: s.snapshot,
  });
  await dropRedoStack(admin, s.id);
  revalidateSettlement(s.id);

  return { ok: true as const };
}

const moveBookingSchema = z.object({
  settlement_id: z.string().uuid(),
  ref_id: z.string().uuid(),
  new_unit_id: z.string().uuid(),
});

/**
 * Mueve una reserva (las 3 líneas con el mismo ref_id) a otra unidad del
 * MISMO propietario. Valida que la unidad destino pertenezca a un owner
 * de esta org. No cambia totales ni mueve Caja.
 */
export async function moveSettlementBookingRow(
  input: z.input<typeof moveBookingSchema>,
) {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    throw new Error("No tenés permisos para editar liquidaciones");
  }
  const v = moveBookingSchema.parse(input);
  const admin = createAdminClient();
  const s = await loadEditableSettlementMinimal(
    admin,
    organization.id,
    v.settlement_id,
  );

  // Verificamos que la unidad destino exista en la org y esté asignada al
  // mismo propietario de la liquidación.
  const { data: settlementRow } = await admin
    .from("owner_settlements")
    .select("owner_id")
    .eq("id", s.id)
    .maybeSingle();
  if (!settlementRow) throw new Error("Liquidación no encontrada");

  const { data: ownerLink } = await admin
    .from("unit_owners")
    .select("unit:units!inner(id, code, name, organization_id)")
    .eq("owner_id", settlementRow.owner_id)
    .eq("unit_id", v.new_unit_id)
    .maybeSingle();
  type LinkedUnit = {
    id: string;
    code: string;
    name: string;
    organization_id: string;
  };
  const destUnit = (ownerLink?.unit as unknown as LinkedUnit | null) ?? null;
  if (!destUnit || destUnit.organization_id !== organization.id) {
    throw new Error("La unidad destino no pertenece a este propietario");
  }

  // Capturamos la unidad origen para el audit (de la línea de revenue).
  const { data: existing } = await admin
    .from("settlement_lines")
    .select("id, unit_id, line_type, unit:units(code, name)")
    .eq("settlement_id", s.id)
    .eq("ref_type", "booking")
    .eq("ref_id", v.ref_id);
  if (!existing || existing.length === 0) {
    throw new Error("Reserva no encontrada en la liquidación");
  }
  const revenue =
    existing.find((l) => l.line_type === "booking_revenue") ?? existing[0];
  type FromUnit = { code: string; name: string };
  const fromUnit =
    (revenue.unit as unknown as FromUnit | null) ?? null;
  const fromUnitId = revenue.unit_id;
  if (fromUnitId === v.new_unit_id) {
    return { ok: true as const, noop: true };
  }

  const { error } = await admin
    .from("settlement_lines")
    .update({
      unit_id: v.new_unit_id,
      updated_by: session.userId,
      updated_at: new Date().toISOString(),
    })
    .eq("settlement_id", s.id)
    .eq("ref_type", "booking")
    .eq("ref_id", v.ref_id);
  if (error) throw new Error(error.message);

  await sealOrderEdit(
    admin,
    s.id,
    organization.id,
    session.userId,
    actorNameOf(session),
    "row_update",
    {
      kind: "move_booking_unit",
      unit: {
        from: fromUnit?.code ?? "—",
        to: destUnit.code,
      },
    },
    s.snapshot,
  );

  return { ok: true as const };
}

const exchangeRateSchema = z.object({
  settlement_id: z.string().uuid(),
  currency: z.string().min(3).max(8),
  /** 0 = borrar la tasa (líneas en esa moneda dejan de sumar al total). */
  rate: z.coerce.number().min(0).max(1_000_000),
});

/**
 * Setea (o borra) la tasa de cambio de una moneda contra la moneda base de la
 * liquidación. Persiste en `owner_settlements.exchange_rates` (jsonb) y
 * dispara un recálculo de totales. Si la liquidación está pagada, postea el
 * asiento de ajuste por la diferencia de neto.
 */
export async function setSettlementExchangeRate(
  input: z.input<typeof exchangeRateSchema>,
) {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    throw new Error("No tenés permisos para editar liquidaciones");
  }
  const v = exchangeRateSchema.parse(input);
  const admin = createAdminClient();
  const before = await loadEditableSettlement(
    admin,
    organization.id,
    v.settlement_id,
  );

  if (v.currency === before.currency) {
    throw new Error("La moneda base no necesita tipo de cambio");
  }

  const { data: parent } = await admin
    .from("owner_settlements")
    .select("exchange_rates")
    .eq("id", v.settlement_id)
    .maybeSingle();
  const prevRates =
    (parent?.exchange_rates as Record<string, number> | null) ?? {};
  const previous = Number(prevRates[v.currency] ?? 0);

  const nextRates: Record<string, number> = { ...prevRates };
  if (v.rate <= 0) {
    delete nextRates[v.currency];
  } else {
    nextRates[v.currency] = round2(v.rate);
  }

  const { error } = await admin
    .from("owner_settlements")
    .update({ exchange_rates: nextRates })
    .eq("id", v.settlement_id);
  if (error) throw new Error(error.message);

  return reconcileAfterEdit({
    admin,
    before,
    userId: session.userId,
    actorName: actorNameOf(session),
    action: "line_update",
    changes: {
      kind: "exchange_rate",
      currency: v.currency,
      rate: { from: previous, to: v.rate },
    },
    reason: `actualizó TC ${v.currency} a ${v.rate}`,
    impactCaja: true,
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Período del ciclo de ajuste (IPC)
//
// El alquiler se actualiza cada N meses; cada mes del ciclo es un "período"
// (1/3, 2/3, 3/3). Es metadata del documento: NO mueve importes ni toca Caja,
// así que va por el camino liviano (loadEditableSettlementMinimal + audit),
// igual que los reordenamientos.
//
// Dos modos que se excluyen (la base no admite los dos a la vez):
//   • uno para todo el documento (046): period_index / period_cycle;
//   • uno por departamento (074): unit_periods — el propietario con varios
//     deptos tiene cada contrato en un punto distinto del ciclo.
// ════════════════════════════════════════════════════════════════════════════

const unitPeriodSchema = z.object({
  unit_id: z.string().uuid(),
  index: z.coerce.number().int().min(1).max(MAX_PERIOD_CYCLE),
  /** null = "Período N" sin denominador. */
  cycle: z.coerce.number().int().min(1).max(MAX_PERIOD_CYCLE).nullable(),
});

const periodCycleSchema = z
  .object({
    settlement_id: z.string().uuid(),
    /** null = quitar el período del documento. */
    index: z.coerce.number().int().min(1).max(MAX_PERIOD_CYCLE).nullable(),
    /** null = mostrar "Período N" sin denominador. */
    cycle: z.coerce.number().int().min(1).max(MAX_PERIOD_CYCLE).nullable(),
    note: z
      .string()
      .trim()
      .max(MAX_PERIOD_NOTE_LENGTH)
      .nullable()
      .transform((v) => (v ? v : null)),
    /**
     * Período por departamento (074). Con al menos una entrada el documento va
     * por depto e `index`/`cycle` se ignoran. Ausente o vacío = uno para todo
     * el documento. Una unidad del documento que no viene = "no aplica".
     */
    units: z.array(unitPeriodSchema).max(MAX_UNIT_PERIODS).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.index == null && v.cycle != null) {
      ctx.addIssue({
        code: "custom",
        path: ["cycle"],
        message: "Elegí qué período del ciclo estás liquidando",
      });
    }
    if (v.index != null && v.cycle != null && v.index > v.cycle) {
      ctx.addIssue({
        code: "custom",
        path: ["index"],
        message: `El período no puede ser mayor que el ciclo (máximo ${v.cycle})`,
      });
    }
    const seen = new Set<string>();
    (v.units ?? []).forEach((u, i) => {
      if (u.cycle != null && u.index > u.cycle) {
        ctx.addIssue({
          code: "custom",
          path: ["units", i, "index"],
          message: `El período no puede ser mayor que el ciclo (máximo ${u.cycle})`,
        });
      }
      const id = u.unit_id.toLowerCase();
      if (seen.has(id)) {
        ctx.addIssue({
          code: "custom",
          path: ["units", i, "unit_id"],
          message: "La misma unidad vino dos veces",
        });
      }
      seen.add(id);
    });
  });

export type SetSettlementPeriodResult =
  | { ok: true; label: string | null }
  | { ok: false; error: string };

/**
 * Setea (o borra) el período del ciclo de ajuste que cubre la liquidación —
 * uno para todo el documento o uno por departamento. Persiste en
 * `owner_settlements.period_{index,cycle,note}` / `unit_periods`, queda en el
 * historial y se deshace como cualquier edición. No recalcula totales ni
 * reconcilia Caja: es rotulado, no plata.
 *
 * Devuelve el error en vez de lanzarlo: en producción Next.js reemplaza el
 * mensaje de toda excepción de una Server Action y el toast quedaba en inglés.
 */
export async function setSettlementPeriodCycle(
  input: z.input<typeof periodCycleSchema>,
): Promise<SetSettlementPeriodResult> {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    return { ok: false, error: "No tenés permisos para editar liquidaciones" };
  }
  const parsed = periodCycleSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Datos del período inválidos",
    };
  }
  const v = parsed.data;
  const admin = createAdminClient();
  let s: Awaited<ReturnType<typeof loadEditableSettlementMinimal>>;
  try {
    s = await loadEditableSettlementMinimal(
      admin,
      organization.id,
      v.settlement_id,
    );
  } catch (e) {
    // "Liquidación no encontrada" / "está anulada": las tiene que leer alguien.
    return { ok: false, error: (e as Error).message };
  }

  // El estado previo sale del snapshot recién tomado: misma lectura, y es
  // exactamente lo que va a restaurar «Deshacer».
  const prev = s.snapshot.header;
  const units = v.units ?? [];
  const perUnit = units.length > 0;
  const nextUnitPeriods: UnitPeriods = Object.fromEntries(
    units.map((u) => [
      u.unit_id.toLowerCase(),
      { index: u.index, cycle: u.cycle },
    ]),
  );

  // Una sola lectura para dos cosas: que cada unidad sea de la organización
  // (el id queda guardado en el documento) y los códigos para el historial.
  const codes = await unitCodesForPeriods(
    admin,
    organization.id,
    nextUnitPeriods,
    prev.unit_periods,
  );
  if (Object.keys(nextUnitPeriods).some((id) => !codes.has(id))) {
    return {
      ok: false,
      error:
        "Una de las unidades ya no está disponible. Recargá la página y volvé a intentar.",
    };
  }

  // Sin ningún período no hay aclaración que sostener: se borra con él, como
  // pedía la 046 (y el CHECK no admite un ciclo sin índice).
  const nextIndex = perUnit ? null : v.index;
  const nextCycle = nextIndex == null ? null : v.cycle;
  const nextNote = perUnit || nextIndex != null ? v.note : null;
  const next = {
    period_index: nextIndex,
    period_cycle: nextCycle,
    unit_periods: perUnit ? nextUnitPeriods : {},
  };
  const to = describeSettlementPeriod(next, codes);

  // Guardar sin cambios no escribe nada: si no, el historial se llena de
  // "Período actualizado: X → X" y «Deshacer» tendría que saltearlos.
  const prevUnits = parseUnitPeriods(prev.unit_periods);
  const sameUnits =
    Object.keys(prevUnits).length === Object.keys(next.unit_periods).length &&
    Object.entries(next.unit_periods).every(
      ([id, p]) =>
        prevUnits[id]?.index === p.index && prevUnits[id]?.cycle === p.cycle,
    );
  if (
    sameUnits &&
    (prev.period_index ?? null) === nextIndex &&
    (prev.period_cycle ?? null) === nextCycle &&
    (prev.period_note ?? null) === nextNote
  ) {
    return { ok: true, label: to };
  }

  const now = new Date().toISOString();
  const { error } = await admin
    .from("owner_settlements")
    .update({
      ...next,
      period_note: nextNote,
      last_edited_by: session.userId,
      last_edited_at: now,
      updated_at: now,
    })
    .eq("id", s.id)
    .eq("organization_id", organization.id);
  if (error) {
    return { ok: false, error: `No se pudo guardar el período: ${error.message}` };
  }

  const from = describeSettlementPeriod(prev, codes);

  await admin.from("settlement_audit").insert({
    organization_id: organization.id,
    settlement_id: s.id,
    action: "row_update",
    actor_user_id: session.userId,
    actor_name: actorNameOf(session),
    changes: {
      kind: "period_cycle",
      period: { from: from ?? "sin período", to: to ?? "sin período" },
      note: { from: prev.period_note ?? null, to: nextNote },
    },
    side_effects: [],
    snapshot: s.snapshot,
  });
  await dropRedoStack(admin, s.id);
  revalidateSettlement(s.id);

  return { ok: true, label: to };
}

/**
 * Sugiere el período que sigue mirando la última liquidación del mismo
 * propietario con período cargado (anterior en el calendario). Al llegar al
 * final del ciclo vuelve a 1 — ahí es donde se aplica el ajuste por IPC. Si
 * aquella iba por departamento, sugiere el que sigue para cada uno.
 *
 * Devuelve `null` si el propietario todavía no tiene ninguna con período.
 */
export async function suggestSettlementPeriodCycle(
  settlementId: string,
): Promise<PeriodSuggestion | null> {
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) return null;
  const id = z.string().uuid().parse(settlementId);
  const admin = createAdminClient();

  const { data: current } = await admin
    .from("owner_settlements")
    .select("owner_id, period_year, period_month")
    .eq("id", id)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!current) return null;

  // "Anterior en el calendario" tiene que filtrarse EN la query: si se filtrara
  // en JS después de un limit, un propietario con muchas liquidaciones más
  // nuevas se quedaría sin sugerencia. `or(...)` arma (year < Y) OR (year = Y
  // AND month < M) — el orden desc nos deja primero la inmediata anterior.
  // "Con período" en cambio son dos columnas (046 y 074) y va en JS sobre el
  // último año: un período que no se usó en doce meses no es una pista útil.
  const { period_year: y, period_month: m } = current;

  const { data: prevRows } = await admin
    .from("owner_settlements")
    .select("period_year, period_month, period_index, period_cycle, unit_periods")
    .eq("organization_id", organization.id)
    .eq("owner_id", current.owner_id)
    .neq("id", id)
    .neq("status", "anulada")
    .or(`period_year.lt.${y},and(period_year.eq.${y},period_month.lt.${m})`)
    .order("period_year", { ascending: false })
    .order("period_month", { ascending: false })
    .limit(12);

  const prev = (prevRows ?? []).find(
    (r) => r.period_index != null || hasUnitPeriods(r.unit_periods),
  );
  if (!prev) return null;

  // Meses transcurridos entre aquella liquidación y ésta: si hubo un mes sin
  // liquidar, el ciclo igual avanzó y la sugerencia tiene que reflejarlo.
  const steps =
    (y * 12 + m) - (prev.period_year * 12 + prev.period_month);

  if (prev.period_index != null) {
    return {
      fromLabel: formatPeriodFull(
        prev.period_year,
        prev.period_month,
        prev.period_index,
        prev.period_cycle,
      ),
      uniform: {
        index: nextPeriodInCycle(prev.period_index, prev.period_cycle, steps),
        cycle: prev.period_cycle,
      },
      units: {},
    };
  }

  const units: UnitPeriods = {};
  for (const [unitId, p] of Object.entries(parseUnitPeriods(prev.unit_periods))) {
    units[unitId] = {
      index: nextPeriodInCycle(p.index, p.cycle, steps),
      cycle: p.cycle,
    };
  }
  return {
    fromLabel: `${formatPeriod(prev.period_year, prev.period_month)} · por departamento`,
    uniform: null,
    units,
  };
}

// ════════════════════════════════════════════════════════════════════════════
// Deshacer / Rehacer
// ════════════════════════════════════════════════════════════════════════════

/** Entrada de la pila, sin el snapshot (que puede pesar y no va al cliente). */
type UndoCandidate = {
  id: string;
  action: string;
  changes: Record<string, unknown> | null;
  occurred_at: string;
  actor_name: string | null;
};

const UNDO_SELECT = "id, action, changes, occurred_at, actor_name";

/** Tope de la pila de deshacer: la aplicada más reciente CON snapshot. */
async function findUndoTarget(
  admin: Admin,
  organizationId: string,
  settlementId: string,
) {
  const { data } = await admin
    .from("settlement_audit")
    .select(`${UNDO_SELECT}, snapshot`)
    .eq("organization_id", organizationId)
    .eq("settlement_id", settlementId)
    .not("snapshot", "is", null)
    .is("undone_at", null)
    .order("occurred_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data as (UndoCandidate & { snapshot: SettlementSnapshot }) | null;
}

/**
 * Próxima a rehacer: la deshecha MÁS ANTIGUA que conserve su redo_snapshot.
 * Por la invariante de sufijo contiguo (ver migración 047), deshacer dos veces
 * y rehacer una tiene que re-aplicar la penúltima, no la última.
 */
async function findRedoTarget(
  admin: Admin,
  organizationId: string,
  settlementId: string,
) {
  const { data } = await admin
    .from("settlement_audit")
    .select(`${UNDO_SELECT}, redo_snapshot`)
    .eq("organization_id", organizationId)
    .eq("settlement_id", settlementId)
    .not("redo_snapshot", "is", null)
    .not("undone_at", "is", null)
    .order("occurred_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  return data as (UndoCandidate & { redo_snapshot: SettlementSnapshot }) | null;
}

/**
 * Estado de los botones. Devuelve además la etiqueta de QUÉ se va a deshacer o
 * rehacer, para que el usuario no tenga que adivinar antes de tocar.
 */
export async function getSettlementUndoState(settlementId: string): Promise<{
  canUndo: boolean;
  undoLabel: string | null;
  canRedo: boolean;
  redoLabel: string | null;
}> {
  const { organization, role } = await getCurrentOrg();
  const empty = {
    canUndo: false,
    undoLabel: null,
    canRedo: false,
    redoLabel: null,
  };
  if (!can(role, "settlements", "update")) return empty;
  const parsed = z.string().uuid().safeParse(settlementId);
  if (!parsed.success) return empty;
  const admin = createAdminClient();

  const [undo, redo] = await Promise.all([
    findUndoTarget(admin, organization.id, parsed.data),
    findRedoTarget(admin, organization.id, parsed.data),
  ]);

  return {
    canUndo: !!undo,
    undoLabel: undo ? describeAuditChange(undo.action, undo.changes) : null,
    canRedo: !!redo,
    redoLabel: redo ? describeAuditChange(redo.action, redo.changes) : null,
  };
}

const undoInputSchema = z.object({
  settlement_id: z.string().uuid(),
  /**
   * Sólo pesa si la liquidación ya está pagada: true postea el asiento de
   * ajuste en Caja por la diferencia de neto; false deja el egreso intacto.
   */
  impact_caja: z.boolean().default(true),
});

/**
 * Restaura el documento al estado previo al último cambio deshacible.
 *
 * No borra la entrada del historial: la marca como deshecha y guarda el estado
 * actual en `redo_snapshot`. Los totales se recalculan de las líneas
 * restauradas y, si la liquidación está pagada, `reconcileAfterEdit` postea el
 * asiento de ajuste correspondiente (nunca reescribe el egreso original).
 */
export async function undoSettlementEdit(
  input: z.input<typeof undoInputSchema>,
) {
  return applyUndoRedo(input, "undo");
}

/** Vuelve a aplicar el último cambio deshecho. Simétrico de `undoSettlementEdit`. */
export async function redoSettlementEdit(
  input: z.input<typeof undoInputSchema>,
) {
  return applyUndoRedo(input, "redo");
}

async function applyUndoRedo(
  input: z.input<typeof undoInputSchema>,
  mode: "undo" | "redo",
) {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    throw new Error("No tenés permisos para editar liquidaciones");
  }
  const v = undoInputSchema.parse(input);
  const admin = createAdminClient();

  // Valida org + estado editable y fotografía el estado actual, que es
  // exactamente lo que hay que guardar para poder volver.
  const before = await loadEditableSettlement(
    admin,
    organization.id,
    v.settlement_id,
  );

  const target =
    mode === "undo"
      ? await findUndoTarget(admin, organization.id, v.settlement_id)
      : await findRedoTarget(admin, organization.id, v.settlement_id);

  if (!target) {
    throw new Error(
      mode === "undo"
        ? "No hay cambios para deshacer en esta liquidación"
        : "No hay cambios para rehacer",
    );
  }

  const restoreTo =
    mode === "undo"
      ? (target as { snapshot: SettlementSnapshot }).snapshot
      : (target as { redo_snapshot: SettlementSnapshot }).redo_snapshot;

  // La política de Caja se HEREDA del cambio original. Si aquella edición fue
  // "solo visual" (movió el neto del documento sin tocar Caja), revertirla no
  // puede postear un asiento: estaría inventando un movimiento por plata que
  // nunca se movió. Y sin este candado, el ciclo deshacer(visual) →
  // rehacer(impacta) acumularía ajustes que nunca se cancelan entre sí.
  const originalWasVisualOnly =
    (target.changes as { caja?: unknown } | null)?.caja === "solo_visual";
  const impactCaja = originalWasVisualOnly ? false : v.impact_caja;

  // ── 1) RECLAMAR el cursor (compare-and-swap) ──────────────────────────────
  // El orden importa y es al revés de lo intuitivo: primero se gana la carrera,
  // recién después se toca el documento.
  //
  // Si se restaurara primero, dos "deshacer" simultáneos mutarían AMBOS el
  // documento y el perdedor tendría que compensar restaurando su `before` —
  // pisando la restauración del ganador, que ya siguió de largo y posteó su
  // asiento en Caja. Quedaría el estado imposible: historial diciendo
  // "deshecho", líneas diciendo "aplicado" y un ajuste sin contrapartida.
  //
  // Reclamando primero, el perdedor aborta sin haber mutado nada y no hay qué
  // compensar. La fila de auditoría hace de candado.
  const now = new Date().toISOString();
  let cursorQuery = admin
    .from("settlement_audit")
    .update(
      mode === "undo"
        ? {
            undone_at: now,
            undone_by: session.userId,
            // El estado que estamos por dejar atrás es lo que rehará el botón
            // contrario.
            redo_snapshot: before.snapshot,
          }
        : { undone_at: null, undone_by: null, redo_snapshot: null },
    )
    .eq("id", target.id)
    .eq("organization_id", organization.id);
  // La condición repite el filtro con el que se eligió el target: si otra
  // pestaña ya lo tomó, este UPDATE afecta 0 filas.
  cursorQuery =
    mode === "undo"
      ? cursorQuery.is("undone_at", null)
      : cursorQuery.not("undone_at", "is", null);

  const { data: moved, error: cursorError } = await cursorQuery.select("id");

  if (cursorError || !moved || moved.length === 0) {
    // Todavía no se tocó el documento: se aborta sin compensar nada.
    throw new Error(
      cursorError
        ? `No se pudo actualizar el historial: ${cursorError.message}`
        : "Otro usuario acaba de deshacer o rehacer este cambio. Recargá y volvé a intentar.",
    );
  }

  /** Devuelve el cursor a donde estaba. Sólo se usa si algo falla después. */
  const releaseCursor = () =>
    admin
      .from("settlement_audit")
      .update(
        mode === "undo"
          ? { undone_at: null, undone_by: null, redo_snapshot: null }
          : {
              undone_at: now,
              undone_by: session.userId,
              redo_snapshot: restoreTo,
            },
      )
      .eq("id", target.id)
      .eq("organization_id", organization.id);

  // ── 2) Restaurar el documento ─────────────────────────────────────────────
  const { error: rpcError } = await admin.rpc("settlement_restore_snapshot", {
    p_settlement_id: v.settlement_id,
    p_organization_id: organization.id,
    p_snapshot: restoreTo as unknown as Record<string, unknown>,
  });
  if (rpcError) {
    await releaseCursor();
    throw new Error(`No se pudo restaurar el documento: ${rpcError.message}`);
  }

  const label = describeAuditChange(target.action, target.changes);

  try {
    const r = await reconcileAfterEdit({
      admin,
      before,
      userId: session.userId,
      actorName: actorNameOf(session),
      action: mode,
      changes: {
        kind: mode,
        cambio: label,
        del: formatDate(target.occurred_at, "dd/MM HH:mm"),
      },
      reason: mode === "undo" ? `deshizo ${label}` : `rehizo ${label}`,
      impactCaja,
      // Deshacer/rehacer no se apilan sobre sí mismos ni descartan la otra rama.
      undoable: false,
    });
    return { ...r, ok: true as const, mode, label, visualOnly: r.visualOnly };
  } catch (e) {
    // Reconciliar falla, en la práctica, cuando no se puede postear el asiento
    // en Caja. Dejar el documento restaurado y el cursor movido sería lo peor
    // de ambos mundos: el usuario ve un error pero el cambio quedó aplicado a
    // medias. Revertimos las tres cosas y propagamos.
    await admin.rpc("settlement_restore_snapshot", {
      p_settlement_id: v.settlement_id,
      p_organization_id: organization.id,
      p_snapshot: before.snapshot as unknown as Record<string, unknown>,
    });
    // OJO: `reconcileAfterEdit` recalcula los totales ANTES de postear en Caja,
    // así que si falló en el asiento, `net_payable` ya quedó con el valor del
    // estado deshecho. Volver las líneas sin recalcular dejaría el neto
    // mintiendo respecto de las líneas.
    await recomputeSettlementTotals(admin, v.settlement_id);
    await releaseCursor();
    revalidateSettlement(v.settlement_id);
    throw e;
  }
}

/** Historial de cambios de la liquidación (más recientes primero). */
export async function listSettlementAudit(
  settlementId: string,
): Promise<SettlementAuditEntry[]> {
  await requireSession();
  const { organization, role } = await getCurrentOrg();
  const ownerScope = await getOwnerScope();
  if (!can(role, "settlements", "view")) {
    throw new Error("No tenés permisos para ver liquidaciones");
  }
  const id = z.string().uuid().parse(settlementId);
  const admin = createAdminClient();
  const { data: s } = await admin
    .from("owner_settlements")
    .select("id")
    .eq("id", id)
    .eq("organization_id", organization.id)
    .filter(...ownerFilter(ownerScope))
    .maybeSingle();
  if (!s) return [];
  let q = admin
    .from("settlement_audit")
    .select(
      "id, settlement_id, action, actor_user_id, actor_name, changes, side_effects, occurred_at, undone_at",
    )
    .eq("organization_id", organization.id)
    .eq("settlement_id", id);
  // Las notas (087) son del equipo: un propietario no las ve ni por el historial.
  if (ownerScope) q = q.neq("action", "note");
  const { data, error } = await q
    .order("occurred_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  return (data ?? []) as SettlementAuditEntry[];
}

// ════════════════════════════════════════════════════════════════════════════
// Lecturas
// ════════════════════════════════════════════════════════════════════════════

export async function listSettlements(filters?: {
  ownerId?: string;
  year?: number;
  month?: number;
  /**
   * Por defecto ocultamos las liquidaciones anuladas — desde la migración 027
   * las "hermanas" mono-moneda viejas se anulan al regenerar el documento
   * unificado y aparecerían como duplicadas en el listado principal.
   */
  includeAnuladas?: boolean;
}) {
  const { organization, role } = await getCurrentOrg();
  const ownerScope = await getOwnerScope();
  if (!can(role, "settlements", "view")) {
    throw new Error("No tenés permisos para ver liquidaciones");
  }
  const admin = createAdminClient();
  let q = admin
    .from("owner_settlements")
    .select(`*, owner:owners(id, full_name, email, preferred_currency)`)
    .eq("organization_id", organization.id)
    .filter(...ownerFilter(ownerScope));
  if (filters?.ownerId) q = q.eq("owner_id", filters.ownerId);
  if (filters?.year) q = q.eq("period_year", filters.year);
  if (filters?.month) q = q.eq("period_month", filters.month);
  if (!filters?.includeAnuladas) q = q.neq("status", "anulada");
  const { data, error } = await q
    .order("period_year", { ascending: false })
    .order("period_month", { ascending: false });
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function getSettlement(id: string) {
  const { organization, role } = await getCurrentOrg();
  const ownerScope = await getOwnerScope();
  if (!can(role, "settlements", "view")) {
    throw new Error("No tenés permisos para ver liquidaciones");
  }
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("owner_settlements")
    .select(
      `*, owner:owners(*), lines:settlement_lines(*, unit:units(id, code, name))`,
    )
    .eq("id", id)
    .eq("organization_id", organization.id)
    .filter(...ownerFilter(ownerScope))
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

/**
 * Unidades del propietario de una liquidación. Alimenta los selectores de
 * unidad del detalle ("Agregar reserva", "Agregar cargo").
 */
export async function listOwnerUnits(
  ownerId: string,
): Promise<Array<{ id: string; code: string; name: string }>> {
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "view")) return [];
  const oid = z.string().uuid().parse(ownerId);
  // Un propietario sólo puede pedir las suyas.
  const ownerScope = await getOwnerScope();
  if (ownerScope && ownerScope.ownerId !== oid) return [];
  const admin = createAdminClient();
  const { data } = await admin
    .from("unit_owners")
    .select("unit:units(id, code, name, organization_id)")
    .eq("owner_id", oid);
  type U = { id: string; code: string; name: string; organization_id: string };
  return (data ?? [])
    .map((r) => r.unit as unknown as U | null)
    .filter((u): u is U => !!u && u.organization_id === organization.id)
    .map((u) => ({ id: u.id, code: u.code, name: u.name }))
    .sort((a, b) => a.code.localeCompare(b.code));
}

/**
 * Otras liquidaciones del MISMO propietario y período en OTRAS monedas.
 * Las liquidaciones son por moneda (no se pueden sumar USD + ARS), así que
 * desde el detalle se linkean las hermanas para que no "desaparezcan".
 */
export async function listSettlementSiblings(
  settlementId: string,
): Promise<
  Array<{ id: string; currency: string; status: string; net_payable: number }>
> {
  const { organization, role } = await getCurrentOrg();
  const ownerScope = await getOwnerScope();
  if (!can(role, "settlements", "view")) return [];
  const id = z.string().uuid().parse(settlementId);
  const admin = createAdminClient();

  const { data: base } = await admin
    .from("owner_settlements")
    .select("owner_id, period_year, period_month")
    .eq("id", id)
    .eq("organization_id", organization.id)
    .filter(...ownerFilter(ownerScope))
    .maybeSingle();
  if (!base) return [];

  // Excluimos las anuladas — desde la migración 027 las hermanas mono-moneda
  // se anulan al regenerar el documento unificado, y mostrarlas confunde
  // (parecería que hay "dos liquidaciones del mismo período" cuando en
  // realidad la principal absorbió las líneas de la otra).
  const { data } = await admin
    .from("owner_settlements")
    .select("id, currency, status, net_payable")
    .eq("organization_id", organization.id)
    .filter(...ownerFilter(ownerScope))
    .eq("owner_id", base.owner_id)
    .eq("period_year", base.period_year)
    .eq("period_month", base.period_month)
    .neq("id", id)
    .neq("status", "anulada")
    .order("currency");

  return (data ?? []).map((s) => ({
    id: s.id as string,
    currency: s.currency as string,
    status: s.status as string,
    net_payable: Number(s.net_payable),
  }));
}

/**
 * Liquidaciones del mismo período/owner que fueron ANULADAS al absorberlas en
 * este documento (notes='Mergeada al regenerar en ...'). Sirve para mostrar
 * un banner "Esta liquidación absorbió X documento(s) archivado(s)" con link
 * al detalle read-only — así el usuario confirma visualmente que el merge
 * pasó OK y no perdió nada.
 */
export async function listSettlementMergedSiblings(
  settlementId: string,
): Promise<
  Array<{
    id: string;
    currency: string;
    net_payable: number;
    generated_at: string | null;
    notes: string | null;
  }>
> {
  const { organization, role } = await getCurrentOrg();
  const ownerScope = await getOwnerScope();
  if (!can(role, "settlements", "view")) return [];
  const id = z.string().uuid().parse(settlementId);
  const admin = createAdminClient();

  const { data: base } = await admin
    .from("owner_settlements")
    .select("owner_id, period_year, period_month")
    .eq("id", id)
    .eq("organization_id", organization.id)
    .filter(...ownerFilter(ownerScope))
    .maybeSingle();
  if (!base) return [];

  const { data } = await admin
    .from("owner_settlements")
    .select("id, currency, net_payable, generated_at, notes")
    .eq("organization_id", organization.id)
    .filter(...ownerFilter(ownerScope))
    .eq("owner_id", base.owner_id)
    .eq("period_year", base.period_year)
    .eq("period_month", base.period_month)
    .neq("id", id)
    .eq("status", "anulada")
    .order("currency");

  return (data ?? []).map((s) => ({
    id: s.id as string,
    currency: s.currency as string,
    net_payable: Number(s.net_payable),
    generated_at: s.generated_at as string | null,
    notes: s.notes as string | null,
  }));
}

/**
 * Pre-flight para el botón "Regenerar" en el detalle: detecta si la
 * regeneración va a ANULAR hermanas mono-moneda en otros currencies. La UI
 * muestra un AlertDialog con la lista antes de proceder, así el usuario no
 * cree que se perdieron al ver el listado.
 */
export async function previewRegenerateMergeImpact(
  settlementId: string,
): Promise<
  Array<{
    id: string;
    currency: string;
    status: string;
    net_payable: number;
  }>
> {
  const { organization, role } = await getCurrentOrg();
  const ownerScope = await getOwnerScope();
  if (!can(role, "settlements", "create")) return [];
  const id = z.string().uuid().parse(settlementId);
  const admin = createAdminClient();

  const { data: base } = await admin
    .from("owner_settlements")
    .select("owner_id, period_year, period_month")
    .eq("id", id)
    .eq("organization_id", organization.id)
    .filter(...ownerFilter(ownerScope))
    .maybeSingle();
  if (!base) return [];

  // Hermanas activas (no anuladas) — son las que se mergerían al regenerar.
  const { data } = await admin
    .from("owner_settlements")
    .select("id, currency, status, net_payable")
    .eq("organization_id", organization.id)
    .filter(...ownerFilter(ownerScope))
    .eq("owner_id", base.owner_id)
    .eq("period_year", base.period_year)
    .eq("period_month", base.period_month)
    .neq("id", id)
    .neq("status", "anulada")
    .order("currency");

  return (data ?? []).map((s) => ({
    id: s.id as string,
    currency: s.currency as string,
    status: s.status as string,
    net_payable: Number(s.net_payable),
  }));
}

/**
 * Lectura PÚBLICA por token aleatorio — para /liquidacion/[token].
 * No usa sesión/cookie de org: el token (uuid, 122 bits) ES el secreto.
 * Expone solo campos de presentación del propietario y branding de la org.
 */
export async function getSettlementByToken(token: string) {
  const parsed = z.string().uuid().safeParse(token);
  if (!parsed.success) return null;
  const admin = createAdminClient();

  const { data, error } = await admin
    .from("owner_settlements")
    .select(
      `id, organization_id, owner_id, period_year, period_month, status, currency,
       period_index, period_cycle, period_note, unit_periods, unit_order, exchange_rates,
       gross_revenue, commission_amount, deductions_amount, net_payable,
       generated_at, sent_at, paid_at, public_token,
       owner:owners(id, full_name, bank_name, cbu, alias_cbu, preferred_currency),
       lines:settlement_lines(*, unit:units(id, code, name))`,
    )
    .eq("public_token", parsed.data)
    .maybeSingle();
  if (error || !data) return null;

  const { data: org } = await admin
    .from("organizations")
    .select("name, legal_name, tax_id, logo_url, primary_color")
    .eq("id", data.organization_id)
    .maybeSingle();

  return { settlement: data, org: org ?? null };
}

/**
 * Para el panel de período (lote): todos los propietarios activos de la org
 * con su cantidad de unidades y TODAS sus liquidaciones de ese período (una
 * por moneda: ARS, USD, etc.).
 */
export async function listOwnersForPeriod(year: number, month: number) {
  await requireSession();
  const { organization, role } = await getCurrentOrg();
  const ownerScope = await getOwnerScope();
  if (!can(role, "settlements", "view")) {
    throw new Error("No tenés permisos para ver liquidaciones");
  }
  const admin = createAdminClient();

  const [{ data: owners }, { data: settles }, { data: orgUnits }] =
    await Promise.all([
      admin
        .from("owners")
        .select("id, full_name, email, cbu, alias_cbu, preferred_currency")
        .eq("organization_id", organization.id)
        .filter(...ownerFilter(ownerScope, "id"))
        .eq("active", true)
        .order("full_name"),
      admin
        .from("owner_settlements")
        .select(
          "id, owner_id, status, net_payable, currency, generated_at, period_index, period_cycle, unit_periods",
        )
        .eq("organization_id", organization.id)
        .filter(...ownerFilter(ownerScope))
        .eq("period_year", year)
        .eq("period_month", month)
        .order("currency"),
      // Conteo de unidades por propietario en UNA sola query: partimos de units
      // (filtro por organización, que es columna real → type-safe) y embebemos
      // sus unit_owners. Antes eran dos idas a la DB encadenadas (ids de units →
      // unit_owners.in(unitIds)), una ronda extra de latencia contra la base.
      admin
        .from("units")
        .select("unit_owners(owner_id)")
        .eq("organization_id", organization.id)
        .filter(...scopeFilter(ownerScope, "id")),
    ]);

  const unitCount = new Map<string, number>();
  for (const u of orgUnits ?? []) {
    const links =
      (u as { unit_owners: { owner_id: string }[] | null }).unit_owners ?? [];
    for (const r of links) {
      unitCount.set(r.owner_id, (unitCount.get(r.owner_id) ?? 0) + 1);
    }
  }

  type PeriodSettlement = {
    id: string;
    owner_id: string;
    status: string;
    net_payable: number;
    currency: string;
    generated_at: string | null;
    period_index: number | null;
    period_cycle: number | null;
    unit_periods: unknown;
  };
  const byOwner = new Map<string, PeriodSettlement[]>();
  for (const s of (settles ?? []) as PeriodSettlement[]) {
    const arr = byOwner.get(s.owner_id) ?? [];
    arr.push(s);
    byOwner.set(s.owner_id, arr);
  }

  return (owners ?? []).map((o) => ({
    owner: o,
    units: unitCount.get(o.id) ?? 0,
    settlements: byOwner.get(o.id) ?? [],
  }));
}

// ════════════════════════════════════════════════════════════════════════════
// Transiciones de estado (revisada / enviada / anulada / disputada).
// El pago (→ pagada) va por registerSettlementPayment (impacta Caja) y se
// deshace sólo con undoSettlementPayment (pagada → revisada, borra en Caja).
// ════════════════════════════════════════════════════════════════════════════
/**
 * Cambia el estado a mano, en cualquier dirección entre los de
 * MANUAL_SETTLEMENT_STATUSES (enviada → revisada, revisada → borrador…).
 * "pagada" entra y sale sólo con el pago en Caja; "anulada" es terminal.
 * Devuelve el error en vez de lanzarlo: en producción Next.js reemplaza el
 * mensaje de cualquier throw y la persona no sabría por qué no cambió.
 */
export async function changeSettlementStatus(
  id: string,
  status: ManualSettlementStatus,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    return { ok: false, error: "No tenés permisos para cambiar liquidaciones" };
  }
  const parsed = z
    .object({ id: z.string().uuid(), status: z.enum(MANUAL_SETTLEMENT_STATUSES) })
    .safeParse({ id, status });
  if (!parsed.success) return { ok: false, error: "Estado inválido" };
  const admin = createAdminClient();

  const { data: prev } = await admin
    .from("owner_settlements")
    .select("status, paid_movement_id")
    .eq("id", id)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!prev) return { ok: false, error: "Liquidación no encontrada" };
  if (prev.status === "pagada" || prev.paid_movement_id) {
    return {
      ok: false,
      error:
        "Esta liquidación ya tiene el pago registrado en Caja: su estado no se cambia a mano. Si el pago no se hizo, usá «Anular el pago» desde su estado.",
    };
  }
  if (prev.status === "anulada") {
    return { ok: false, error: "La liquidación está anulada: no se puede reabrir." };
  }
  if (prev.status === status) return { ok: true };

  const now = new Date().toISOString();
  const update: Record<string, unknown> = {
    status,
    last_edited_by: session.userId,
    last_edited_at: now,
    updated_at: now,
  };
  if (status === "revisada") {
    update.reviewed_at = now;
    update.reviewed_by = session.userId;
  }
  // Volver a borrador la reabre: ya no está revisada (igual que el parte diario).
  if (status === "borrador") {
    update.reviewed_at = null;
    update.reviewed_by = null;
  }
  if (status === "enviada") update.sent_at = now;
  // Condicionado al estado leído: si en el medio alguien registró el pago, no
  // lo pisamos con un estado anterior (la fila ya no matchea y no se toca).
  const { data: changed, error } = await admin
    .from("owner_settlements")
    .update(update)
    .eq("id", id)
    .eq("organization_id", organization.id)
    .eq("status", prev.status)
    .is("paid_movement_id", null)
    .select("id");
  if (error) return { ok: false, error: error.message };
  if (!changed || changed.length === 0) {
    return {
      ok: false,
      error: "La liquidación cambió mientras tanto. Recargá la página y probá de nuevo.",
    };
  }

  await admin.from("settlement_audit").insert({
    organization_id: organization.id,
    settlement_id: id,
    action: "status_change",
    actor_user_id: session.userId,
    actor_name: actorNameOf(session),
    changes: { status: { from: prev.status, to: status } },
    side_effects: [],
  });
  revalidateSettlement(id);
  return { ok: true };
}

/**
 * Elimina definitivamente una liquidación. El borrado en cascada se lleva sus
 * settlement_lines y settlement_audit. Bloqueada si está pagada: dejaría
 * huérfano el egreso (y los ajustes) en Caja. Libera los tickets de
 * mantenimiento cobrados para que puedan volver a liquidarse.
 * Devuelve el error en vez de lanzarlo: en producción Next.js pisa el mensaje
 * de cualquier throw y la persona no sabría qué hacer.
 */
export async function deleteSettlement(
  settlementId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "delete")) {
    return { ok: false, error: "No tenés permisos para eliminar liquidaciones" };
  }
  const parsed = z.string().uuid().safeParse(settlementId);
  if (!parsed.success) return { ok: false, error: "Liquidación inválida" };
  const id = parsed.data;
  const admin = createAdminClient();

  const { data: s } = await admin
    .from("owner_settlements")
    .select("id, status, paid_movement_id")
    .eq("id", id)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!s) return { ok: false, error: "Liquidación no encontrada" };
  if (s.status === "pagada" || s.paid_movement_id) {
    // Antes decía "Anulá primero el pago en Caja", y Caja respondía "Anulá la
    // liquidación primero": no había salida. El pago se anula desde acá.
    return {
      ok: false,
      error:
        "Está pagada. Si el pago no se hizo, abrila y usá «Anular el pago» en su estado: vuelve a Revisada, se borra el egreso de Caja y después se puede eliminar.",
    };
  }

  // Liberar los tickets de mantenimiento cobrados a esta liquidación: sin esto
  // quedarían marcados como "ya cobrados" y no volverían a ninguna liquidación.
  await admin
    .from("maintenance_tickets")
    .update({ charged_to_owner_at: null, charged_to_settlement_id: null })
    .eq("charged_to_settlement_id", id);

  const { error } = await admin
    .from("owner_settlements")
    .delete()
    .eq("id", id)
    .eq("organization_id", organization.id);
  if (error) return { ok: false, error: error.message };

  revalidateSettlement();
  return { ok: true };
}

// ════════════════════════════════════════════════════════════════════════════
// Revertir un mes generado por error. Las reglas: lib/settlements/period-revert.ts
// ════════════════════════════════════════════════════════════════════════════
const REVERT_READ_PAGE = 1000;
const REVERT_IDS_PER_REQUEST = 100;

function chunked<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/**
 * Qué liquidaciones tienen filas en otra tabla. Pagina: un mes muy editado puede
 * pasar las 1000 filas de PostgREST, y una historia cortada haría pasar por
 * intacta a una liquidación que alguien trabajó. Si no pudo leer, tira: mejor no
 * borrar nada.
 */
async function settlementIdsWithRows(
  ids: string[],
  read: (
    chunk: string[],
    from: number,
    to: number,
  ) => PromiseLike<{
    data: { settlement_id: string }[] | null;
    error: { message: string } | null;
  }>,
): Promise<Set<string>> {
  const found = new Set<string>();
  for (const chunk of chunked(ids, REVERT_IDS_PER_REQUEST)) {
    for (let from = 0; ; from += REVERT_READ_PAGE) {
      const { data, error } = await read(chunk, from, from + REVERT_READ_PAGE - 1);
      if (error) throw new Error(error.message);
      for (const row of data ?? []) found.add(row.settlement_id);
      if (!data || data.length < REVERT_READ_PAGE) break;
    }
  }
  return found;
}

async function loadPeriodRevertCandidates(
  admin: Admin,
  organizationId: string,
  year: number,
  month: number,
): Promise<PeriodRevertCandidate[]> {
  const { data, error } = await admin
    .from("owner_settlements")
    .select(
      "id, status, origin, paid_movement_id, last_edited_by, net_payable, currency, owner:owners(full_name)",
    )
    .eq("organization_id", organizationId)
    .eq("period_year", year)
    .eq("period_month", month)
    .neq("status", "anulada");
  if (error) throw new Error(error.message);

  const rows = (data ?? []) as unknown as Array<{
    id: string;
    status: string;
    origin: string | null;
    paid_movement_id: string | null;
    last_edited_by: string | null;
    net_payable: number;
    currency: string;
    owner: { full_name: string } | null;
  }>;
  const ids = rows.map((r) => r.id);
  const [withManualLines, withEdits, withNote] = await Promise.all([
    settlementIdsWithRows(ids, (chunk, from, to) =>
      admin
        .from("settlement_lines")
        .select("settlement_id")
        .in("settlement_id", chunk)
        .eq("is_manual", true)
        .order("id")
        .range(from, to),
    ),
    // Regenerar no es trabajo de una persona: es lo mismo que vuelve a hacer el botón.
    // La nota se mira aparte, por si sigue estando: anotar y borrar no es editar.
    settlementIdsWithRows(ids, (chunk, from, to) =>
      admin
        .from("settlement_audit")
        .select("settlement_id")
        .in("settlement_id", chunk)
        .not("action", "in", "(regenerate,note)")
        .order("id")
        .range(from, to),
    ),
    settlementIdsWithRows(ids, (chunk, from, to) =>
      admin
        .from("settlement_notes")
        .select("settlement_id")
        .in("settlement_id", chunk)
        .order("settlement_id")
        .range(from, to),
    ),
  ]);

  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    origin: r.origin,
    paid_movement_id: r.paid_movement_id,
    last_edited_by: r.last_edited_by,
    has_manual_lines: withManualLines.has(r.id),
    has_edits: withEdits.has(r.id),
    has_note: withNote.has(r.id),
    net_payable: Number(r.net_payable),
    currency: r.currency,
    owner_name: r.owner?.full_name?.trim() || "Sin propietario",
  }));
}

const periodSchema = z.object({
  year: z.number().int().min(2000).max(2100),
  month: z.number().int().min(1).max(12),
});

/** Lo que haría «Revertir», para mostrarlo antes de confirmar. No escribe nada. */
export async function previewPeriodRevert(
  year: number,
  month: number,
): Promise<{ ok: true; preview: PeriodRevertPreview } | { ok: false; error: string }> {
  await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "delete")) {
    return { ok: false, error: "No tenés permisos para eliminar liquidaciones" };
  }
  const parsed = periodSchema.safeParse({ year, month });
  if (!parsed.success) return { ok: false, error: "Período inválido" };

  try {
    const candidates = await loadPeriodRevertCandidates(
      createAdminClient(),
      organization.id,
      parsed.data.year,
      parsed.data.month,
    );
    return { ok: true, preview: summarizePeriodRevert(candidates) };
  } catch (err) {
    console.error("[settlements/previewPeriodRevert]", (err as Error).message);
    return { ok: false, error: "No se pudo revisar el mes. Probá de nuevo." };
  }
}

const periodRevertSchema = periodSchema.extend({
  ids: z.array(z.string().uuid()).min(1).max(2000),
});

/**
 * Elimina los borradores de un mes generado por error. Recibe los ids que la
 * persona vio y vuelve a chequear cada uno: nunca borra algo que no se le mostró
 * (otro pudo generar más mientras tanto) ni algo que dejó de cumplir las reglas
 * (otro pudo editarlo). `settlement_audit` se va con la liquidación, así que el
 * rastro de quién lo hizo queda en `activity_log`.
 */
export async function revertSettlementsForPeriod(input: {
  year: number;
  month: number;
  ids: string[];
}): Promise<{ ok: true; deleted: number } | { ok: false; error: string }> {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "delete")) {
    return { ok: false, error: "No tenés permisos para eliminar liquidaciones" };
  }
  const parsed = periodRevertSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "No se pudo identificar qué revertir." };
  const { year, month, ids } = parsed.data;
  const admin = createAdminClient();

  try {
    const shown = new Set(ids);
    const candidates = await loadPeriodRevertCandidates(admin, organization.id, year, month);
    const toDelete = candidates.filter((c) => shown.has(c.id) && !revertKeepReason(c));
    const deleted: PeriodRevertCandidate[] = [];

    for (const chunk of chunked(toDelete, REVERT_IDS_PER_REQUEST)) {
      const chunkIds = chunk.map((c) => c.id);
      // Igual que deleteSettlement: sin esto los tickets quedan como "ya cobrados"
      // y octubre no los incluiría.
      const { error: ticketsError } = await admin
        .from("maintenance_tickets")
        .update({ charged_to_owner_at: null, charged_to_settlement_id: null })
        .in("charged_to_settlement_id", chunkIds);
      if (ticketsError) throw new Error(ticketsError.message);

      const { data, error } = await admin
        .from("owner_settlements")
        .delete()
        .eq("organization_id", organization.id)
        .in("id", chunkIds)
        .eq("status", "borrador")
        .eq("origin", "auto")
        .is("paid_movement_id", null)
        .select("id");
      if (error) throw new Error(error.message);
      const gone = new Set((data ?? []).map((row) => row.id as string));
      deleted.push(...chunk.filter((c) => gone.has(c.id)));
    }

    if (deleted.length > 0) {
      const { error: logError } = await admin.from("activity_log").insert({
        organization_id: organization.id,
        user_id: session.userId,
        action: "settlements_period_reverted",
        resource_type: "owner_settlements",
        details: {
          period_year: year,
          period_month: month,
          deleted: deleted.map((c) => ({
            id: c.id,
            owner: c.owner_name,
            net_payable: c.net_payable,
            currency: c.currency,
          })),
        },
      });
      if (logError) {
        console.error("[settlements/revertSettlementsForPeriod] activity_log", logError.message);
      }
    }

    revalidateSettlement();
    return { ok: true, deleted: deleted.length };
  } catch (err) {
    console.error("[settlements/revertSettlementsForPeriod]", (err as Error).message);
    revalidateSettlement();
    return { ok: false, error: "No se pudo revertir el mes. Revisá la lista y probá de nuevo." };
  }
}

// ════════════════════════════════════════════════════════════════════════════
// Pago → impacta Caja. Crea un egreso owner_settlement y linkea
// paid_movement_id (mismo patrón que cash.ts; el settlement_lock del 007
// luego protege ese movimiento de ediciones mientras esté pagada).
// ════════════════════════════════════════════════════════════════════════════
// El pago puede dividirse en varias cuentas (efectivo + transferencia, etc.).
// Se genera un egreso por cada cuenta; la suma debe igualar el neto por pagar.
// Todos los egresos llevan ref_type='settlement_payment' + ref_id=settlement →
// el lock del 043 los protege mientras la liquidación esté cerrada.
const paymentSplitSchema = z.object({
  account_id: z.string().uuid(),
  amount: z.coerce.number().positive("Cada importe debe ser mayor a 0"),
});

const registerPaymentSchema = z.object({
  settlement_id: z.string().uuid(),
  // Formato nuevo: una o más cuentas. Se conserva account_id/amount como
  // compat hacia atrás (un solo pago) por si algún llamador viejo los manda.
  splits: z.array(paymentSplitSchema).min(1).optional(),
  account_id: z.string().uuid().optional(),
  amount: z.coerce.number().positive().optional(),
  paid_at: z.string().optional(),
  notes: z.string().max(SETTLEMENT_PAYMENT_NOTES_MAX).optional().nullable(),
});

/**
 * Devuelve el error en vez de lanzarlo: en producción Next.js pisa el mensaje
 * de cualquier throw y quien paga vería un texto en inglés sin saber si el
 * egreso se registró. Es el paso que sigue a «Anular el pago», así que lo que
 * diga (sobre todo "la suma no da el neto") tiene que llegar a la pantalla.
 */
export async function registerSettlementPayment(
  input: z.input<typeof registerPaymentSchema>,
): Promise<
  | { ok: true; movement_id: string; movement_ids: string[] }
  | { ok: false; error: string }
> {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    return { ok: false, error: "No tenés permisos para registrar pagos de liquidación" };
  }
  const parsed = registerPaymentSchema.safeParse(input);
  if (!parsed.success) {
    // Los mensajes de Zod vienen en inglés: se elige uno en castellano según
    // el campo que falló (una nota larga no es un problema de importes).
    return {
      ok: false,
      error: settlementPaymentInvalidMessage(parsed.error.issues[0]?.path),
    };
  }
  const v = parsed.data;
  const admin = createAdminClient();

  const { data: settlement } = await admin
    .from("owner_settlements")
    .select(
      "id, owner_id, period_year, period_month, period_index, period_cycle, unit_periods, status, currency, net_payable, paid_movement_id",
    )
    .eq("id", v.settlement_id)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!settlement) return { ok: false, error: "Liquidación no encontrada" };
  if (settlement.paid_movement_id || settlement.status === "pagada") {
    return { ok: false, error: "Esta liquidación ya tiene un pago registrado" };
  }
  if (!["revisada", "enviada"].includes(settlement.status)) {
    return {
      ok: false,
      error: 'Marcá la liquidación como "revisada" o "enviada" antes de registrar el pago',
    };
  }

  const net = round2(Number(settlement.net_payable));
  if (net === 0) {
    return { ok: false, error: "El neto es cero: no hay nada que pagar ni cobrar" };
  }
  // Neto negativo = el propietario cobró él y le debe la diferencia a la
  // administración: lo que se registra es un COBRO, un ingreso en Caja. Antes
  // no había cómo saldarla y seguía "A cargo del propietario" en rojo aunque
  // ya hubiera pagado (Habitana, 28/10/2026). Mismo circuito que el pago:
  // ref settlement_payment + paid_movement_id, así «Anular el pago» lo deshace.
  const collect = net < 0;
  const target = Math.abs(net);
  const what = collect ? "el cobro" : "el pago";

  // Normalizar entrada: splits explícitos, o el par legacy account_id/amount.
  const rawSplits =
    v.splits && v.splits.length > 0
      ? v.splits
      : v.account_id
        ? [{ account_id: v.account_id, amount: v.amount ?? target }]
        : [];
  if (rawSplits.length === 0) {
    return { ok: false, error: `Elegí al menos una cuenta de Caja para ${what}` };
  }

  // Consolidar importes por cuenta (por si repiten la misma cuenta) y validar.
  const byAccount = new Map<string, number>();
  for (const s of rawSplits) {
    byAccount.set(s.account_id, round2((byAccount.get(s.account_id) ?? 0) + Number(s.amount)));
  }
  const splitTotal = round2(
    Array.from(byAccount.values()).reduce((a, b) => a + b, 0),
  );
  if (Math.abs(splitTotal - target) > 0.01) {
    return {
      ok: false,
      error: `La suma de las cuentas (${formatMoney(splitTotal, settlement.currency)}) debe igualar ${
        collect ? "lo que te paga el propietario" : "el neto por pagar"
      } (${formatMoney(target, settlement.currency)})`,
    };
  }

  // Validar todas las cuentas de una sola lectura.
  const accountIds = Array.from(byAccount.keys());
  const { data: accountsData } = await admin
    .from("cash_accounts")
    .select("id, currency, active, name")
    .eq("organization_id", organization.id)
    .in("id", accountIds);
  const accountMap = new Map(
    (accountsData ?? []).map((a) => [a.id as string, a]),
  );
  for (const id of accountIds) {
    const acc = accountMap.get(id);
    if (!acc) return { ok: false, error: "Cuenta de caja no encontrada" };
    if (!acc.active) {
      return { ok: false, error: `La cuenta "${acc.name}" está inactiva` };
    }
    if (acc.currency !== settlement.currency) {
      return {
        ok: false,
        error: `Moneda incompatible: "${acc.name}" es ${acc.currency} y la liquidación ${settlement.currency}`,
      };
    }
  }

  const occurredAt = v.paid_at ?? new Date().toISOString();
  // El egreso de Caja lleva el período del ciclo ("Julio 2026 · Período 1/3",
  // o "Julio 2026 · DF-1 2/3 · DF-2 3/3" por depto): es donde después se busca
  // qué se le pagó al propietario.
  const periodLabel = await settlementPeriodText(
    admin,
    organization.id,
    settlement,
  );
  const multi = accountIds.length > 1;
  const baseDesc =
    v.notes?.trim() || `${collect ? "Cobro" : "Pago"} liquidación ${periodLabel}`;

  // 1) Egresos en Caja (uno por cuenta) — ingresos si es un cobro
  const rows = accountIds.map((id) => ({
    organization_id: organization.id,
    account_id: id,
    direction: collect ? ("in" as const) : ("out" as const),
    amount: byAccount.get(id)!,
    currency: settlement.currency,
    category: "owner_settlement" as const,
    ref_type: "settlement_payment" as const,
    ref_id: settlement.id,
    owner_id: settlement.owner_id,
    billable_to: "owner" as const,
    description: multi
      ? `${baseDesc} · ${accountMap.get(id)!.name}`
      : baseDesc,
    occurred_at: occurredAt,
    created_by: session.userId,
  }));

  const { data: movements, error: movErr } = await admin
    .from("cash_movements")
    .insert(rows)
    .select("id, account_id, amount");
  if (movErr || !movements || movements.length === 0) {
    return {
      ok: false,
      error: `No se pudo registrar el movimiento de caja: ${movErr?.message ?? "sin filas"}`,
    };
  }

  // Movimiento principal (ancla de paid_movement_id + de los ajustes futuros).
  const primaryId = movements[0].id as string;
  const movementIds = movements.map((m) => m.id as string);
  // Compensación: borra los egresos recién insertados (delete directo del
  // service_role — el lock de liquidación vive en las RPC, no en un trigger, así
  // que este DELETE crudo no queda bloqueado aunque el settlement ya esté cerrado).
  const rollbackMovements = () =>
    admin.from("cash_movements").delete().in("id", movementIds);

  // 2) Cerrar la liquidación + linkear el movimiento principal.
  // Guardas de concurrencia en el propio UPDATE (no confiamos solo en el SELECT
  // previo): solo cierra si SIGUE sin pago y en estado válido. Si otra request
  // (doble click / doble tab) la pagó en paralelo, no matchea ninguna fila →
  // revertimos nuestros egresos para no duplicar el pago en Caja.
  let closedRows: { id: string }[] | null = null;
  try {
    const res = await admin
      .from("owner_settlements")
      .update({
        status: "pagada",
        paid_at: occurredAt,
        paid_movement_id: primaryId,
        last_edited_by: session.userId,
        last_edited_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", v.settlement_id)
      .eq("organization_id", organization.id)
      .is("paid_movement_id", null)
      .in("status", ["revisada", "enviada"])
      .select("id");
    if (res.error) throw new Error(res.error.message);
    closedRows = (res.data as { id: string }[] | null) ?? null;
  } catch (e) {
    // Cualquier fallo tras insertar los egresos (error de la query O un fetch
    // rechazado) revierte para no dejarlos huérfanos.
    await rollbackMovements();
    return {
      ok: false,
      error: `No se pudo cerrar la liquidación: ${(e as Error).message}`,
    };
  }

  if (!closedRows || closedRows.length === 0) {
    // Ninguna fila matcheó las guardas: otra operación registró el pago en
    // paralelo. Revertimos nuestros egresos duplicados.
    await rollbackMovements();
    return {
      ok: false,
      error:
        "Esta liquidación ya tiene un pago registrado (se registró en paralelo). Actualizá la pantalla.",
    };
  }

  const sideEffects = accountIds.map(
    (id) =>
      `${collect ? "Ingreso" : "Egreso"} en Caja ${formatMoney(byAccount.get(id)!, settlement.currency)} (${accountMap.get(id)!.name})`,
  );

  await admin.from("settlement_audit").insert({
    organization_id: organization.id,
    settlement_id: v.settlement_id,
    action: "payment",
    actor_user_id: session.userId,
    actor_name: actorNameOf(session),
    changes: {
      status: { from: settlement.status, to: "pagada" },
      amount: net,
      cuentas: accountIds.length,
      ...(collect ? { cobro: true } : {}),
    },
    side_effects: sideEffects,
  });

  for (const p of [
    "/dashboard/liquidaciones",
    `/dashboard/liquidaciones/${v.settlement_id}`,
    "/dashboard/caja",
    ...accountIds.map((id) => `/dashboard/caja/${id}`),
    "/dashboard/alertas",
    "/dashboard",
  ]) {
    revalidatePath(p);
  }

  return {
    ok: true,
    movement_id: primaryId,
    movement_ids: movements.map((m) => m.id as string),
  };
}

// ════════════════════════════════════════════════════════════════════════════
// Anular el pago (migración 069). Una liquidación que quedó "pagada" sin que
// la transferencia saliera no tenía vuelta: Caja pedía anular la liquidación y
// la liquidación pedía anular el pago en Caja. El RPC
// `settlement_undo_payment` borra en una transacción los movimientos del pago
// (el egreso de cada cuenta + los ajustes posteriores), la deja revisada y
// deja constancia en los dos historiales.
// ════════════════════════════════════════════════════════════════════════════

/**
 * Anular un pago borra plata registrada en Caja: pide lo mismo que borrar
 * desde Caja un egreso de liquidación (cash.delete + settlements.delete, ver
 * assertCanMutateMovement en cash.ts).
 */
function canUndoSettlementPayment(role: Parameters<typeof can>[0]): boolean {
  return can(role, "cash", "delete") && can(role, "settlements", "delete");
}

const NO_UNDO_PAYMENT_PERMISSION =
  "No tenés permisos para anular pagos: implica borrar movimientos de Caja.";

/** El RPC todavía no existe en la base (migración 069 sin aplicar). */
function isMissingRpc(e: { code?: string } | null | undefined): boolean {
  return e?.code === "PGRST202" || e?.code === "42883";
}

const PAYMENT_MOVEMENT_SELECT =
  "id, account_id, direction, amount, currency, category, ref_type, description, occurred_at, account:cash_accounts(name)";

type PaymentMovementRow = {
  id: string;
  account_id: string;
  direction: string;
  amount: number | string;
  currency: string;
  category: string;
  ref_type: string | null;
  description: string | null;
  occurred_at: string;
  account: { name: string | null } | { name: string | null }[] | null;
};

/**
 * Los movimientos que va a borrar el RPC, con su mismo filtro: los etiquetados
 * con la liquidación (pago y ajustes) más el de paid_movement_id. La
 * confirmación muestra esta lista y el RPC exige que siga siendo la misma.
 */
async function loadSettlementPaymentMovements(
  admin: Admin,
  organizationId: string,
  settlementId: string,
  paidMovementId: string | null,
): Promise<
  { ok: true; movements: PaymentUndoMovement[] } | { ok: false; error: string }
> {
  const [byRef, byPaid] = await Promise.all([
    admin
      .from("cash_movements")
      .select(PAYMENT_MOVEMENT_SELECT)
      .eq("organization_id", organizationId)
      .eq("ref_id", settlementId)
      .in("ref_type", ["settlement_payment", "settlement_adjustment"]),
    paidMovementId
      ? admin
          .from("cash_movements")
          .select(PAYMENT_MOVEMENT_SELECT)
          .eq("organization_id", organizationId)
          .eq("id", paidMovementId)
      : null,
  ]);
  const readError = byRef.error ?? byPaid?.error ?? null;
  if (readError) {
    return {
      ok: false,
      error: `No se pudieron leer los movimientos del pago: ${readError.message}`,
    };
  }
  const rows = new Map<string, PaymentMovementRow>();
  for (const r of [
    ...(byRef.data ?? []),
    ...(byPaid?.data ?? []),
  ] as PaymentMovementRow[]) {
    rows.set(r.id, r);
  }
  // Mismo freno que el RPC (MOVIMIENTO_INESPERADO): mejor avisarlo acá que
  // después de que la persona escribió el motivo.
  if ([...rows.values()].some((r) => r.category !== "owner_settlement")) {
    return { ok: false, error: paymentUndoErrorMessage("MOVIMIENTO_INESPERADO") };
  }
  const movements = [...rows.values()].map((r): PaymentUndoMovement => {
    const acc = Array.isArray(r.account) ? r.account[0] : r.account;
    return {
      id: r.id,
      kind: paymentMovementKind(r, paidMovementId),
      account_id: r.account_id,
      account_name: acc?.name?.trim() || "Cuenta sin nombre",
      direction: r.direction === "in" ? "in" : "out",
      amount: Number(r.amount),
      currency: r.currency,
      occurred_at: r.occurred_at,
      description: r.description,
    };
  });
  return { ok: true, movements: sortPaymentUndoMovements(movements) };
}

/**
 * Lo que la confirmación de «Anular el pago» muestra antes de hacer nada: qué
 * movimientos de Caja se borran (cuenta, fecha, importe). Sólo lee.
 */
export async function getSettlementPaymentUndoPreview(
  settlementId: string,
): Promise<
  { ok: true; preview: PaymentUndoPreview } | { ok: false; error: string }
> {
  await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!canUndoSettlementPayment(role)) {
    return { ok: false, error: NO_UNDO_PAYMENT_PERMISSION };
  }
  const parsed = z.string().uuid().safeParse(settlementId);
  if (!parsed.success) return { ok: false, error: "Liquidación inválida" };
  const admin = createAdminClient();

  const { data: s } = await admin
    .from("owner_settlements")
    .select(
      "id, status, paid_at, paid_movement_id, net_payable, currency, period_year, period_month, period_index, period_cycle, unit_periods, owner:owners(full_name)",
    )
    .eq("id", parsed.data)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!s) return { ok: false, error: "Liquidación no encontrada" };
  if (s.status !== "pagada") {
    return { ok: false, error: paymentUndoErrorMessage("NO_PAGADA") };
  }

  const loaded = await loadSettlementPaymentMovements(
    admin,
    organization.id,
    s.id as string,
    (s.paid_movement_id as string | null) ?? null,
  );
  if (!loaded.ok) return loaded;

  const owner = (Array.isArray(s.owner) ? s.owner[0] : s.owner) as {
    full_name: string | null;
  } | null;
  return {
    ok: true,
    preview: {
      settlement_id: s.id as string,
      period_label: await settlementPeriodText(admin, organization.id, s),
      owner_name: owner?.full_name ?? null,
      currency: s.currency as string,
      net_payable: Number(s.net_payable),
      paid_at: (s.paid_at as string | null) ?? null,
      movements: loaded.movements,
    },
  };
}

const undoPaymentSchema = z.object({
  settlement_id: z.string().uuid(),
  reason: z
    .string()
    .trim()
    .min(
      PAYMENT_UNDO_REASON_MIN,
      "Contá en pocas palabras por qué anulás el pago",
    )
    .max(
      PAYMENT_UNDO_REASON_MAX,
      `El motivo no puede pasar de ${PAYMENT_UNDO_REASON_MAX} caracteres`,
    ),
  // Lo que se le mostró a la persona: el RPC no borra nada si cambió.
  expected_movement_ids: z.array(z.string().uuid()).max(200),
});

/**
 * Anula el pago registrado de una liquidación: borra de Caja sus movimientos
 * (el egreso de cada cuenta + los ajustes por ediciones posteriores) y la deja
 * en "revisada", lista para volver a pagarse. Todo pasa en el RPC, atómico.
 */
export async function undoSettlementPayment(
  settlementId: string,
  input: { reason: string; expectedMovementIds: string[] },
): Promise<
  { ok: true; summary: PaymentUndoResult } | { ok: false; error: string }
> {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!canUndoSettlementPayment(role)) {
    return { ok: false, error: NO_UNDO_PAYMENT_PERMISSION };
  }
  const parsed = undoPaymentSchema.safeParse({
    settlement_id: settlementId,
    reason: input?.reason ?? "",
    expected_movement_ids: input?.expectedMovementIds ?? [],
  });
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Datos inválidos",
    };
  }
  const v = parsed.data;
  const admin = createAdminClient();

  // Sólo para revalidar después la ficha del propietario y el link público.
  const { data: s } = await admin
    .from("owner_settlements")
    .select("id, owner_id, public_token")
    .eq("id", v.settlement_id)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!s) return { ok: false, error: "Liquidación no encontrada" };

  const { data, error } = await admin.rpc("settlement_undo_payment", {
    p_organization_id: organization.id,
    p_settlement_id: v.settlement_id,
    p_actor: session.userId,
    p_actor_name: actorNameOf(session),
    p_reason: v.reason,
    p_expected_movement_ids: v.expected_movement_ids,
  });
  if (error) {
    if (isMissingRpc(error)) {
      return {
        ok: false,
        error:
          "Anular pagos todavía no está habilitado en la base (falta la migración 069). No se tocó nada.",
      };
    }
    return { ok: false, error: paymentUndoErrorMessage(error.message) };
  }

  const movements = parsePaymentUndoRpcMovements(
    (data as { movements?: unknown } | null)?.movements,
  );
  const summary: PaymentUndoResult = {
    ...summarizePaymentUndo(movements),
    movements,
  };

  revalidateSettlement(v.settlement_id);
  for (const p of new Set([
    "/dashboard/caja",
    ...movements
      .filter((m) => m.account_id)
      .map((m) => `/dashboard/caja/${m.account_id}`),
    "/dashboard/alertas",
    "/dashboard",
    `/dashboard/propietarios/${s.owner_id}`,
    ...(s.public_token ? [`/liquidacion/${s.public_token}`] : []),
  ])) {
    revalidatePath(p);
  }
  return { ok: true, summary };
}

// ════════════════════════════════════════════════════════════════════════════
// Envío al propietario — email con Excel + PDF adjuntos + link público.
// ════════════════════════════════════════════════════════════════════════════
export async function sendSettlementToOwner(settlementId: string) {
  await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "settlements", "update")) {
    throw new Error("No tenés permisos para enviar liquidaciones");
  }
  const id = z.string().uuid().parse(settlementId);
  const admin = createAdminClient();

  const { data: detail } = await admin
    .from("owner_settlements")
    .select(
      `*, owner:owners(*), lines:settlement_lines(*, unit:units(id, code, name))`,
    )
    .eq("id", id)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!detail) throw new Error("Liquidación no encontrada");

  const owner = detail.owner as unknown as {
    full_name: string;
    email: string | null;
    bank_name: string | null;
    cbu: string | null;
    alias_cbu: string | null;
  } | null;
  if (!owner?.email) {
    throw new Error("El propietario no tiene email cargado");
  }

  const branding = await getOrganizationBranding();

  // El mismo armado que el detalle y el link público: antes éste se olvidaba
  // del orden de unidades y de los tipos de cambio, y el PDF adjunto sumaba
  // distinto que la pantalla. Ahora además trae el período por depto (074).
  const statementInput = statementInputFromRecord(detail as StatementRecord);
  const model = buildStatementModel(statementInput);

  const [{ renderSettlementXlsxBuffer }, { renderSettlementPdfBuffer }] =
    await Promise.all([
      import("@/lib/excel/settlement-xlsx"),
      import("@/lib/pdf/settlement-pdf"),
    ]);
  const [xlsx, pdf] = await Promise.all([
    renderSettlementXlsxBuffer(statementInput, branding),
    renderSettlementPdfBuffer(statementInput, branding),
  ]);

  const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
  const { subject, html, text } = buildOwnerSettlementEmail({
    model,
    ownerName: owner.full_name,
    net: formatMoney(Number(detail.net_payable), detail.currency),
    link: `${appUrl}/liquidacion/${detail.public_token}`,
    branding,
  });

  const { sendGuestMail } = await import("@/lib/email/guest");
  const sent = await sendGuestMail({
    organizationId: organization.id,
    to: owner.email,
    subject,
    html,
    text,
    attachments: [
      { filename: pdf.filename, content: pdf.buffer },
      { filename: xlsx.filename, content: xlsx.buffer },
    ],
  });
  if (!sent.ok) throw new Error(`No se pudo enviar el email: ${sent.error}`);

  // El mail ya salió: sent_at/sent_to se anotan siempre. El paso a 'enviada'
  // va condicionado al estado leído (como en changeSettlementStatus): armar
  // los adjuntos y mandar tarda segundos, y si en ese rato alguien registró
  // el pago, pisarla con 'enviada' dejaba una liquidación "enviada" con pago
  // en Caja sin salida en la UI («Anular el pago» exige 'pagada' y el resto
  // de los caminos manda a «Anular el pago»).
  const sentFields = {
    sent_at: new Date().toISOString(),
    sent_to: owner.email,
  };
  let recorded = false;
  if (detail.status === "borrador" || detail.status === "revisada") {
    const { data: moved } = await admin
      .from("owner_settlements")
      .update({ ...sentFields, status: "enviada" })
      .eq("id", id)
      .eq("organization_id", organization.id)
      .eq("status", detail.status)
      .is("paid_movement_id", null)
      .select("id");
    recorded = (moved?.length ?? 0) > 0;
  }
  if (!recorded) {
    await admin
      .from("owner_settlements")
      .update(sentFields)
      .eq("id", id)
      .eq("organization_id", organization.id);
  }

  revalidateSettlement(id);
  return { ok: true as const, to: owner.email };
}
