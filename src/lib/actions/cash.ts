"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { getCurrentOrg } from "./org";
import { requireSession } from "./auth";
import { can } from "@/lib/permissions";
import { pickChargeOwner, type UnitOwnerLite } from "@/lib/settlements/charge-owner";
import { settlementLockedMessage } from "@/lib/settlements/payment-undo";
import type { CashAccount, CashMovement } from "@/lib/types/database";
import { getOwnerScope } from "@/lib/auth/owner-scope";
import { cashSearchTokenFilter, parseCashSearch, type CashSearchToken } from "@/lib/cash/search";
import { chosenLabelFor, labelAfterInsert } from "@/lib/admin/server/label-hooks";

// ════════════════════════════════════════════════════════════════════════════
// Tipos públicos del módulo de caja
// ════════════════════════════════════════════════════════════════════════════

export type MovementCategory = CashMovement["category"];
export type MovementDirection = CashMovement["direction"];

export type EnrichedMovement = CashMovement & {
  account: { id: string; name: string; currency: string; type: string; color: string | null } | null;
  unit: { id: string; code: string; name: string } | null;
  owner: { id: string; full_name: string } | null;
};

/** `running_balance` es null en lo anterior al punto de partida de la cuenta (085): es historia, no suma. */
export type EnrichedMovementRow = EnrichedMovement & { running_balance: number | null };

/** Quién está del otro lado del movimiento (v_cash_movements_search, 071). */
export type MovementPartyKind = "huesped" | "propietario" | "inquilino";

/**
 * Fila de las listas de Caja: el movimiento + quién (huésped de la reserva,
 * propietario, inquilino) y dónde (depto, deptos de la liquidación o la
 * propiedad en alquiler), que la descripción casi nunca dice.
 */
export type CashMovementListRow = EnrichedMovementRow & {
  party_name: string | null;
  party_kind: MovementPartyKind | null;
  place_label: string | null;
};

/** Entradas y salidas por moneda de un conjunto de movimientos. */
export type CashTotals = Array<{
  currency: string;
  in: number;
  out: number;
  count_in: number;
  count_out: number;
}>;

export type LinkedBookingPreview = {
  id: string;
  unit_id: string;
  unit_code: string | null;
  check_in_date: string;
  check_out_date: string;
  total_amount: number;
  paid_amount: number;
  currency: string;
  guest_name: string | null;
  status: string;
};

export type LinkedSchedulePreview = {
  id: string;
  booking_id: string;
  sequence_number: number;
  total_count: number;
  due_date: string;
  expected_amount: number;
  paid_amount: number;
  currency: string;
  status: string;
};

export type LinkedTransferPreview = {
  id: string;
  exchange_rate: number | null;
  fee: number | null;
  sibling: {
    movement_id: string;
    account_id: string;
    account_name: string;
    direction: MovementDirection;
    amount: number;
    currency: string;
  } | null;
};

export type LinkedSettlementPreview = {
  id: string;
  status: string;
  period_year: number;
  period_month: number;
  owner_id: string;
  owner_name: string | null;
  is_locked: boolean;
};

/**
 * Movimiento que escribió el módulo Alquileres (ref_type 'rental_*'): un cobro
 * a un inquilino, el pago de una rendición o un gasto pagado desde Caja. Se
 * maneja SÓLO desde Alquileres (anular el cobro / la rendición / el gasto):
 * editarlo acá dejaría la cuenta del inquilino o la rendición desincronizadas.
 */
export type LinkedRentalPreview = {
  kind: "cobro" | "rendicion" | "gasto" | "deposito";
  title: string;
  subtitle: string | null;
  href: string;
};

export type MovementDetail = EnrichedMovement & {
  /** Nombre del usuario que creó el movimiento (resuelto de created_by). */
  created_by_name: string | null;
  linked_booking: LinkedBookingPreview | null;
  linked_schedule: LinkedSchedulePreview | null;
  linked_transfer: LinkedTransferPreview | null;
  linked_settlement: LinkedSettlementPreview | null;
  linked_rental: LinkedRentalPreview | null;
};

/** ref_type de los movimientos que escribe el módulo Alquileres (migración 068). */
function isRentalRefType(refType: string | null | undefined): boolean {
  return typeof refType === "string" && refType.startsWith("rental_");
}

export type AccountStats = {
  balance: number;
  mtd_in: number;
  mtd_out: number;
  ytd_in: number;
  ytd_out: number;
  daily_balance: Array<{ date: string; balance: number }>;
};

export type ListMovementsFilters = {
  accountId: string;
  fromDate?: string;
  toDate?: string;
  category?: MovementCategory | "all";
  direction?: MovementDirection | "all";
  billableTo?: "apartcba" | "owner" | "guest" | "all";
  search?: string;
  page?: number;
  pageSize?: number;
};

export type MutationResult = {
  ok: boolean;
  side_effects: string[];
  affected: { booking_id?: string; schedule_id?: string };
};

export type PreviewResult = {
  ok: boolean;
  blockers: string[];
  side_effects: string[];
};

export type CashMovementAuditEntry = {
  id: string;
  movement_id: string | null;
  action: "update" | "delete";
  actor_user_id: string | null;
  actor_name: string;
  changes: Record<string, { from: unknown; to: unknown } | unknown>;
  side_effects: string[];
  occurred_at: string;
};

const accountSchema = z.object({
  name: z.string().min(2),
  type: z.enum(["efectivo", "banco", "mp", "crypto", "tarjeta", "otro"]),
  currency: z.string(),
  opening_balance: z.coerce.number().default(0),
  account_number: z.string().optional().nullable(),
  bank_name: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  color: z.string().default("#0F766E"),
  icon: z.string().default("wallet"),
  /** Cuenta por defecto del botón rápido "Registrar gasto" (gastos corrientes). */
  is_expense_default: z.boolean().default(false),
});

const movementSchema = z.object({
  account_id: z.string().uuid(),
  direction: z.enum(["in", "out"]),
  amount: z.coerce.number().positive(),
  currency: z.string(),
  category: z.enum([
    "booking_payment", "maintenance", "cleaning", "owner_settlement", "transfer",
    "adjustment", "salary", "utilities", "tax", "supplies", "commission", "refund", "other", "extra_charge",
  ]),
  unit_id: z.string().uuid().optional().nullable(),
  owner_id: z.string().uuid().optional().nullable(),
  description: z.string().optional().nullable(),
  occurred_at: z.string().optional(),
  billable_to: z.enum(["apartcba", "owner", "guest"]).default("apartcba"),
  // Administración (088): la etiqueta que eligió la persona. Sin ella, la pone Tex.
  label_id: z.string().uuid().optional().nullable(),
});

export type AccountInput = z.infer<typeof accountSchema>;
export type MovementInput = z.infer<typeof movementSchema>;

export async function listAccounts(): Promise<CashAccount[]> {
  const { organization } = await getCurrentOrg();
  // Las cuentas de Caja son de la administración: un propietario no las ve.
  if (await getOwnerScope()) return [];
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("cash_accounts")
    .select("*")
    .eq("organization_id", organization.id)
    .eq("active", true)
    .order("display_order")
    .order("name");
  if (error) throw new Error(error.message);
  return (data as CashAccount[]) ?? [];
}

export async function getAccountBalance(accountId: string): Promise<number> {
  // Mismo RPC que getAccountBalances (son ~5 cuentas por org): conserva la
  // semántica anterior — cuenta inexistente o de otra org devuelve 0.
  const balances = await getAccountBalances();
  return balances[accountId] ?? 0;
}

// Shape del RPC apartcba.get_account_balances (el client no está tipado).
type AccountBalanceRow = { account_id: string; balance: number };

/**
 * Devuelve todos los balances de las cuentas de la org calculados en Postgres
 * por el RPC `get_account_balances` (opening_balance + sum(in − out) por
 * cuenta; las cuentas sin movimientos conservan su opening_balance). Sumar en
 * JS exigía traer cash_movements completo y se truncaba en silencio al superar
 * el cap de 1.000 filas de PostgREST. El resultado es un map
 * { account_id → balance }.
 */
export async function getAccountBalances(): Promise<Record<string, number>> {
  await requireSession();
  const { organization } = await getCurrentOrg();
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("get_account_balances", {
    p_org_id: organization.id,
  });
  if (error) throw new Error(error.message);
  const map: Record<string, number> = {};
  for (const r of (data ?? []) as AccountBalanceRow[]) {
    map[r.account_id] = Number(r.balance);
  }
  return map;
}

