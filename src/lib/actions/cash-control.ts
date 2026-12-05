"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { getCurrentOrg } from "./org";
import { requireSession } from "./auth";
import { registerSettlementPayment } from "./settlements";
import { can } from "@/lib/permissions";
import { getOwnerScope } from "@/lib/auth/owner-scope";
import { DEFAULT_ORG_TIMEZONE, todayYmdInTz, zonedTimeToUtc } from "@/lib/dates";
import { formatPeriod } from "@/lib/settlements/labels";
import { settlementNotesOn, type SettlementNote } from "@/lib/settlements/notes";
import { loadSettlementNotes } from "@/lib/settlements/notes-server";
import { compactDenominations, countTone, debtState, type DebtDirection, type DebtPartyKind, type DebtStatus } from "@/lib/cash/control";
import type { CashAccount } from "@/lib/types/database";

/**
 * Control de Caja (migración 085): el punto de partida de cada cuenta, los
 * arqueos y las deudas. Caja sigue siendo el libro: un ajuste de arqueo, un
 * cobro o un pago de deuda son `cash_movements`, y los saldos los calcula
 * siempre `get_account_balances` (que respeta el punto de partida).
 *
 * Los errores que tiene que leer una persona se DEVUELVEN (`{ok:false}`): en
 * producción Next pisa el mensaje de cualquier throw.
 */

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

const CONTROL_PATHS = ["/dashboard/caja", "/dashboard/caja/arqueo", "/dashboard/caja/deudas", "/dashboard"];
function revalidateControl(extra: string[] = []) {
  for (const p of [...CONTROL_PATHS, ...extra]) revalidatePath(p);
}

async function context() {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  return {
    session,
    organization,
    role,
    admin: createAdminClient(),
    tz: organization.timezone || DEFAULT_ORG_TIMEZONE,
    // Arqueo y Deudas van con el módulo Administración: se prenden por organización (hoy, Apart CBA).
    enabled: Boolean(organization.admin_enabled),
  };
}

const OFF = "Arqueo y Deudas no están encendidos para esta organización.";

async function balancesOf(admin: ReturnType<typeof createAdminClient>, orgId: string): Promise<Record<string, number>> {
  const { data, error } = await admin.rpc("get_account_balances", { p_org_id: orgId });
  if (error) throw new Error(error.message);
  const map: Record<string, number> = {};
  for (const r of (data ?? []) as Array<{ account_id: string; balance: number | string }>) map[r.account_id] = Number(r.balance);
  return map;
}

// ════════════════════════════════════════════════════════════════════════════
// Cuentas: saldo, punto de partida y último control
// ════════════════════════════════════════════════════════════════════════════

export type LastCount = {
  id: string;
  kind: "inicio" | "arqueo";
  counted_at: string;
  system_balance: number;
  counted_balance: number;
  difference: number;
  adjusted: boolean;
  note: string | null;
  counted_by_name: string | null;
};

export type ControlAccount = {
  id: string;
  name: string;
  type: CashAccount["type"];
  currency: string;
  color: string | null;
  balance: number;
  opening_balance: number;
  opening_balance_at: string | null;
  lastCount: LastCount | null;
  history: LastCount[];
};

export type CashControl = {
  accounts: ControlAccount[];
  /** Puede fijar o corregir el punto de partida (rol admin). */
  canStart: boolean;
  /** Puede arquear (quien puede tocar Caja). */
  canCount: boolean;
  todayYmd: string;
  /** El ahora del servidor: las frases «hace 3 días» se calculan contra esto. */
  nowMs: number;
};