export async function listMovements(filters?: {
  accountId?: string;
  fromDate?: string;
  toDate?: string;
  category?: string;
  limit?: number;
}): Promise<CashMovementListRow[]> {
  const { organization } = await getCurrentOrg();
  const admin = createAdminClient();
  // La vista ya trae cuenta, depto y quién (huésped / propietario / inquilino)
  // resueltos en una sola lectura: antes eran 3 consultas y sólo el huésped de
  // los cobros de reserva.
  const { data, error } = await cashMovementsQuery(admin, organization.id, CASH_LIST_COLUMNS, {
    accountId: filters?.accountId,
    fromDate: filters?.fromDate,
    toDate: filters?.toDate,
    category: (filters?.category as MovementCategory | undefined) ?? "all",
  })
    .order("occurred_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(filters?.limit ?? 200);
  if (error) throw new Error(error.message);
  return ((data ?? []) as unknown as CashListViewRow[]).map(toCashListRow);
}

// ════════════════════════════════════════════════════════════════════════════
// Buscador de Caja (migración 071)
// ════════════════════════════════════════════════════════════════════════════

/** Columnas de v_cash_movements_search que pinta una lista de movimientos. */
const CASH_LIST_COLUMNS =
  "id, organization_id, account_id, direction, amount, currency, category, ref_type, ref_id, unit_id, owner_id, description, occurred_at, created_at, created_by, billable_to, account_name, account_color, account_type, running_balance, unit_code, unit_name, owner_name, party_name, party_kind, place_label";

type CashListViewRow = {
  id: string;
  organization_id: string;
  account_id: string;
  direction: MovementDirection;
  amount: number | string;
  currency: string;
  category: MovementCategory;
  ref_type: string | null;
  ref_id: string | null;
  unit_id: string | null;
  owner_id: string | null;
  description: string | null;
  occurred_at: string;
  created_at: string;
  created_by: string | null;
  billable_to: "apartcba" | "owner" | "guest";
  account_name: string;
  account_color: string | null;
  account_type: string;
  running_balance: number | string | null;
  unit_code: string | null;
  unit_name: string | null;
  owner_name: string | null;
  party_name: string | null;
  party_kind: MovementPartyKind | null;
  place_label: string | null;
};

function toCashListRow(r: CashListViewRow): CashMovementListRow {
  return {
    id: r.id,
    organization_id: r.organization_id,
    account_id: r.account_id,
    direction: r.direction,
    amount: Number(r.amount),
    currency: r.currency,
    category: r.category,
    ref_type: r.ref_type,
    ref_id: r.ref_id,
    unit_id: r.unit_id,
    owner_id: r.owner_id,
    description: r.description,
    occurred_at: r.occurred_at,
    created_at: r.created_at,
    created_by: r.created_by,
    billable_to: r.billable_to,
    account: {
      id: r.account_id,
      name: r.account_name,
      currency: r.currency,
      type: r.account_type,
      color: r.account_color,
    },
    unit: r.unit_id && r.unit_code ? { id: r.unit_id, code: r.unit_code, name: r.unit_name ?? "" } : null,
    owner: r.owner_id && r.owner_name ? { id: r.owner_id, full_name: r.owner_name } : null,
    running_balance: r.running_balance === null ? null : Number(r.running_balance),
    party_name: r.party_name?.trim() || null,
    party_kind: r.party_kind,
    place_label: r.place_label,
  };
}

type CashListFilters = {
  accountId?: string;
  fromDate?: string;
  toDate?: string;
  category?: MovementCategory | "all";
  direction?: MovementDirection | "all";
  billableTo?: "apartcba" | "owner" | "guest" | "all";
  tokens?: CashSearchToken[];
};

/**
 * Lectura de v_cash_movements_search con los filtros de Caja. La vista es
 * sólo service_role (security_invoker, sin grants a authenticated): el corte
 * por organización lo pone esta función, siempre.
 */
function cashMovementsQuery(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
  columns: string,
  f: CashListFilters,
  options?: { count?: "exact" },
) {
  let q = admin
    .from("v_cash_movements_search")
    .select(columns, options)
    .eq("organization_id", organizationId);
  if (f.accountId) q = q.eq("account_id", f.accountId);
  if (f.fromDate) q = q.gte("occurred_at", f.fromDate);
  if (f.toDate) q = q.lte("occurred_at", f.toDate);
  if (f.category && f.category !== "all") q = q.eq("category", f.category);
  if (f.direction && f.direction !== "all") q = q.eq("direction", f.direction);
  if (f.billableTo && f.billableTo !== "all") q = q.eq("billable_to", f.billableTo);
  // Un `.or()` por token: PostgREST los combina con AND → tienen que estar todos.
  for (const t of f.tokens ?? []) q = q.or(cashSearchTokenFilter(t));
  return q;
}

/**
 * Entradas y salidas de TODO lo que matchea (no sólo de la página visible),
 * por moneda. Se lee en tandas avanzando por lo que devolvió cada una, así un
 * tope de filas de PostgREST nunca trunca la suma en silencio.
 */
async function sumCashTotals(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
  f: CashListFilters,
): Promise<CashTotals> {
  const byCurrency = new Map<string, CashTotals[number]>();
  let offset = 0;
  // El conteo viaja con la primera tanda: con eso se sabe cuándo terminar sin
  // una lectura extra "para ver si quedó algo" (en la práctica, una sola tanda).
  let expected = Infinity;
  for (let round = 0; round < 50 && offset < expected; round++) {
    const { data, error, count } = await cashMovementsQuery(
      admin,
      organizationId,
      "id, direction, amount, currency",
      f,
      round === 0 ? { count: "exact" } : undefined,
    )
      .order("id")
      .range(offset, offset + 999);
    if (error) throw new Error(error.message);
    if (round === 0 && typeof count === "number") expected = count;
    const rows = (data ?? []) as unknown as Array<{ direction: MovementDirection; amount: number | string; currency: string }>;
    if (rows.length === 0) break;
    for (const r of rows) {
      const t = byCurrency.get(r.currency) ?? { currency: r.currency, in: 0, out: 0, count_in: 0, count_out: 0 };
      if (r.direction === "in") {
        t.in += Number(r.amount);
        t.count_in++;
      } else {
        t.out += Number(r.amount);
        t.count_out++;
      }
      byCurrency.set(r.currency, t);
    }
    offset += rows.length;
  }
  // La moneda con más movimientos primero (en la práctica, ARS).
  return [...byCurrency.values()].sort(
    (a, b) => b.count_in + b.count_out - (a.count_in + a.count_out),
  );
}

const cashSearchSchema = z.object({
  query: z.string().max(200),
  accountId: z.string().uuid().optional(),
  direction: z.enum(["in", "out", "all"]).default("all"),
  offset: z.number().int().min(0).max(100_000).default(0),
  limit: z.number().int().min(1).max(100).default(30),
  /** Sumar entradas/salidas de todo lo que matchea (no hace falta al paginar ni al cambiar de dirección). */
  withTotals: z.boolean().default(true),
});

export type CashSearchInput = z.input<typeof cashSearchSchema>;

export type CashSearchResult =
  | {
      ok: true;
      rows: CashMovementListRow[];
      /** Cuántos matchean con el filtro de dirección aplicado. */
      total: number;
      /** Entradas/salidas de todo lo que matchea, sin el filtro de dirección. null si no se pidieron. */
      totals: CashTotals | null;
    }
  | { ok: false; error: string };

/**
 * "La lupita" de Caja: busca en TODO el historial de la organización (o de una
 * cuenta) por depto, persona (huésped, propietario, inquilino), concepto o
 * importe. Se llama desde el cliente mientras se tipea, así que es un endpoint
 * público: chequea el permiso de Caja acá adentro, no sólo en la página.
 */
export async function searchCashMovements(input: CashSearchInput): Promise<CashSearchResult> {
  await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "cash", "view") || (await getOwnerScope())) {
    return { ok: false, error: "No tenés acceso a Caja." };
  }
  const parsed = cashSearchSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "No se entendió la búsqueda." };
  const { query, accountId, direction, offset, limit, withTotals } = parsed.data;

  const tokens = parseCashSearch(query);
  if (tokens.length === 0) return { ok: true, rows: [], total: 0, totals: [] };

  const admin = createAdminClient();
  const base: CashListFilters = { accountId, tokens };
  try {
    const [page, totals] = await Promise.all([
      cashMovementsQuery(admin, organization.id, CASH_LIST_COLUMNS, { ...base, direction }, { count: "exact" })
        .order("occurred_at", { ascending: false })
        .order("id", { ascending: false })
        .range(offset, offset + limit - 1),
      withTotals ? sumCashTotals(admin, organization.id, base) : Promise.resolve(null),
    ]);
    if (page.error) throw new Error(page.error.message);
    const rows = ((page.data ?? []) as unknown as CashListViewRow[]).map(toCashListRow);
    return { ok: true, rows, total: page.count ?? rows.length, totals };
  } catch (e) {
    console.error("[caja] searchCashMovements", e);
    return { ok: false, error: "No se pudo buscar. Probá de nuevo en un momento." };
  }
}

export async function createAccount(input: AccountInput) {
  await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "cash", "create")) {
    throw new Error("No tenés permiso para crear cuentas de caja.");
  }
  const validated = accountSchema.parse(input);
  const admin = createAdminClient();
  // Solo una cuenta de gastos corrientes por org: liberamos las demás antes de
  // insertar la nueva marcada, para no chocar con el índice parcial único.
  if (validated.is_expense_default) {
    await admin
      .from("cash_accounts")
      .update({ is_expense_default: false })
      .eq("organization_id", organization.id)
      .eq("is_expense_default", true);
  }
  // Donde hay Arqueo (módulo Administración), una cuenta nueva arranca HOY con
  // el saldo que se escribió (migración 085): si después se cargan movimientos
  // viejos, son historia y no lo cambian. En las demás, como siempre.
  const { data, error } = await admin
    .from("cash_accounts")
    .insert({ ...validated, organization_id: organization.id, ...(organization.admin_enabled ? { opening_balance_at: new Date().toISOString() } : {}) })
    .select()
    .single();
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/caja");
  revalidatePath("/dashboard");
  return data as CashAccount;
}

export async function updateAccount(id: string, input: AccountInput) {
  await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "cash", "update")) {
    throw new Error("No tenés permiso para editar cuentas de caja.");
  }
  const validated = accountSchema.parse(input);
  const admin = createAdminClient();
  // Idem createAccount: si esta pasa a ser la cuenta de gastos corrientes,
  // liberamos cualquier otra que lo fuera (excluyéndola a ella misma).
  if (validated.is_expense_default) {
    await admin
      .from("cash_accounts")
      .update({ is_expense_default: false })
      .eq("organization_id", organization.id)
      .eq("is_expense_default", true)
      .neq("id", id);
  }
  // Con punto de partida (085), el saldo inicial se corrige desde Arqueo, donde
  // queda en el historial: editarlo acá lo cambiaría sin rastro.
  const { data: current } = await admin.from("cash_accounts").select("opening_balance_at").eq("id", id).eq("organization_id", organization.id).maybeSingle();
  const { opening_balance, ...rest } = validated;
  const patch = current?.opening_balance_at ? rest : { ...rest, opening_balance };
  const { data, error } = await admin
    .from("cash_accounts")
    .update(patch)
    .eq("id", id)
    .eq("organization_id", organization.id)
    .select()
    .single();
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/caja");
  revalidatePath("/dashboard");
  return data as CashAccount;
}

export async function deleteAccount(id: string) {
  await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "cash", "delete")) {
    throw new Error("No tenés permiso para eliminar cuentas de caja.");
  }
  const admin = createAdminClient();
  const { error } = await admin
    .from("cash_accounts")
    .update({ active: false })
    .eq("id", id)
    .eq("organization_id", organization.id);
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/caja");
}

export async function createMovement(input: MovementInput) {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "cash", "create")) {
    throw new Error("No tenés permiso para registrar movimientos de caja.");
  }
  const validated = movementSchema.parse(input);
  const admin = createAdminClient();
  // Defensa multi-tenant: la cuenta debe ser de esta org (el account_id viene
  // del cliente y cash_movements se inserta con la org del caller).
  const { data: acct } = await admin
    .from("cash_accounts")
    .select("id")
    .eq("id", validated.account_id)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!acct) throw new Error("Cuenta de caja no encontrada");
  const { label_id: labelId, ...fields } = validated;
  // La etiqueta elegida (sólo con Administración encendida): manda sobre la categoría de Caja de un gasto propio.
  const chosen = await chosenLabelFor(organization, labelId, fields.direction);
  const { data, error } = await admin
    .from("cash_movements")
    .insert({
      ...fields,
      ...(chosen ? { admin_category_id: chosen.id, ...(fields.direction === "out" && fields.billable_to === "apartcba" && chosen.cashCategory ? { category: chosen.cashCategory } : {}) } : {}),
      organization_id: organization.id,
      created_by: session.userId,
      occurred_at: fields.occurred_at ?? new Date().toISOString(),
    })
    .select()
    .single();
  if (error) throw new Error(error.message);
  await labelAfterInsert(organization, (data as CashMovement).id, {
    userId: session.userId,
    chosen: Boolean(chosen),
    movement: { direction: fields.direction, category: (data as CashMovement).category, billable_to: fields.billable_to },
  });
  revalidatePath("/dashboard/caja");
  // El inicio muestra "Cobrado · 30 días" y Resultados el cobrado por reserva:
  // un ingreso cargado a mano (booking_payment / extra_charge / refund) los mueve.
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/resultados");
  return data as CashMovement;
}

// ════════════════════════════════════════════════════════════════════════════
// Registrar gasto rápido — botón del inicio. Egreso de gastos corrientes que
// sale de la cuenta marcada `is_expense_default` (editable en el diálogo).
// ════════════════════════════════════════════════════════════════════════════
const quickExpenseSchema = z.object({
  // account_id opcional: si no viene, se usa la cuenta de gastos corrientes.
  account_id: z.string().uuid().optional().nullable(),
  amount: z.coerce.number().positive("El importe debe ser mayor a 0"),
  category: z
    .enum(["utilities", "supplies", "salary", "tax", "maintenance", "cleaning", "other"])
    .default("supplies"),
  description: z.string().max(300).optional().nullable(),
  occurred_at: z.string().optional(),
  // Opcional: imputar el gasto a un depto. Si `billable_to='owner'` + unidad,
  // el egreso se descuenta en la liquidación del dueño principal de esa unidad.
  unit_id: z.string().uuid().optional().nullable(),
  billable_to: z.enum(["apartcba", "owner"]).default("apartcba"),
  // Administración (088): la etiqueta que eligió la persona. Sin ella, la pone Tex.
  label_id: z.string().uuid().optional().nullable(),
});

export type QuickExpenseInput = z.input<typeof quickExpenseSchema>;

/**
 * Devuelve la cuenta de gastos corrientes de la org (is_expense_default), o null
 * si todavía no se designó ninguna. El botón "Registrar gasto" la pre-selecciona.
 */
export async function getExpenseDefaultAccount(): Promise<CashAccount | null> {
  await requireSession();
  const { organization } = await getCurrentOrg();
  const admin = createAdminClient();
  const { data } = await admin
    .from("cash_accounts")
    .select("*")
    .eq("organization_id", organization.id)
    .eq("is_expense_default", true)
    .eq("active", true)
    .maybeSingle();
  return (data as CashAccount | null) ?? null;
}

export async function registerExpense(input: QuickExpenseInput) {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "cash", "create")) {
    throw new Error("No tenés permiso para registrar gastos.");
  }
  const v = quickExpenseSchema.parse(input);
  const admin = createAdminClient();

  // Resolver cuenta: explícita > cuenta de gastos corrientes de la org.
  let accountId = v.account_id ?? null;
  if (!accountId) {
    const { data: def } = await admin
      .from("cash_accounts")
      .select("id")
      .eq("organization_id", organization.id)
      .eq("is_expense_default", true)
      .eq("active", true)
      .maybeSingle();
    accountId = (def?.id as string | undefined) ?? null;
  }
  if (!accountId) {
    throw new Error(
      "No hay cuenta de gastos corrientes configurada. Elegí una cuenta o marcá una como 'Gastos corrientes' en Caja.",
    );
  }

  const { data: account } = await admin
    .from("cash_accounts")
    .select("id, currency, active, name")
    .eq("id", accountId)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!account) throw new Error("Cuenta de caja no encontrada");
  if (!account.active) throw new Error("La cuenta de caja está inactiva");

  // Imputación: si lo paga el propietario, exigimos depto y resolvemos el dueño
  // principal para que el egreso caiga en su liquidación (scan de egresos→liq.).
  const unitId = v.unit_id ?? null;
  const billableTo = v.billable_to;
  let ownerId: string | null = null;
  if (billableTo === "owner") {
    if (!unitId) {
      throw new Error(
        "Para descontar un gasto al propietario, elegí el depto correspondiente.",
      );
    }
    // Defensa multi-tenant: el depto debe ser de esta org (unit_owners no tiene
    // organization_id, así que validamos la unidad antes de resolver el dueño).
    const { data: unitRow } = await admin
      .from("units")
      .select("id")
      .eq("id", unitId)
      .eq("organization_id", organization.id)
      .maybeSingle();
    if (!unitRow) throw new Error("Depto no encontrado");
    const { data: uOwners } = await admin
      .from("unit_owners")
      .select("owner_id, is_primary, ownership_pct")
      .eq("unit_id", unitId);
    ownerId = pickChargeOwner((uOwners ?? []) as UnitOwnerLite[]);
    if (!ownerId) {
      throw new Error(
        "El depto no tiene propietario cargado: no se puede descontar el gasto a nadie.",
      );
    }
  }

  const chosen = await chosenLabelFor(organization, v.label_id, "out");
  const { data, error } = await admin
    .from("cash_movements")
    .insert({
      organization_id: organization.id,
      account_id: account.id,
      direction: "out",
      amount: v.amount,
      currency: account.currency,
      category: chosen?.cashCategory ?? v.category,
      ...(chosen ? { admin_category_id: chosen.id } : {}),
      unit_id: unitId,
      owner_id: ownerId,
      billable_to: billableTo,
      description: v.description?.trim() || "Gasto corriente",
      occurred_at: v.occurred_at ?? new Date().toISOString(),
      created_by: session.userId,
    })
    .select()
    .single();
  if (error) throw new Error(error.message);
  await labelAfterInsert(organization, (data as CashMovement).id, { userId: session.userId, chosen: Boolean(chosen) });

  revalidatePath("/dashboard/caja");
  revalidatePath(`/dashboard/caja/${account.id}`);
  revalidatePath("/dashboard");
  // Si es gasto del propietario, impacta su liquidación.
  if (billableTo === "owner") revalidatePath("/dashboard/liquidaciones");
  return data as CashMovement;
}