export async function getCashControl(): Promise<CashControl> {
  const { organization, role, admin, tz, enabled } = await context();
  if (!enabled || (await getOwnerScope())) return { accounts: [], canStart: false, canCount: false, todayYmd: todayYmdInTz(tz), nowMs: Date.now() };
  const [{ data: accs, error }, balances, { data: counts }] = await Promise.all([
    admin.from("cash_accounts").select("*").eq("organization_id", organization.id).eq("active", true).order("display_order").order("name"),
    balancesOf(admin, organization.id),
    admin
      .from("cash_counts")
      .select("id, account_id, kind, counted_at, system_balance, counted_balance, difference, adjustment_movement_id, note, counted_by")
      .eq("organization_id", organization.id)
      .order("counted_at", { ascending: false })
      .limit(600),
  ]);
  if (error) throw new Error(error.message);

  type CountRow = { id: string; account_id: string; kind: "inicio" | "arqueo"; counted_at: string; system_balance: number | string; counted_balance: number | string; difference: number | string; adjustment_movement_id: string | null; note: string | null; counted_by: string | null };
  const rows = (counts ?? []) as CountRow[];
  const userIds = [...new Set(rows.map((r) => r.counted_by).filter((x): x is string => Boolean(x)))];
  const names = new Map<string, string>();
  if (userIds.length) {
    const { data: people } = await admin.from("user_profiles").select("user_id, full_name").in("user_id", userIds);
    for (const p of (people ?? []) as Array<{ user_id: string; full_name: string | null }>) if (p.full_name) names.set(p.user_id, p.full_name.split(" ")[0]);
  }
  const byAccount = new Map<string, LastCount[]>();
  for (const r of rows) {
    const list = byAccount.get(r.account_id) ?? [];
    if (list.length >= 6) continue;
    list.push({
      id: r.id,
      kind: r.kind,
      counted_at: r.counted_at,
      system_balance: num(r.system_balance),
      counted_balance: num(r.counted_balance),
      difference: num(r.difference),
      adjusted: Boolean(r.adjustment_movement_id),
      note: r.note,
      counted_by_name: r.counted_by ? (names.get(r.counted_by) ?? null) : null,
    });
    byAccount.set(r.account_id, list);
  }

  const accounts: ControlAccount[] = ((accs ?? []) as CashAccount[]).map((a) => {
    const history = byAccount.get(a.id) ?? [];
    return {
      id: a.id,
      name: a.name.trim(),
      type: a.type,
      currency: a.currency,
      color: a.color ?? null,
      balance: balances[a.id] ?? num(a.opening_balance),
      opening_balance: num(a.opening_balance),
      opening_balance_at: (a as CashAccount & { opening_balance_at?: string | null }).opening_balance_at ?? null,
      lastCount: history[0] ?? null,
      history,
    };
  });
  return { accounts, canStart: role === "admin", canCount: can(role, "cash", "update"), todayYmd: todayYmdInTz(tz), nowMs: Date.now() };
}

// ─── Punto de partida ────────────────────────────────────────────────────────

const startSchema = z.object({
  items: z
    .array(
      z.object({
        accountId: z.string().uuid(),
        amount: z.number().finite(),
        denominations: z.record(z.string(), z.number()).nullable().optional(),
      }),
    )
    .min(1)
    .max(60),
  note: z.string().max(300).nullable().optional(),
});

/**
 * Fija con cuánto arranca cada cuenta. El saldo vale desde AHORA: lo anterior
 * queda como historia y no suma. Si la cuenta ya tenía punto de partida, se
 * corrige el importe y se conserva la fecha (moverla cambiaría qué movimientos
 * suman). Queda anotado en el historial de arqueos.
 */