export async function createTransfer(input: {
  from_account_id: string;
  to_account_id: string;
  from_amount: number;
  to_amount: number;
  exchange_rate?: number;
  description?: string;
}) {
  const session = await requireSession();
  const { organization } = await getCurrentOrg();
  const admin = createAdminClient();

  const [{ data: fromAcc }, { data: toAcc }] = await Promise.all([
    admin.from("cash_accounts").select("currency").eq("id", input.from_account_id).maybeSingle(),
    admin.from("cash_accounts").select("currency").eq("id", input.to_account_id).maybeSingle(),
  ]);
  if (!fromAcc || !toAcc) throw new Error("Cuenta no encontrada");

  // Crear los 2 movimientos
  const { data: outMv, error: e1 } = await admin
    .from("cash_movements")
    .insert({
      organization_id: organization.id,
      account_id: input.from_account_id,
      direction: "out",
      amount: input.from_amount,
      currency: fromAcc.currency,
      category: "transfer",
      description: input.description ?? `Transferencia a otra cuenta`,
      created_by: session.userId,
    })
    .select()
    .single();
  if (e1) throw new Error(e1.message);

  const { data: inMv, error: e2 } = await admin
    .from("cash_movements")
    .insert({
      organization_id: organization.id,
      account_id: input.to_account_id,
      direction: "in",
      amount: input.to_amount,
      currency: toAcc.currency,
      category: "transfer",
      description: input.description ?? `Transferencia de otra cuenta`,
      created_by: session.userId,
    })
    .select()
    .single();
  if (e2) throw new Error(e2.message);

  await admin.from("cash_transfers").insert({
    organization_id: organization.id,
    from_movement_id: outMv.id,
    to_movement_id: inMv.id,
    exchange_rate: input.exchange_rate,
  });

  revalidatePath("/dashboard/caja");
}

// ════════════════════════════════════════════════════════════════════════════
// Lecturas para detalle de cuenta
// ════════════════════════════════════════════════════════════════════════════

export async function getAccount(
  accountId: string
): Promise<{ account: CashAccount; balance: number } | null> {
  await requireSession();
  const { organization } = await getCurrentOrg();
  const admin = createAdminClient();
  const [{ data: account, error }, balance] = await Promise.all([
    admin
      .from("cash_accounts")
      .select("*")
      .eq("id", accountId)
      .eq("organization_id", organization.id)
      .maybeSingle(),
    getAccountBalance(accountId),
  ]);
  if (error) throw new Error(error.message);
  if (!account) return null;
  return { account: account as CashAccount, balance };
}

export async function getAccountStats(
  accountId: string,
  range?: { from: string; to: string }
): Promise<AccountStats> {
  await requireSession();
  const { organization } = await getCurrentOrg();
  const admin = createAdminClient();

  const now = new Date();
  const yearStart = new Date(now.getFullYear(), 0, 1).toISOString();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
  const thirtyDaysAgo = new Date(Date.now() - 30 * 86400_000);
  const fromISO = range?.from ?? thirtyDaysAgo.toISOString();
  const toISO = range?.to ?? now.toISOString();

  const [{ data: acc }, ytd, mtd, daily, balance] = await Promise.all([
    admin
      .from("cash_accounts")
      .select("opening_balance")
      .eq("id", accountId)
      .eq("organization_id", organization.id)
      .maybeSingle(),
    admin
      .from("cash_movements")
      .select("direction, amount")
      .eq("account_id", accountId)
      .eq("organization_id", organization.id)
      .gte("occurred_at", yearStart),
    admin
      .from("cash_movements")
      .select("direction, amount")
      .eq("account_id", accountId)
      .eq("organization_id", organization.id)
      .gte("occurred_at", monthStart),
    admin
      .from("v_cash_movements_enriched")
      .select("occurred_at, running_balance")
      .eq("account_id", accountId)
      .eq("organization_id", organization.id)
      .gte("occurred_at", fromISO)
      .lte("occurred_at", toISO)
      .order("occurred_at", { ascending: true }),
    // Saldo total desde el RPC, en paralelo con las lecturas de stats.
    getAccountBalance(accountId),
  ]);

  const opening = Number(acc?.opening_balance ?? 0);

  const sum = (rows: Array<{ direction: string; amount: number }> | null, dir: "in" | "out") =>
    (rows ?? [])
      .filter((r) => r.direction === dir)
      .reduce((s, r) => s + Number(r.amount), 0);

  // Construimos serie diaria: agrupamos el último running_balance de cada día
  const dailyMap = new Map<string, number>();
  for (const r of (daily.data as Array<{ occurred_at: string; running_balance: number | null }> | null) ?? []) {
    if (r.running_balance === null) continue;
    const day = r.occurred_at.slice(0, 10);
    dailyMap.set(day, Number(r.running_balance));
  }
  const daily_balance: Array<{ date: string; balance: number }> = [];
  let lastBalance = opening;
  // Generar 30 puntos contiguos para sparkline visual estable
  for (let i = 30; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
    if (dailyMap.has(d)) lastBalance = dailyMap.get(d)!;
    daily_balance.push({ date: d, balance: lastBalance });
  }

  return {
    balance,
    mtd_in: sum(mtd.data, "in"),
    mtd_out: sum(mtd.data, "out"),
    ytd_in: sum(ytd.data, "in"),
    ytd_out: sum(ytd.data, "out"),
    daily_balance,
  };
}

export async function listAccountMovements(filters: ListMovementsFilters): Promise<{
  rows: CashMovementListRow[];
  total: number;
  /** Entradas/salidas de TODO lo filtrado (no sólo de la página visible). */
  totals: CashTotals;
}> {
  await requireSession();
  const { organization } = await getCurrentOrg();
  const admin = createAdminClient();
  const page = filters.page ?? 0;
  const pageSize = filters.pageSize ?? 50;
  const from = page * pageSize;
  const to = from + pageSize - 1;

  // Misma vista que el buscador del tablero: el saldo corrido se calcula sobre
  // la cuenta entera ANTES de filtrar (la ventana sólo recibe el filtro por
  // cuenta/org), así cada fila muestra el saldo real aunque se busque.
  const f: CashListFilters = {
    accountId: filters.accountId,
    fromDate: filters.fromDate,
    toDate: filters.toDate,
    category: filters.category,
    direction: filters.direction,
    billableTo: filters.billableTo,
    tokens: parseCashSearch(filters.search),
  };

  const [{ data, error, count }, totals] = await Promise.all([
    cashMovementsQuery(admin, organization.id, CASH_LIST_COLUMNS, f, { count: "exact" })
      .order("occurred_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to),
    sumCashTotals(admin, organization.id, f),
  ]);
  if (error) throw new Error(error.message);

  const rows = ((data ?? []) as unknown as CashListViewRow[]).map(toCashListRow);
  return { rows, total: count ?? rows.length, totals };
}

export async function getMovementDetail(movementId: string): Promise<MovementDetail | null> {
  await requireSession();
  const { organization } = await getCurrentOrg();
  const admin = createAdminClient();

  const { data: m, error } = await admin
    .from("cash_movements")
    .select(
      `*,
       account:cash_accounts(id, name, currency, type, color),
       unit:units(id, code, name),
       owner:owners(id, full_name)`
    )
    .eq("id", movementId)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!m) return null;

  const movement = m as unknown as EnrichedMovement;

  // Creador: lo disparamos YA, en paralelo con la resolución de vínculos
  // (no agrega un round-trip secuencial al final).
  const createdByPromise: PromiseLike<string | null> = movement.created_by
    ? admin
        .from("user_profiles")
        .select("full_name")
        .eq("user_id", movement.created_by)
        .maybeSingle()
        .then(({ data }) => (data?.full_name as string | undefined) ?? null)
    : Promise.resolve(null);

  let linked_booking: LinkedBookingPreview | null = null;
  let linked_schedule: LinkedSchedulePreview | null = null;
  let linked_transfer: LinkedTransferPreview | null = null;
  let linked_settlement: LinkedSettlementPreview | null = null;

  // Booking preview (directo o vía schedule)
  let bookingId: string | null = null;
  if (movement.ref_type === "booking" && movement.ref_id) {
    bookingId = movement.ref_id;
  } else if (movement.ref_type === "payment_schedule" && movement.ref_id) {
    const { data: sch } = await admin
      .from("booking_payment_schedule")
      .select("id, booking_id, sequence_number, total_count, due_date, expected_amount, paid_amount, currency, status")
      .eq("id", movement.ref_id)
      .eq("organization_id", organization.id)
      .maybeSingle();
    if (sch) {
      linked_schedule = {
        id: sch.id,
        booking_id: sch.booking_id,
        sequence_number: sch.sequence_number,
        total_count: sch.total_count,
        due_date: sch.due_date,
        expected_amount: Number(sch.expected_amount),
        paid_amount: Number(sch.paid_amount),
        currency: sch.currency,
        status: sch.status,
      };
      bookingId = sch.booking_id;
    }
  }

  if (bookingId) {
    const { data: bk } = await admin
      .from("bookings")
      .select(
        "id, unit_id, check_in_date, check_out_date, total_amount, paid_amount, currency, status, unit:units(code), guest:guests(full_name)"
      )
      .eq("id", bookingId)
      .eq("organization_id", organization.id)
      .maybeSingle();
    if (bk) {
      const u = bk.unit as unknown as { code: string } | null;
      const g = bk.guest as unknown as { full_name: string } | null;
      linked_booking = {
        id: bk.id,
        unit_id: bk.unit_id,
        unit_code: u?.code ?? null,
        check_in_date: bk.check_in_date,
        check_out_date: bk.check_out_date,
        total_amount: Number(bk.total_amount),
        paid_amount: Number(bk.paid_amount),
        currency: bk.currency,
        status: bk.status,
        guest_name: g?.full_name ?? null,
      };
    }
  }

  // Transfer pair
  if (movement.category === "transfer") {
    const { data: pair } = await admin
      .from("cash_transfers")
      .select("id, from_movement_id, to_movement_id, exchange_rate, fee")
      .or(`from_movement_id.eq.${movementId},to_movement_id.eq.${movementId}`)
      .eq("organization_id", organization.id)
      .maybeSingle();
    if (pair) {
      const siblingId = pair.from_movement_id === movementId ? pair.to_movement_id : pair.from_movement_id;
      const { data: sib } = await admin
        .from("cash_movements")
        .select("id, account_id, direction, amount, currency, account:cash_accounts(name)")
        .eq("id", siblingId)
        .eq("organization_id", organization.id)
        .maybeSingle();
      const sa = sib?.account as unknown as { name: string } | null;
      linked_transfer = {
        id: pair.id,
        exchange_rate: pair.exchange_rate ? Number(pair.exchange_rate) : null,
        fee: pair.fee ? Number(pair.fee) : null,
        sibling: sib
          ? {
              movement_id: sib.id,
              account_id: sib.account_id,
              account_name: sa?.name ?? "—",
              direction: sib.direction as MovementDirection,
              amount: Number(sib.amount),
              currency: sib.currency,
            }
          : null,
      };
    }
  }

  // Settlement vinculado: por paid_movement_id (movimiento principal) o, para
  // los egresos de un pago dividido / ajustes, por ref_id.
  if (movement.category === "owner_settlement") {
    type LinkedSt = {
      id: string;
      status: string;
      period_year: number;
      period_month: number;
      owner_id: string;
      owner: { full_name: string } | null;
    };
    const linkByRef =
      (movement.ref_type === "settlement_payment" ||
        movement.ref_type === "settlement_adjustment") &&
      movement.ref_id;
    let st: LinkedSt | null = null;
    const { data: byPaid } = await admin
      .from("owner_settlements")
      .select("id, status, period_year, period_month, owner_id, owner:owners(full_name)")
      .eq("paid_movement_id", movementId)
      .eq("organization_id", organization.id)
      .maybeSingle();
    st = (byPaid as unknown as LinkedSt | null) ?? null;
    if (!st && linkByRef) {
      const { data: byRef } = await admin
        .from("owner_settlements")
        .select("id, status, period_year, period_month, owner_id, owner:owners(full_name)")
        .eq("id", movement.ref_id as string)
        .eq("organization_id", organization.id)
        .maybeSingle();
      st = (byRef as unknown as LinkedSt | null) ?? null;
    }
    if (st) {
      const o = st.owner as unknown as { full_name: string } | null;
      linked_settlement = {
        id: st.id,
        status: st.status,
        period_year: st.period_year,
        period_month: st.period_month,
        owner_id: st.owner_id,
        owner_name: o?.full_name ?? null,
        is_locked: ["pagada", "enviada", "revisada"].includes(st.status),
      };
    }
  }

  const linked_rental = isRentalRefType(movement.ref_type) && movement.ref_id
    ? await loadLinkedRental(admin, organization.id, movement.ref_type as string, movement.ref_id as string)
    : null;

  const created_by_name = await createdByPromise;

  return {
    ...movement,
    amount: Number(movement.amount),
    created_by_name,
    linked_booking,
    linked_schedule,
    linked_transfer,
    linked_settlement,
    linked_rental,
  };
}

async function loadLinkedRental(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
  refType: string,
  refId: string,
): Promise<LinkedRentalPreview | null> {
  if (refType === "rental_payment") {
    const { data } = await admin
      .from("rental_payments")
      .select("receipt_number, voided_at, contract:rental_contracts(id, number, property:rental_properties(street, street_number, floor, apartment))")
      .eq("id", refId)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (!data) return null;
    const c = data.contract as unknown as { id: string; number: number; property: { street: string; street_number: string | null; floor: string | null; apartment: string | null } | null } | null;
    const p = c?.property;
    const address = p ? [p.street, p.street_number].filter(Boolean).join(" ") + (p.floor || p.apartment ? ` · ${[p.floor ? `${p.floor}°` : null, p.apartment].filter(Boolean).join("")}` : "") : null;
    return {
      kind: "cobro",
      title: `Cobro de alquiler · recibo ${String(data.receipt_number ?? "").padStart(6, "0")}`,
      subtitle: [c ? `Contrato C-${String(c.number).padStart(4, "0")}` : null, address].filter(Boolean).join(" · ") || null,
      href: c ? `/dashboard/alquileres/contratos/${c.id}?tab=cuenta` : "/dashboard/alquileres/cobranzas",
    };
  }
  if (refType === "rental_statement_payment") {
    const { data } = await admin
      .from("rental_owner_statements")
      .select("id, number, owner:owners(full_name)")
      .eq("id", refId)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (!data) return null;
    const o = data.owner as unknown as { full_name: string } | null;
    return {
      kind: "rendicion",
      title: `Rendición N° ${String(data.number).padStart(4, "0")}`,
      subtitle: o?.full_name ?? null,
      href: `/dashboard/alquileres/rendiciones/${data.id}`,
    };
  }
  if (refType === "rental_expense") {
    const { data } = await admin
      .from("rental_expenses")
      .select("description, property_id, contract_id")
      .eq("id", refId)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (!data) return null;
    return {
      kind: "gasto",
      title: `Gasto de alquiler: ${data.description}`,
      subtitle: null,
      href: data.contract_id ? `/dashboard/alquileres/contratos/${data.contract_id}?tab=gastos` : `/dashboard/alquileres/propiedades/${data.property_id}`,
    };
  }
  if (refType === "rental_deposit_return" || refType === "rental_deposit_received") {
    // Depósito en garantía (068h): ref_id es el contrato. Se deshace desde su ficha.
    const { data } = await admin
      .from("rental_contracts")
      .select("id, number, property:rental_properties(street, street_number, floor, apartment)")
      .eq("id", refId)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (!data) return null;
    const p = data.property as unknown as { street: string; street_number: string | null; floor: string | null; apartment: string | null } | null;
    const address = p ? [p.street, p.street_number].filter(Boolean).join(" ") + (p.floor || p.apartment ? ` · ${[p.floor ? `${p.floor}°` : null, p.apartment].filter(Boolean).join("")}` : "") : null;
    return {
      kind: "deposito",
      title: refType === "rental_deposit_return" ? "Devolución del depósito en garantía" : "Depósito en garantía cobrado",
      subtitle: [`Contrato C-${String(data.number).padStart(4, "0")}`, address].filter(Boolean).join(" · ") || null,
      href: `/dashboard/alquileres/contratos/${data.id}`,
    };
  }
  return null;
}