export async function setStartingBalances(input: z.input<typeof startSchema>): Promise<{ ok: true; saved: number } | Fail> {
  const { session, organization, role, admin, enabled } = await context();
  if (!enabled) return fail(OFF);
  if (role !== "admin") return fail("El saldo inicial lo pone quien administra la cuenta (rol administrador).");
  const parsed = startSchema.safeParse(input);
  if (!parsed.success) return fail("Revisá los importes.");
  const { items, note } = parsed.data;

  const ids = [...new Set(items.map((i) => i.accountId))];
  const { data: accs } = await admin.from("cash_accounts").select("id, currency, active, opening_balance, opening_balance_at").eq("organization_id", organization.id).in("id", ids);
  const accounts = new Map(((accs ?? []) as Array<{ id: string; currency: string; active: boolean; opening_balance: number | string; opening_balance_at: string | null }>).map((a) => [a.id, a]));
  if (accounts.size !== ids.length) return fail("Alguna de esas cuentas ya no existe.");
  const balances = await balancesOf(admin, organization.id);

  const nowIso = new Date().toISOString();
  let saved = 0;
  for (const it of items) {
    const acc = accounts.get(it.accountId)!;
    const amount = r2(it.amount);
    const anchor = acc.opening_balance_at ?? nowIso;
    const { error } = await admin
      .from("cash_accounts")
      .update({ opening_balance: amount, opening_balance_at: anchor })
      .eq("id", acc.id)
      .eq("organization_id", organization.id);
    if (error) return fail(saved ? `Se guardaron ${saved}; la siguiente falló. Probá de nuevo.` : "No se pudo guardar el saldo inicial.");
    await admin.from("cash_counts").insert({
      organization_id: organization.id,
      account_id: acc.id,
      kind: "inicio",
      counted_at: nowIso,
      currency: acc.currency,
      // Lo que se reemplazó: el saldo que mostraba el sistema (o el arranque anterior si se corrige).
      system_balance: acc.opening_balance_at ? num(acc.opening_balance) : r2(balances[acc.id] ?? num(acc.opening_balance)),
      counted_balance: amount,
      denominations: it.denominations ? compactDenominations(it.denominations) : null,
      note: note?.trim() || (acc.opening_balance_at ? "Corrección del saldo inicial" : null),
      counted_by: session.userId,
    });
    saved++;
  }
  revalidateControl(ids.map((id) => `/dashboard/caja/${id}`));
  return { ok: true, saved };
}

// ─── Arqueo ──────────────────────────────────────────────────────────────────

const countSchema = z.object({
  accountId: z.string().uuid(),
  counted: z.number().finite(),
  denominations: z.record(z.string(), z.number()).nullable().optional(),
  note: z.string().max(300).nullable().optional(),
  adjust: z.boolean(),
});

/**
 * Lo contado contra lo que dice el sistema. Si no coincide y se pide
 * ajustar, entra un movimiento `adjustment` por la diferencia (Resultados no
 * lee Caja: no es ganancia ni gasto) y el saldo queda igual a lo contado.
 */
export async function saveCashCount(input: z.input<typeof countSchema>): Promise<{ ok: true; difference: number; adjusted: boolean } | Fail> {
  const { session, organization, role, admin, enabled } = await context();
  if (!enabled) return fail(OFF);
  if (!can(role, "cash", "update")) return fail("No tenés permiso para arquear Caja.");
  const parsed = countSchema.safeParse(input);
  if (!parsed.success) return fail("Revisá el importe contado.");
  const v = parsed.data;

  const { data: acc } = await admin.from("cash_accounts").select("id, name, currency, active, opening_balance_at").eq("id", v.accountId).eq("organization_id", organization.id).maybeSingle();
  if (!acc) return fail("No encontramos esa cuenta.");
  if (!acc.active) return fail("Esa cuenta está inactiva.");
  if (!acc.opening_balance_at) return fail("Primero poné con cuánto arranca esta cuenta: el arqueo compara contra ese punto de partida.");

  const balances = await balancesOf(admin, organization.id);
  const system = r2(balances[acc.id] ?? 0);
  const counted = r2(v.counted);
  const { tone, difference } = countTone(counted, system);
  const note = v.note?.trim() || null;

  const { data: count, error } = await admin
    .from("cash_counts")
    .insert({
      organization_id: organization.id,
      account_id: acc.id,
      kind: "arqueo",
      currency: acc.currency,
      system_balance: system,
      counted_balance: counted,
      denominations: v.denominations ? compactDenominations(v.denominations) : null,
      note,
      counted_by: session.userId,
    })
    .select("id")
    .single();
  if (error || !count) return fail("No se pudo guardar el arqueo.");

  let adjusted = false;
  if (v.adjust && tone !== "coincide") {
    const { data: mov, error: movErr } = await admin
      .from("cash_movements")
      .insert({
        organization_id: organization.id,
        account_id: acc.id,
        direction: difference > 0 ? "in" : "out",
        amount: Math.abs(difference),
        currency: acc.currency,
        category: "adjustment",
        ref_type: "cash_count",
        ref_id: count.id,
        description: `Ajuste de arqueo${note ? ` · ${note}` : ""}`.slice(0, 300),
        occurred_at: new Date().toISOString(),
        created_by: session.userId,
      })
      .select("id")
      .single();
    if (movErr || !mov) return fail("El arqueo quedó guardado, pero no se pudo ajustar el saldo. Probá «Ajustar» de nuevo.");
    await admin.from("cash_counts").update({ adjustment_movement_id: mov.id }).eq("id", count.id).eq("organization_id", organization.id);
    adjusted = true;
  }
  revalidateControl([`/dashboard/caja/${acc.id}`]);
  return { ok: true, difference, adjusted };
}