// Lista los movements asociados a una booking (directos + por sus cuotas).
// Reutilizado por la pestaña Pagos en /dashboard/reservas/[id].
export async function listMovementsForBooking(bookingId: string): Promise<EnrichedMovement[]> {
  await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!can(role, "cash", "view") && !can(role, "payments", "view")) {
    return [];
  }
  const admin = createAdminClient();

  const { data: schedules } = await admin
    .from("booking_payment_schedule")
    .select("id")
    .eq("booking_id", bookingId)
    .eq("organization_id", organization.id);
  const scheduleIds = (schedules ?? []).map((s) => s.id);

  const orFilter = scheduleIds.length
    ? `and(ref_type.eq.booking,ref_id.eq.${bookingId}),and(ref_type.eq.payment_schedule,ref_id.in.(${scheduleIds.join(",")}))`
    : `and(ref_type.eq.booking,ref_id.eq.${bookingId})`;

  const { data, error } = await admin
    .from("cash_movements")
    .select(
      `*, account:cash_accounts(id, name, currency, type, color), unit:units(id, code, name), owner:owners(id, full_name)`
    )
    .eq("organization_id", organization.id)
    .or(orFilter)
    .order("occurred_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data as EnrichedMovement[]) ?? [];
}

// ════════════════════════════════════════════════════════════════════════════
// Mutaciones — preview / update / delete
// ════════════════════════════════════════════════════════════════════════════

const updateMovementSchema = z.object({
  id: z.string().uuid(),
  account_id: z.string().uuid(),
  direction: z.enum(["in", "out"]),
  amount: z.coerce.number().positive(),
  category: z.enum([
    "booking_payment", "maintenance", "cleaning", "owner_settlement", "transfer",
    "adjustment", "salary", "utilities", "tax", "supplies", "commission", "refund", "other", "extra_charge",
  ]),
  unit_id: z.string().uuid().optional().nullable(),
  owner_id: z.string().uuid().optional().nullable(),
  description: z.string().optional().nullable(),
  occurred_at: z.string().optional(),
  billable_to: z.enum(["apartcba", "owner", "guest"]).default("apartcba"),
  // Nombre del administrador que hace el cambio (audit trail informativo).
  // Se exige en updateMovement/deleteMovement; previewMovementUpdate puede ignorarlo.
  actor_name: z.string().min(2, "Indicá quién está haciendo el cambio").max(120).optional(),
});

export type UpdateMovementInput = z.infer<typeof updateMovementSchema>;

const previewSchema = updateMovementSchema.extend({
  is_delete: z.boolean().default(false),
  force_transfer: z.boolean().default(false),
});

// Helper para revalidación centralizada después de cualquier mutación.
function pathsForMovementMutation(opts: {
  accountId: string;
  newAccountId?: string;
  bookingId?: string;
  settlementId?: string;
}) {
  const paths = [
    "/dashboard/caja",
    `/dashboard/caja/${opts.accountId}`,
    "/dashboard/reservas",
    "/dashboard/unidades/kanban",
    "/dashboard/unidades/calendario/mensual",
    "/dashboard/alertas",
    "/dashboard",
    // Editar/borrar un cobro mueve paid_amount por RPC: es el "cobrado" y
    // "faltan" de Resultados, y el "Cobrado · 30 días" del inicio.
    "/dashboard/resultados",
  ];
  if (opts.newAccountId && opts.newAccountId !== opts.accountId) {
    paths.push(`/dashboard/caja/${opts.newAccountId}`);
  }
  if (opts.bookingId) paths.push(`/dashboard/reservas/${opts.bookingId}`);
  if (opts.settlementId) {
    paths.push("/dashboard/liquidaciones");
    paths.push(`/dashboard/liquidaciones/${opts.settlementId}`);
  }
  return paths;
}

// Verifica permisos compuestos: cash + (payments si hay link a booking/schedule) + (settlements si owner_settlement)
async function assertCanMutateMovement(movementId: string, action: "update" | "delete") {
  const { role } = await getCurrentOrg();
  const admin = createAdminClient();
  const { data: m } = await admin
    .from("cash_movements")
    .select("ref_type, category")
    .eq("id", movementId)
    .maybeSingle();
  const refType = m?.ref_type ?? null;
  const category = (m?.category ?? null) as MovementCategory | null;

  if (!can(role, "cash", action)) {
    throw new Error("No tenés permiso para modificar movimientos de caja.");
  }
  if (isRentalRefType(refType)) {
    // Cobros, rendiciones y gastos de Alquileres: se anulan desde el módulo
    // (revierte imputaciones, recibos y rendiciones). La UI ya no ofrece el botón.
    throw new Error("Este movimiento lo maneja Alquileres: anulalo desde el contrato, la rendición o el gasto.");
  }
  if (refType === "booking" || refType === "payment_schedule") {
    // payments requiere doble check (recepcion puede crear pero no editar)
    if (!can(role, "payments", action)) {
      throw new Error("No tenés permiso para modificar pagos de reservas.");
    }
  }
  if (category === "owner_settlement") {
    if (!can(role, "settlements", action)) {
      throw new Error("No tenés permiso para modificar liquidaciones.");
    }
  }
}

export async function previewMovementUpdate(
  input: z.input<typeof previewSchema>
): Promise<PreviewResult> {
  await requireSession();
  const { organization } = await getCurrentOrg();
  const validated = previewSchema.parse(input);
  const admin = createAdminClient();

  // Defensa: el movement debe pertenecer a la org
  const { data: own } = await admin
    .from("cash_movements")
    .select("id")
    .eq("id", validated.id)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!own) throw new Error("Movimiento no encontrado");

  const { data, error } = await admin.rpc("preview_cash_movement_change", {
    p_movement_id: validated.id,
    p_account_id: validated.account_id,
    p_direction: validated.direction,
    p_amount: validated.amount,
    p_category: validated.category,
    p_occurred_at: validated.occurred_at ?? new Date().toISOString(),
    p_delete: validated.is_delete,
    p_force_transfer: validated.force_transfer,
  });
  if (error) throw new Error(error.message);
  const result = data as PreviewResult;
  return result;
}

export async function updateMovement(input: UpdateMovementInput): Promise<MutationResult> {
  const session = await requireSession();
  const { organization } = await getCurrentOrg();
  const validated = updateMovementSchema.parse(input);
  // El autor se detecta del usuario logueado; no se confía en el cliente.
  const actorName =
    session.profile.full_name?.trim() || session.email || "Usuario";
  await assertCanMutateMovement(validated.id, "update");
  const admin = createAdminClient();

  // Defensa: org scoping
  const { data: existing } = await admin
    .from("cash_movements")
    .select("id, account_id, ref_type, ref_id, category")
    .eq("id", validated.id)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!existing) throw new Error("Movimiento no encontrado");

  const { data, error } = await admin.rpc("update_cash_movement", {
    p_movement_id: validated.id,
    p_account_id: validated.account_id,
    p_direction: validated.direction,
    p_amount: validated.amount,
    p_category: validated.category,
    p_unit_id: validated.unit_id ?? null,
    p_owner_id: validated.owner_id ?? null,
    p_description: validated.description ?? null,
    p_occurred_at: validated.occurred_at ?? new Date().toISOString(),
    p_billable_to: validated.billable_to,
    p_actor_user_id: session.userId,
    p_actor_name: actorName,
  });
  if (error) {
    // Errores conocidos del RPC vienen con mensajes en español del RAISE EXCEPTION
    const msg = mapRpcErrorToSpanish(error.message);
    throw new Error(msg);
  }
  const result = data as MutationResult;

  const settlementId = await maybeFindSettlementId(validated.id, existing.category as MovementCategory);
  for (const p of pathsForMovementMutation({
    accountId: existing.account_id,
    newAccountId: validated.account_id,
    bookingId: result.affected?.booking_id,
    settlementId: settlementId ?? undefined,
  })) {
    revalidatePath(p);
  }
  return result;
}