// ════════════════════════════════════════════════════════════════════════════
// Deudas: lo que el sistema ya sabe + lo cargado a mano
// ════════════════════════════════════════════════════════════════════════════

export type DebtPayment = { id: string; amount: number; occurred_at: string; account_name: string | null };

export type ManualDebt = {
  id: string;
  direction: DebtDirection;
  party_kind: DebtPartyKind;
  party_name: string;
  owner_id: string | null;
  booking_id: string | null;
  amount: number;
  currency: string;
  description: string | null;
  incurred_on: string;
  due_on: string | null;
  cancelled_at: string | null;
  paid: number;
  remaining: number;
  status: DebtStatus;
  overdueDays: number;
  payments: DebtPayment[];
};

export type SettlementDebt = {
  id: string;
  owner_id: string;
  owner_name: string;
  period: string;
  period_end: string;
  currency: string;
  amount: number;
  direction: DebtDirection;
  status: string;
  /** El período terminó antes de que arrancara el control: probablemente se saldó por fuera. */
  before_start: boolean;
  /** Lo que anotó el equipo en Liquidaciones («No corresponde pagar»). */
  note: SettlementNote | null;
};

export type GuestDebt = {
  booking_id: string;
  guest_name: string;
  unit_code: string | null;
  check_out_date: string;
  currency: string;
  total: number;
  paid: number;
  remaining: number;
};

export type DebtsOverview = {
  manual: ManualDebt[];
  settlements: SettlementDebt[];
  guests: GuestDebt[];
  owners: Array<{ id: string; full_name: string }>;
  accounts: Array<{ id: string; name: string; currency: string; opening_balance_at: string | null }>;
  /** El primer punto de partida de la organización (o null si todavía no arrancó). */
  startedAt: string | null;
  todayYmd: string;
  canEdit: boolean;
  canPaySettlements: boolean;
};

const OTA_SOURCES = new Set(["airbnb", "booking", "expedia", "vrbo"]);

export async function getDebtsOverview(): Promise<DebtsOverview> {
  const { organization, role, admin, tz, enabled } = await context();
  const todayYmd = todayYmdInTz(tz);
  const empty: DebtsOverview = { manual: [], settlements: [], guests: [], owners: [], accounts: [], startedAt: null, todayYmd, canEdit: false, canPaySettlements: false };
  if (!enabled || (await getOwnerScope()) || !can(role, "cash", "view")) return empty;

  const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
  const [debtsRes, settlementsRes, guestsRes, ownersRes, accountsRes, notes] = await Promise.all([
    admin.from("cash_debts").select("*").eq("organization_id", organization.id).order("created_at", { ascending: false }).limit(500),
    admin
      .from("owner_settlements")
      .select("id, owner_id, period_year, period_month, currency, net_payable, status, owners(full_name)")
      .eq("organization_id", organization.id)
      .in("status", ["revisada", "enviada"])
      .neq("net_payable", 0)
      .order("period_year", { ascending: false })
      .order("period_month", { ascending: false })
      .limit(1000),
    admin
      .from("bookings")
      .select("id, source, currency, total_amount, paid_amount, check_out_date, guests(full_name), units(code)")
      .eq("organization_id", organization.id)
      .eq("status", "check_out")
      .gte("check_out_date", yearAgo)
      .order("check_out_date", { ascending: false })
      .limit(1000),
    admin.from("owners").select("id, full_name").eq("organization_id", organization.id).order("full_name").limit(1000),
    admin.from("cash_accounts").select("id, name, currency, opening_balance_at").eq("organization_id", organization.id).eq("active", true).order("display_order").order("name"),
    settlementNotesOn(organization, role) ? loadSettlementNotes(organization) : null,
  ]);

  type DebtRow = { id: string; direction: DebtDirection; party_kind: DebtPartyKind; party_name: string; owner_id: string | null; booking_id: string | null; amount: number | string; currency: string; description: string | null; incurred_on: string; due_on: string | null; cancelled_at: string | null };
  const debtRows = (debtsRes.data ?? []) as DebtRow[];
  const paymentsBy = new Map<string, DebtPayment[]>();
  if (debtRows.length) {
    const { data: movs } = await admin
      .from("cash_movements")
      .select("id, ref_id, amount, occurred_at, cash_accounts(name)")
      .eq("organization_id", organization.id)
      .eq("ref_type", "debt")
      .in("ref_id", debtRows.map((d) => d.id))
      .order("occurred_at", { ascending: true });
    for (const m of (movs ?? []) as unknown as Array<{ id: string; ref_id: string; amount: number | string; occurred_at: string; cash_accounts: { name: string } | null }>) {
      const list = paymentsBy.get(m.ref_id) ?? [];
      list.push({ id: m.id, amount: num(m.amount), occurred_at: m.occurred_at, account_name: m.cash_accounts?.name?.trim() ?? null });
      paymentsBy.set(m.ref_id, list);
    }
  }
  const manual: ManualDebt[] = debtRows.map((d) => {
    const payments = paymentsBy.get(d.id) ?? [];
    const paid = r2(payments.reduce((s, p) => s + p.amount, 0));
    const amount = num(d.amount);
    const st = debtState({ amount, due_on: d.due_on, cancelled_at: d.cancelled_at }, paid, todayYmd);
    return { ...d, amount, paid, remaining: st.remaining, status: st.status, overdueDays: st.overdueDays, payments };
  });

  const accounts = ((accountsRes.data ?? []) as Array<{ id: string; name: string; currency: string; opening_balance_at: string | null }>).map((a) => ({ ...a, name: a.name.trim() }));
  const anchors = accounts.map((a) => a.opening_balance_at).filter((x): x is string => Boolean(x)).sort();
  const startedAt = anchors[0] ?? null;
  // «De antes del arranque» = un período que terminó por lo menos un mes antes:
  // la liquidación de noviembre se paga en diciembre, después de arrancar.
  const startYmd = startedAt ? todayYmdInTzOf(startedAt, tz) : null;
  const oldCutoff = startYmd ? new Date(Date.UTC(Number(startYmd.slice(0, 4)), Number(startYmd.slice(5, 7)) - 2, 1)).toISOString().slice(0, 10) : null;

  type SRow = { id: string; owner_id: string; period_year: number; period_month: number; currency: string; net_payable: number | string; status: string; owners: { full_name: string } | null };
  const settlements: SettlementDebt[] = ((settlementsRes.data ?? []) as unknown as SRow[]).map((s) => {
    const net = num(s.net_payable);
    const end = lastDayOfMonth(s.period_year, s.period_month);
    return {
      id: s.id,
      owner_id: s.owner_id,
      owner_name: s.owners?.full_name?.trim() || "Propietario",
      period: formatPeriod(s.period_year, s.period_month),
      period_end: end,
      currency: s.currency || "ARS",
      amount: Math.abs(net),
      direction: net < 0 ? "cobrar" : "pagar",
      status: s.status,
      before_start: Boolean(oldCutoff && end < oldCutoff),
      note: notes?.[s.id] ?? null,
    };
  });

  type BRow = { id: string; source: string | null; currency: string | null; total_amount: number | string | null; paid_amount: number | string | null; check_out_date: string; guests: { full_name: string } | null; units: { code: string } | null };
  const guests: GuestDebt[] = ((guestsRes.data ?? []) as unknown as BRow[])
    .filter((b) => !OTA_SOURCES.has(b.source ?? ""))
    .map((b) => {
      const total = num(b.total_amount);
      const paid = num(b.paid_amount);
      return { booking_id: b.id, guest_name: b.guests?.full_name?.trim() || "Huésped", unit_code: b.units?.code ?? null, check_out_date: b.check_out_date, currency: b.currency || "ARS", total, paid, remaining: r2(total - paid) };
    })
    .filter((g) => g.remaining > 1);

  return {
    manual,
    settlements,
    guests,
    owners: ((ownersRes.data ?? []) as Array<{ id: string; full_name: string }>).map((o) => ({ id: o.id, full_name: o.full_name.trim() })),
    accounts,
    startedAt,
    todayYmd,
    canEdit: can(role, "cash", "create"),
    canPaySettlements: can(role, "settlements", "update") && can(role, "cash", "create"),
  };
}