export async function deleteMovement(input: {
  id: string;
  force_transfer?: boolean;
}): Promise<MutationResult> {
  const session = await requireSession();
  const { organization } = await getCurrentOrg();
  const id = z.string().uuid().parse(input.id);
  // El autor se detecta del usuario logueado; no se confía en el cliente.
  const actorName =
    session.profile.full_name?.trim() || session.email || "Usuario";
  await assertCanMutateMovement(id, "delete");
  const admin = createAdminClient();

  const { data: existing } = await admin
    .from("cash_movements")
    .select("id, account_id, category")
    .eq("id", id)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!existing) throw new Error("Movimiento no encontrado");

  const { data, error } = await admin.rpc("delete_cash_movement", {
    p_movement_id: id,
    p_force_transfer: input.force_transfer ?? false,
    p_actor_user_id: session.userId,
    p_actor_name: actorName,
  });
  if (error) {
    const msg = mapRpcErrorToSpanish(error.message);
    throw new Error(msg);
  }
  const result = data as MutationResult;

  const settlementId = await maybeFindSettlementId(id, existing.category as MovementCategory);
  for (const p of pathsForMovementMutation({
    accountId: existing.account_id,
    bookingId: result.affected?.booking_id,
    settlementId: settlementId ?? undefined,
  })) {
    revalidatePath(p);
  }
  return result;
}

async function maybeFindSettlementId(
  movementId: string,
  category: MovementCategory
): Promise<string | null> {
  if (category !== "owner_settlement") return null;
  const admin = createAdminClient();
  const { data } = await admin
    .from("owner_settlements")
    .select("id")
    .eq("paid_movement_id", movementId)
    .maybeSingle();
  return (data?.id as string) ?? null;
}

// ════════════════════════════════════════════════════════════════════════════
// Auditoría — historial informativo de quién cambió qué
// ════════════════════════════════════════════════════════════════════════════

export async function listMovementAudit(movementId: string): Promise<CashMovementAuditEntry[]> {
  await requireSession();
  const { organization } = await getCurrentOrg();
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("cash_movement_audit")
    .select("id, movement_id, action, actor_user_id, actor_name, changes, side_effects, occurred_at")
    .eq("organization_id", organization.id)
    .eq("movement_id", movementId)
    .order("occurred_at", { ascending: false })
    .limit(20);
  if (error) throw new Error(error.message);
  return (data ?? []) as CashMovementAuditEntry[];
}

// Última entrada de auditoría por movimiento — eficiente para mostrar en la lista
// del detalle de cuenta sin un N+1.
export async function listLatestAuditByAccount(
  accountId: string,
  movementIds: string[]
): Promise<Record<string, CashMovementAuditEntry>> {
  if (movementIds.length === 0) return {};
  await requireSession();
  const { organization } = await getCurrentOrg();
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("cash_movement_audit")
    .select("id, movement_id, action, actor_user_id, actor_name, changes, side_effects, occurred_at")
    .eq("organization_id", organization.id)
    .in("movement_id", movementIds)
    .order("occurred_at", { ascending: false });
  if (error) throw new Error(error.message);
  const map: Record<string, CashMovementAuditEntry> = {};
  for (const row of (data ?? []) as CashMovementAuditEntry[]) {
    if (row.movement_id && !map[row.movement_id]) map[row.movement_id] = row;
  }
  // accountId queda como parámetro para futura optimización si se filtra por cuenta
  void accountId;
  return map;
}

// ════════════════════════════════════════════════════════════════════════════
// Exportación de movimientos
// ════════════════════════════════════════════════════════════════════════════

const EXPORT_CAP = 50000;

const exportFiltersSchema = z.object({
  fromDate: z.string().min(1, "Fecha inicial requerida"),
  toDate: z.string().min(1, "Fecha final requerida"),
  accountIds: z.array(z.string().uuid()).optional(),
  categories: z
    .array(
      z.enum([
        "booking_payment", "maintenance", "cleaning", "owner_settlement", "transfer",
        "adjustment", "salary", "utilities", "tax", "supplies", "commission", "refund", "other", "extra_charge",
        "rent_collection", "rent_owner_payout", "security_deposit", "agency_fee",
      ])
    )
    .optional(),
  direction: z.enum(["in", "out", "all"]).default("all"),
  billableTo: z.enum(["apartcba", "owner", "guest", "all"]).default("all"),
});

export type ExportMovementsFilters = z.input<typeof exportFiltersSchema>;

export type ExportMovementRow = {
  id: string;
  occurred_at: string;
  account_id: string;
  account_name: string;
  currency: string;
  direction: MovementDirection;
  category: MovementCategory;
  amount: number;
  unit_code: string | null;
  unit_name: string | null;
  owner_name: string | null;
  description: string | null;
  billable_to: "apartcba" | "owner" | "guest";
  created_by_name: string | null;
  running_balance: number | null;
};