function lastDayOfMonth(year: number, month: number): string {
  const d = new Date(Date.UTC(year, month, 0));
  return d.toISOString().slice(0, 10);
}

/** El día local (YYYY-MM-DD) de un instante. */
function todayYmdInTzOf(iso: string, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

// ─── Cargar, cobrar/pagar y anular ───────────────────────────────────────────

const debtSchema = z.object({
  direction: z.enum(["cobrar", "pagar"]),
  party_kind: z.enum(["propietario", "huesped", "proveedor", "socio", "empleado", "otro"]),
  owner_id: z.string().uuid().nullable().optional(),
  party_name: z.string().trim().max(160).optional().nullable(),
  amount: z.number().positive(),
  currency: z.string().min(3).max(5),
  description: z.string().trim().max(300).nullable().optional(),
  incurred_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  due_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

export async function createDebt(input: z.input<typeof debtSchema>): Promise<{ ok: true; id: string } | Fail> {
  const { session, organization, role, admin, tz, enabled } = await context();
  if (!enabled) return fail(OFF);
  if (!can(role, "cash", "create")) return fail("No tenés permiso para cargar deudas.");
  const parsed = debtSchema.safeParse(input);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path?.[0];
    return fail(field === "amount" ? "El importe tiene que ser mayor a 0." : "Revisá los datos de la deuda.");
  }
  const v = parsed.data;
  let partyName = v.party_name?.trim() || "";
  let ownerId: string | null = null;
  if (v.party_kind === "propietario" && v.owner_id) {
    const { data: owner } = await admin.from("owners").select("id, full_name").eq("id", v.owner_id).eq("organization_id", organization.id).maybeSingle();
    if (!owner) return fail("No encontramos ese propietario.");
    ownerId = owner.id;
    partyName = partyName || owner.full_name;
  }
  if (!partyName) return fail("Decí quién debe (o a quién le deben).");
  const { data, error } = await admin
    .from("cash_debts")
    .insert({
      organization_id: organization.id,
      direction: v.direction,
      party_kind: v.party_kind,
      owner_id: ownerId,
      party_name: partyName,
      amount: r2(v.amount),
      currency: v.currency.toUpperCase(),
      description: v.description || null,
      incurred_on: v.incurred_on ?? todayYmdInTz(tz),
      due_on: v.due_on || null,
      created_by: session.userId,
    })
    .select("id")
    .single();
  if (error || !data) return fail("No se pudo guardar la deuda.");
  revalidateControl();
  return { ok: true, id: data.id };
}

const settleSchema = z.object({
  debtId: z.string().uuid(),
  accountId: z.string().uuid(),
  amount: z.number().positive(),
  paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string().trim().max(200).nullable().optional(),
});

/** Cobra o paga (todo o una parte) una deuda cargada a mano: entra a Caja y la deuda se descuenta sola. */
export async function settleDebt(input: z.input<typeof settleSchema>): Promise<{ ok: true; remaining: number } | Fail> {
  const { session, organization, role, admin, tz, enabled } = await context();
  if (!enabled) return fail(OFF);
  if (!can(role, "cash", "create")) return fail("No tenés permiso para registrar movimientos de Caja.");
  const parsed = settleSchema.safeParse(input);
  if (!parsed.success) return fail("Revisá el importe y la fecha.");
  const v = parsed.data;

  const { data: debt } = await admin.from("cash_debts").select("*").eq("id", v.debtId).eq("organization_id", organization.id).maybeSingle();
  if (!debt) return fail("Esa deuda ya no existe.");
  if (debt.cancelled_at) return fail("Esa deuda está anulada.");
  const { data: acc } = await admin.from("cash_accounts").select("id, currency, active").eq("id", v.accountId).eq("organization_id", organization.id).maybeSingle();
  if (!acc || !acc.active) return fail("Elegí una cuenta de Caja activa.");
  if (acc.currency !== debt.currency) return fail(`La deuda es en ${debt.currency} y esa cuenta es en ${acc.currency}: elegí una cuenta en ${debt.currency}.`);

  const { data: prev } = await admin.from("cash_movements").select("amount").eq("organization_id", organization.id).eq("ref_type", "debt").eq("ref_id", debt.id);
  const paid = r2(((prev ?? []) as Array<{ amount: number | string }>).reduce((s, m) => s + num(m.amount), 0));
  const remaining = r2(num(debt.amount) - paid);
  const amount = r2(v.amount);
  if (amount - remaining > 0.009) return fail(`Falta ${remaining.toLocaleString("es-AR")}: no se puede registrar más que eso.`);

  const today = todayYmdInTz(tz);
  // Hoy = ahora (para que caiga después de cualquier punto de partida de hoy); otro día, al mediodía.
  const occurredAt = v.paidOn === today ? new Date().toISOString() : zonedTimeToUtc(v.paidOn, "12:00", tz).toISOString();
  const cobrar = debt.direction === "cobrar";
  const { error } = await admin.from("cash_movements").insert({
    organization_id: organization.id,
    account_id: acc.id,
    direction: cobrar ? "in" : "out",
    amount,
    currency: acc.currency,
    category: "other",
    ref_type: "debt",
    ref_id: debt.id,
    owner_id: debt.owner_id,
    description: `${cobrar ? "Cobro" : "Pago"} de deuda · ${debt.party_name}${v.note ? ` · ${v.note}` : debt.description ? ` · ${debt.description}` : ""}`.slice(0, 300),
    occurred_at: occurredAt,
    created_by: session.userId,
  });
  if (error) return fail("No se pudo registrar en Caja.");
  revalidateControl([`/dashboard/caja/${acc.id}`]);
  return { ok: true, remaining: r2(remaining - amount) };
}

export async function cancelDebt(debtId: string): Promise<{ ok: true } | Fail> {
  const { session, organization, role, admin, enabled } = await context();
  if (!enabled) return fail(OFF);
  if (!can(role, "cash", "update")) return fail("No tenés permiso para anular deudas.");
  if (!z.string().uuid().safeParse(debtId).success) return fail("Deuda inválida.");
  const { error } = await admin
    .from("cash_debts")
    .update({ cancelled_at: new Date().toISOString(), cancelled_by: session.userId, updated_at: new Date().toISOString() })
    .eq("id", debtId)
    .eq("organization_id", organization.id)
    .is("cancelled_at", null);
  if (error) return fail("No se pudo anular.");
  revalidateControl();
  return { ok: true };
}

// ─── Liquidaciones: cobrar/pagar desde Deudas y ponerse al día ───────────────

const settlementPaySchema = z.object({
  settlementId: z.string().uuid(),
  accountId: z.string().uuid(),
  paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

/** Cobra (neto negativo) o paga (neto positivo) una liquidación entera, por el circuito de siempre. */
export async function settleSettlement(input: z.input<typeof settlementPaySchema>): Promise<{ ok: true } | Fail> {
  const { tz, enabled } = await context();
  if (!enabled) return fail(OFF);
  const parsed = settlementPaySchema.safeParse(input);
  if (!parsed.success) return fail("Revisá la cuenta y la fecha.");
  const v = parsed.data;
  const today = todayYmdInTz(tz);
  const paidAt = v.paidOn === today ? new Date().toISOString() : zonedTimeToUtc(v.paidOn, "12:00", tz).toISOString();
  const r = await registerSettlementPayment({ settlement_id: v.settlementId, account_id: v.accountId, paid_at: paidAt });
  if (!r.ok) return fail(r.error);
  revalidateControl(["/dashboard/liquidaciones", `/dashboard/liquidaciones/${v.settlementId}`]);
  return { ok: true };
}

const catchUpSchema = z.object({
  settlementIds: z.array(z.string().uuid()).min(1).max(25),
  accountId: z.string().uuid(),
});

/**
 * «Ya se saldaron antes de arrancar»: registra el pago (o el cobro) de
 * liquidaciones viejas con fecha ANTERIOR al punto de partida de la cuenta.
 * Quedan pagadas y en la historia de Caja, sin mover el saldo de hoy: el
 * saldo inicial ya incluía esa plata. Va de a 25 (el navegador manda tandas).
 */
export async function markSettlementsSettledBeforeStart(input: z.input<typeof catchUpSchema>): Promise<{ ok: true; done: number; failed: Array<{ id: string; error: string }> } | Fail> {
  const { organization, role, admin, enabled } = await context();
  if (!enabled) return fail(OFF);
  if (!can(role, "settlements", "update")) return fail("No tenés permiso para registrar pagos de liquidaciones.");
  const parsed = catchUpSchema.safeParse(input);
  if (!parsed.success) return fail("Elegí la cuenta y las liquidaciones.");
  const v = parsed.data;

  const { data: acc } = await admin.from("cash_accounts").select("id, opening_balance_at").eq("id", v.accountId).eq("organization_id", organization.id).maybeSingle();
  if (!acc) return fail("No encontramos esa cuenta.");
  if (!acc.opening_balance_at) return fail("Esa cuenta todavía no tiene saldo inicial. Ponéselo primero: si no, estos pagos le cambiarían el saldo de hoy.");
  // Dos días antes del arranque: lejos de la ventana de 24 h en la que lo cargado después todavía suma.
  const latest = Date.parse(acc.opening_balance_at) - 2 * 86_400_000;

  const { data: rows } = await admin
    .from("owner_settlements")
    .select("id, period_year, period_month, sent_at, reviewed_at, generated_at")
    .eq("organization_id", organization.id)
    .in("id", v.settlementIds);
  let done = 0;
  const failed: Array<{ id: string; error: string }> = [];
  for (const s of (rows ?? []) as Array<{ id: string; period_year: number; period_month: number; sent_at: string | null; reviewed_at: string | null; generated_at: string | null }>) {
    const periodEnd = Date.parse(`${lastDayOfMonth(s.period_year, s.period_month)}T15:00:00Z`);
    const candidate = Date.parse(s.sent_at ?? s.reviewed_at ?? s.generated_at ?? "") || periodEnd;
    const when = Math.min(Math.max(candidate, periodEnd), latest);
    if (when > latest || periodEnd > latest) {
      failed.push({ id: s.id, error: "Es de después del arranque: registrala con su fecha real." });
      continue;
    }
    const r = await registerSettlementPayment({ settlement_id: s.id, account_id: acc.id, paid_at: new Date(when).toISOString(), notes: "Saldada antes del punto de partida de Caja" });
    if (r.ok) done++;
    else failed.push({ id: s.id, error: r.error });
  }
  revalidateControl(["/dashboard/liquidaciones"]);
  return { ok: true, done, failed };
}