export async function exportMovements(input: ExportMovementsFilters): Promise<ExportMovementRow[]> {
  await requireSession();
  const { organization } = await getCurrentOrg();
  const validated = exportFiltersSchema.parse(input);
  const admin = createAdminClient();

  let q = admin
    .from("v_cash_movements_enriched")
    .select(
      `id, occurred_at, account_id, account_name, currency, direction, category, amount, unit_id, owner_id, description, billable_to, created_by, running_balance`
    )
    .eq("organization_id", organization.id)
    .gte("occurred_at", validated.fromDate)
    .lte("occurred_at", validated.toDate);

  if (validated.accountIds?.length) q = q.in("account_id", validated.accountIds);
  if (validated.categories?.length) q = q.in("category", validated.categories);
  if (validated.direction !== "all") q = q.eq("direction", validated.direction);
  if (validated.billableTo !== "all") q = q.eq("billable_to", validated.billableTo);

  const { data, error } = await q
    .order("occurred_at", { ascending: true })
    .order("created_at", { ascending: true })
    .limit(EXPORT_CAP + 1);
  if (error) throw new Error(error.message);

  if ((data?.length ?? 0) > EXPORT_CAP) {
    throw new Error(
      `La exportación excede el límite de ${EXPORT_CAP.toLocaleString("es-AR")} movimientos. Reducí el rango de fechas o ajustá los filtros.`
    );
  }

  const rows = (data ?? []) as Array<{
    id: string;
    occurred_at: string;
    account_id: string;
    account_name: string;
    currency: string;
    direction: MovementDirection;
    category: MovementCategory;
    amount: number;
    unit_id: string | null;
    owner_id: string | null;
    description: string | null;
    billable_to: "apartcba" | "owner" | "guest";
    created_by: string | null;
    running_balance: number | null;
  }>;

  if (rows.length === 0) return [];

  const unitIds = Array.from(new Set(rows.map((r) => r.unit_id).filter(Boolean) as string[]));
  const ownerIds = Array.from(new Set(rows.map((r) => r.owner_id).filter(Boolean) as string[]));
  const userIds = Array.from(new Set(rows.map((r) => r.created_by).filter(Boolean) as string[]));

  const [{ data: units }, { data: owners }, { data: profiles }] = await Promise.all([
    unitIds.length
      ? admin
          .from("units")
          .select("id, code, name")
          .in("id", unitIds)
          .eq("organization_id", organization.id)
      : Promise.resolve({ data: [] as Array<{ id: string; code: string; name: string }> }),
    ownerIds.length
      ? admin
          .from("owners")
          .select("id, full_name")
          .in("id", ownerIds)
          .eq("organization_id", organization.id)
      : Promise.resolve({ data: [] as Array<{ id: string; full_name: string }> }),
    userIds.length
      ? admin.from("user_profiles").select("user_id, full_name").in("user_id", userIds)
      : Promise.resolve({ data: [] as Array<{ user_id: string; full_name: string }> }),
  ]);

  const unitMap = new Map((units ?? []).map((u) => [u.id, u]));
  const ownerMap = new Map((owners ?? []).map((o) => [o.id, o.full_name]));
  const userMap = new Map((profiles ?? []).map((p) => [p.user_id, p.full_name]));

  return rows.map((r) => {
    const u = r.unit_id ? unitMap.get(r.unit_id) ?? null : null;
    return {
      id: r.id,
      occurred_at: r.occurred_at,
      account_id: r.account_id,
      account_name: r.account_name,
      currency: r.currency,
      direction: r.direction,
      category: r.category,
      amount: Number(r.amount),
      unit_code: u?.code ?? null,
      unit_name: u?.name ?? null,
      owner_name: r.owner_id ? ownerMap.get(r.owner_id) ?? null : null,
      description: r.description,
      billable_to: r.billable_to,
      created_by_name: r.created_by ? userMap.get(r.created_by) ?? null : null,
      running_balance: r.running_balance === null ? null : Number(r.running_balance),
    };
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Comprobante de pago — datos para PDF
// ════════════════════════════════════════════════════════════════════════════

export type PaymentReceiptData = {
  receipt_number: string;
  issued_at: string;
  organization: {
    id: string;
    name: string;
    legal_name: string | null;
    tax_id: string | null;
    logo_url: string | null;
    primary_color: string | null;
  };
  movement: {
    id: string;
    amount: number;
    currency: string;
    direction: MovementDirection;
    category: MovementCategory;
    occurred_at: string;
    description: string | null;
    billable_to: "apartcba" | "owner" | "guest";
  };
  account: { id: string; name: string; type: string } | null;
  unit: { id: string; code: string; name: string; address: string | null } | null;
  payer: {
    kind: "guest" | "owner" | "organization";
    name: string;
    document: string | null;
    email: string | null;
    phone: string | null;
  };
  booking: {
    id: string;
    check_in_date: string;
    check_out_date: string;
    nights: number;
    total_amount: number;
    paid_amount: number;
    currency: string;
    guests_count: number;
  } | null;
  schedule: {
    sequence_number: number;
    total_count: number;
    expected_amount: number;
    due_date: string;
  } | null;
  issued_by_name: string | null;
};

export async function getPaymentReceiptData(
  movementId: string
): Promise<PaymentReceiptData> {
  const session = await requireSession();
  const { organization } = await getCurrentOrg();
  const admin = createAdminClient();

  const { data: m, error } = await admin
    .from("cash_movements")
    .select(
      `id, amount, currency, direction, category, occurred_at, description,
       billable_to, ref_type, ref_id, unit_id, owner_id, created_by,
       account:cash_accounts(id, name, type),
       unit:units(id, code, name, address),
       owner:owners(id, full_name, email, phone, document_number, document_type)`
    )
    .eq("id", movementId)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!m) throw new Error("Movimiento no encontrado");
  // Los movimientos de Alquileres tienen su comprobante en el módulo (recibo del
  // cobro con el inquilino como pagador y la numeración oficial, o la
  // rendición). Éste nombraría al propietario como pagador —el cobro se asienta
  // billable_to='owner'— y le daría otro número al mismo pago. La UI no ofrece
  // el botón: si se llega acá es un bug, por eso se lanza.
  if (isRentalRefType(m.ref_type)) throw new Error("El comprobante de este movimiento se descarga desde Alquileres.");

  const acc = m.account as unknown as { id: string; name: string; type: string } | null;
  const unitRaw = m.unit as unknown as
    | { id: string; code: string; name: string; address: string | null }
    | null;
  const ownerRaw = m.owner as unknown as
    | {
        id: string;
        full_name: string;
        email: string | null;
        phone: string | null;
        document_number: string | null;
        document_type: string | null;
      }
    | null;

  // Resolver booking + schedule + huésped
  let bookingId: string | null = null;
  let schedule: PaymentReceiptData["schedule"] = null;

  if (m.ref_type === "booking" && m.ref_id) {
    bookingId = m.ref_id;
  } else if (m.ref_type === "payment_schedule" && m.ref_id) {
    const { data: sch } = await admin
      .from("booking_payment_schedule")
      .select("booking_id, sequence_number, total_count, expected_amount, due_date")
      .eq("id", m.ref_id)
      .eq("organization_id", organization.id)
      .maybeSingle();
    if (sch) {
      bookingId = sch.booking_id;
      schedule = {
        sequence_number: sch.sequence_number,
        total_count: sch.total_count,
        expected_amount: Number(sch.expected_amount),
        due_date: sch.due_date,
      };
    }
  }

  let booking: PaymentReceiptData["booking"] = null;
  let guest:
    | {
        full_name: string;
        document_number: string | null;
        document_type: string | null;
        email: string | null;
        phone: string | null;
      }
    | null = null;
  let bookingUnit: PaymentReceiptData["unit"] = unitRaw;

  if (bookingId) {
    const { data: bk } = await admin
      .from("bookings")
      .select(
        `id, check_in_date, check_out_date, total_amount, paid_amount, currency,
         guests_count, unit_id,
         guest:guests(full_name, document_number, document_type, email, phone),
         unit:units(id, code, name, address)`
      )
      .eq("id", bookingId)
      .eq("organization_id", organization.id)
      .maybeSingle();
    if (bk) {
      const g = bk.guest as unknown as {
        full_name: string;
        document_number: string | null;
        document_type: string | null;
        email: string | null;
        phone: string | null;
      } | null;
      const u = bk.unit as unknown as
        | { id: string; code: string; name: string; address: string | null }
        | null;
      const ci = new Date(bk.check_in_date);
      const co = new Date(bk.check_out_date);
      const nights = Math.max(
        1,
        Math.round((co.getTime() - ci.getTime()) / 86400000)
      );
      booking = {
        id: bk.id,
        check_in_date: bk.check_in_date,
        check_out_date: bk.check_out_date,
        nights,
        total_amount: Number(bk.total_amount),
        paid_amount: Number(bk.paid_amount),
        currency: bk.currency,
        guests_count: bk.guests_count,
      };
      guest = g;
      if (u) bookingUnit = u;
    }
  }

  // Resolver pagador
  let payer: PaymentReceiptData["payer"];
  if (guest && (m.billable_to === "guest" || bookingId)) {
    payer = {
      kind: "guest",
      name: guest.full_name,
      document: guest.document_number
        ? `${guest.document_type ?? "Doc"} ${guest.document_number}`
        : null,
      email: guest.email,
      phone: guest.phone,
    };
  } else if (ownerRaw && m.billable_to === "owner") {
    payer = {
      kind: "owner",
      name: ownerRaw.full_name,
      document: ownerRaw.document_number
        ? `${ownerRaw.document_type ?? "Doc"} ${ownerRaw.document_number}`
        : null,
      email: ownerRaw.email,
      phone: ownerRaw.phone,
    };
  } else {
    payer = {
      kind: "organization",
      name: organization.name,
      document: organization.tax_id,
      email: null,
      phone: null,
    };
  }

  // Issued by: usuario que descarga el comprobante (sesión actual), no quien creó el movimiento
  const issuedByName: string | null = session.profile.full_name ?? null;

  // Numero de comprobante: REC-YYYYMM-XXXXXX (deterministico, basado en id)
  const issuedAt = new Date();
  const yyyy = issuedAt.getFullYear();
  const mm = String(issuedAt.getMonth() + 1).padStart(2, "0");
  const shortId = m.id.replace(/-/g, "").slice(0, 6).toUpperCase();
  const receiptNumber = `REC-${yyyy}${mm}-${shortId}`;

  return {
    receipt_number: receiptNumber,
    issued_at: issuedAt.toISOString(),
    organization: {
      id: organization.id,
      name: organization.name,
      legal_name: organization.legal_name,
      tax_id: organization.tax_id,
      logo_url: organization.logo_url,
      primary_color: organization.primary_color,
    },
    movement: {
      id: m.id,
      amount: Number(m.amount),
      currency: m.currency,
      direction: m.direction as MovementDirection,
      category: m.category as MovementCategory,
      occurred_at: m.occurred_at,
      description: m.description,
      billable_to: m.billable_to as "apartcba" | "owner" | "guest",
    },
    account: acc,
    unit: bookingUnit,
    payer,
    booking,
    schedule,
    issued_by_name: issuedByName,
  };
}

function mapRpcErrorToSpanish(raw: string): string {
  if (raw.includes("TRANSFER_REQUIRES_CONFIRM"))
    return "Esta es una transferencia: confirmá que querés eliminar ambos movimientos.";
  // Antes decía "Anulá la liquidación primero", y una pagada no se puede
  // anular: la salida es «Anular el pago» desde la liquidación (migración 069).
  if (raw.includes("SETTLEMENT_LOCKED")) return settlementLockedMessage(raw);
  if (raw.includes("Currency mismatch"))
    return "La cuenta destino tiene otra moneda: no se puede reasignar.";
  if (raw.includes("La cuenta destino está inactiva"))
    return "La cuenta destino está inactiva.";
  if (raw.includes("Una cuota debe permanecer"))
    return "Una cuota es siempre cobro entrante: no puede cambiarse a egreso.";
  if (raw.includes("transferencia"))
    return "No se puede cambiar la categoría de una transferencia.";
  return raw;
}
