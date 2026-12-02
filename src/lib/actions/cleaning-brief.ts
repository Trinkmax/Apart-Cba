"use server";

/**
 * La nota para limpieza (migración 086): qué tiene que saber quien limpia.
 * Las reglas de lectura están en src/lib/cleaning/brief.ts.
 *
 * Ninguna de estas acciones llama a `revalidatePath`, a propósito: la nota se
 * carga también desde el calendario, y ahí Next volvería a armar todas las
 * unidades y reservas en la respuesta (ver `setUnitCleanliness`). Las pantallas
 * abiertas se actualizan por la capa en vivo y quien guarda refresca la suya.
 */

import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { getCurrentOrg } from "./org";
import { requireSession } from "./auth";
import type { CleaningTaskWithStays } from "./cleaning";
import { UNIT_REF_SELECT } from "@/lib/constants";
import { isAdminLevel } from "@/lib/permissions";
import {
  DEFAULT_ORG_TIMEZONE,
  addDaysYmd,
  dayRangeInTz,
  todayYmdInTz,
  ymdInTz,
  zonedTimeToUtc,
} from "@/lib/dates";
import { CHECKOUT_BOOKING_STATUSES, type CleanlinessTask } from "@/lib/cleaning/cleanliness";
import { checklistForOrg, loadCleaningStays } from "@/lib/cleaning/server";
import {
  KEYS_PICKUP,
  MAX_PREP_GUESTS,
  NO_STAYS,
  contactWhatsapp,
  defaultBookingMoment,
  hasWrittenBrief,
  pickBookingCleaning,
  prepTarget,
  usablePhone,
  type BookingCleaning,
  type BookingMoment,
  type BriefFields,
  type CleaningStays,
} from "@/lib/cleaning/brief";
import type {
  BookingStatus,
  CleaningKeysPickup,
  CleaningTask,
  UnitRef,
  UserRole,
} from "@/lib/types/database";

type Admin = ReturnType<typeof createAdminClient>;

/** Los mismos roles que se pueden asignar desde el Parte diario. */
const CLEANER_ROLES: UserRole[] = ["limpieza", "recepcion", "mantenimiento"];

const NO_PERMISSION = "No tenés permiso para cambiar la nota de limpieza.";
const RETRY = "No se pudo guardar. Probá de nuevo.";

// ─── A qué limpieza va ──────────────────────────────────────────────────────

const targetSchema = z.union([
  z.object({ taskId: z.string().uuid() }),
  z.object({ bookingId: z.string().uuid(), moment: z.enum(["entra", "sale"]).optional() }),
  // El formulario de «Nueva tarea»: todavía no hay tarea, se elige el depto y el día.
  z.object({ unitId: z.string().uuid(), scheduledFor: z.string().datetime({ offset: true }) }),
]);

export type CleaningBriefTarget = z.infer<typeof targetSchema>;

export interface BriefCleaner {
  user_id: string;
  full_name: string;
  role: UserRole;
  phone: string | null;
}

export interface BriefMomentOption {
  moment: BookingMoment;
  /** Día de esa limpieza; `null` si no hay. */
  date: string | null;
  /** Por qué no se puede, si no se puede. */
  unavailable: string | null;
}

export interface CleaningBriefContext {
  task: CleaningTask | null;
  unit: UnitRef & { max_guests: number | null };
  /** Día local de la limpieza. */
  date: string;
  today: string;
  stays: CleaningStays;
  /** Qué se hizo con las llaves la última vez en este depto. */
  lastKeys: {
    pickup: CleaningKeysPickup | null;
    detail: string | null;
    dropoff: string | null;
  } | null;
  cleaners: BriefCleaner[];
  /** Al guardar se crea la tarea: `salida` la de esa salida, `repaso` una nueva. */
  creates: "salida" | "repaso" | null;
  /** Sólo si se abrió desde una reserva: sus dos limpiezas. */
  moments: { selected: BookingMoment; options: BriefMomentOption[] } | null;
}

export type CleaningBriefContextResult =
  | { ok: true; context: CleaningBriefContext }
  | { ok: false; error: string };

interface OrgContext {
  admin: Admin;
  organizationId: string;
  timezone: string;
  today: string;
}

interface BookingTargetRow {
  id: string;
  unit_id: string;
  status: BookingStatus;
  is_block: boolean;
  check_in_date: string;
  check_out_date: string;
  check_out_time: string | null;
  guest_id: string | null;
  lease_group_id: string | null;
}

const BOOKING_TARGET_SELECT =
  "id, unit_id, status, is_block, check_in_date, check_out_date, check_out_time, guest_id, lease_group_id";

async function resolveBooking(
  org: OrgContext,
  bookingId: string,
): Promise<
  | { ok: true; booking: BookingTargetRow; pick: (moment: BookingMoment) => BookingCleaning }
  | { ok: false; error: string }
> {
  const { admin, organizationId, timezone, today } = org;
  const { data, error } = await admin
    .from("bookings")
    .select(BOOKING_TARGET_SELECT)
    .eq("id", bookingId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) {
    console.error("[cleaning-brief/resolveBooking]", error.message);
    return { ok: false, error: "No se pudo abrir la reserva. Probá de nuevo." };
  }
  const booking = data as BookingTargetRow | null;
  if (!booking) return { ok: false, error: "No encontramos esa reserva." };
  if (booking.is_block) return { ok: false, error: "Es un cierre de fechas: no tiene limpieza." };
  if (!(CHECKOUT_BOOKING_STATUSES as readonly BookingStatus[]).includes(booking.status)) {
    return { ok: false, error: "Esta reserva está cancelada: no tiene limpieza." };
  }

  const from = addDaysYmd(booking.check_in_date < today ? booking.check_in_date : today, -60);
  const [staysRes, tasksRes] = await Promise.all([
    admin
      .from("bookings")
      .select(BOOKING_TARGET_SELECT)
      .eq("organization_id", organizationId)
      .eq("unit_id", booking.unit_id)
      .eq("is_block", false)
      .in("status", [...CHECKOUT_BOOKING_STATUSES])
      .gte("check_out_date", from)
      .lte("check_in_date", booking.check_out_date),
    admin
      .from("cleaning_tasks")
      .select("id, unit_id, status, scheduled_for, booking_out_id")
      .eq("organization_id", organizationId)
      .eq("unit_id", booking.unit_id)
      .gte("scheduled_for", dayRangeInTz(from, timezone).startIso),
  ]);
  const readError = staysRes.error ?? tasksRes.error;
  if (readError) {
    console.error("[cleaning-brief/resolveBooking]", readError.message);
    return { ok: false, error: "No se pudo abrir la limpieza. Probá de nuevo." };
  }
  const tasks = (
    (tasksRes.data ?? []) as Array<Omit<CleanlinessTask, "scheduled_date"> & { scheduled_for: string }>
  ).map((t) => ({ ...t, scheduled_date: ymdInTz(new Date(t.scheduled_for), timezone) }));
  const stays = (staysRes.data ?? []) as BookingTargetRow[];
  return {
    ok: true,
    booking,
    pick: (moment) => pickBookingCleaning({ booking, stays, tasks, today, moment }),
  };
}

async function loadTask(org: OrgContext, taskId: string): Promise<CleaningTask | null> {
  const { data, error } = await org.admin
    .from("cleaning_tasks")
    .select("*")
    .eq("id", taskId)
    .eq("organization_id", org.organizationId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as CleaningTask | null;
}

async function staysFor(
  org: OrgContext,
  task: { id: string; unit_id: string; booking_out_id: string | null; scheduled_for: string },
): Promise<CleaningStays> {
  const map = await loadCleaningStays(org.admin, org.organizationId, org.timezone, [task]);
  return map.get(task.id) ?? NO_STAYS;
}

async function loadCleaners(org: OrgContext, assignedTo: string | null): Promise<BriefCleaner[]> {
  const { data: members } = await org.admin
    .from("organization_members")
    .select("user_id, role")
    .eq("organization_id", org.organizationId)
    .eq("active", true);
  const rows = ((members ?? []) as Array<{ user_id: string; role: UserRole }>).filter(
    // Quien ya la tiene asignada se muestra aunque su rol no sea de limpieza.
    (m) => CLEANER_ROLES.includes(m.role) || m.user_id === assignedTo,
  );
  if (rows.length === 0) return [];
  const { data: profiles } = await org.admin
    .from("user_profiles")
    .select("user_id, full_name, phone")
    .in("user_id", rows.map((m) => m.user_id));
  const byId = new Map(
    ((profiles ?? []) as Array<{ user_id: string; full_name: string | null; phone: string | null }>).map(
      (p) => [p.user_id, p],
    ),
  );
  return rows
    .map((m) => ({
      user_id: m.user_id,
      role: m.role,
      full_name: byId.get(m.user_id)?.full_name?.trim() || "Sin nombre",
      phone: usablePhone(byId.get(m.user_id)?.phone),
    }))
    .sort(
      (a, b) =>
        Number(b.role === "limpieza") - Number(a.role === "limpieza") ||
        a.full_name.localeCompare(b.full_name),
    );
}

/**
 * Nombre de pila de cada persona de la organización, por id: para decir «Luz la
 * vio». Incluye a quienes ya no están: pueden tener limpiezas asignadas.
 */
export async function listTeamFirstNames(): Promise<Record<string, string>> {
  await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!isAdminLevel(role)) return {};
  const admin = createAdminClient();
  const { data: members } = await admin
    .from("organization_members")
    .select("user_id")
    .eq("organization_id", organization.id)
    .neq("role", "owner_view");
  const ids = (members ?? []).map((m) => m.user_id as string);
  if (ids.length === 0) return {};
  const { data: profiles } = await admin
    .from("user_profiles")
    .select("user_id, full_name")
    .in("user_id", ids);
  const names: Record<string, string> = {};
  for (const p of profiles ?? []) {
    const first = (p.full_name as string | null)?.trim().split(/\s+/)[0];
    if (first) names[p.user_id as string] = first;
  }
  return names;
}

async function loadLastKeys(
  org: OrgContext,
  unitId: string,
  excludeTaskId: string | null,
): Promise<CleaningBriefContext["lastKeys"]> {
  let q = org.admin
    .from("cleaning_tasks")
    .select("keys_pickup, keys_pickup_detail, keys_dropoff")
    .eq("organization_id", org.organizationId)
    .eq("unit_id", unitId)
    .or("keys_pickup.not.is.null,keys_dropoff.not.is.null")
    .order("scheduled_for", { ascending: false })
    .limit(1);
  if (excludeTaskId) q = q.neq("id", excludeTaskId);
  const { data } = await q.maybeSingle();
  if (!data) return null;
  return {
    pickup: data.keys_pickup as CleaningKeysPickup | null,
    detail: (data.keys_pickup_detail as string | null) ?? null,
    dropoff: (data.keys_dropoff as string | null) ?? null,
  };
}

/** Todo lo que necesita el formulario: la limpieza, quién sale, quién entra y a quién asignarla. */
export async function getCleaningBriefContext(
  target: CleaningBriefTarget,
): Promise<CleaningBriefContextResult> {
  await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!isAdminLevel(role)) return { ok: false, error: NO_PERMISSION };
  const parsed = targetSchema.safeParse(target);
  if (!parsed.success) return { ok: false, error: "No se pudo identificar la limpieza." };

  const timezone = organization.timezone || DEFAULT_ORG_TIMEZONE;
  const org: OrgContext = {
    admin: createAdminClient(),
    organizationId: organization.id,
    timezone,
    today: todayYmdInTz(timezone),
  };

  try {
    let task: CleaningTask | null = null;
    let slot: { unit_id: string; booking_out_id: string | null; scheduled_for: string };
    let creates: CleaningBriefContext["creates"] = null;
    let moments: CleaningBriefContext["moments"] = null;

    if ("bookingId" in parsed.data) {
      const resolved = await resolveBooking(org, parsed.data.bookingId);
      if (!resolved.ok) return resolved;
      const { booking, pick } = resolved;
      const picks = { entra: pick("entra"), sale: pick("sale") };
      // La que pidió la persona o la que más sentido tiene; si ésa no se puede, la otra.
      const wanted = parsed.data.moment ?? defaultBookingMoment(booking, org.today);
      const other: BookingMoment = wanted === "entra" ? "sale" : "entra";
      const selected = picks[wanted].kind === "none" && picks[other].kind !== "none" ? other : wanted;
      const chosen = picks[selected];
      if (chosen.kind === "none") return { ok: false, error: chosen.reason };

      const dateOf = async (p: BookingCleaning): Promise<string | null> => {
        if (p.kind === "create") return p.date;
        if (p.kind === "none") return null;
        const t = await loadTask(org, p.taskId);
        return t && ymdInTz(new Date(t.scheduled_for), timezone);
      };
      const [entraDate, saleDate] = await Promise.all([dateOf(picks.entra), dateOf(picks.sale)]);
      moments = {
        selected,
        options: [
          { moment: "entra", date: entraDate, unavailable: picks.entra.kind === "none" ? picks.entra.reason : null },
          { moment: "sale", date: saleDate, unavailable: picks.sale.kind === "none" ? picks.sale.reason : null },
        ],
      };

      if (chosen.kind === "task") {
        task = await loadTask(org, chosen.taskId);
        if (!task) return { ok: false, error: "Esa limpieza ya no existe." };
        slot = task;
      } else {
        creates = chosen.reason;
        slot = {
          unit_id: booking.unit_id,
          booking_out_id: chosen.bookingOutId,
          scheduled_for: zonedTimeToUtc(chosen.date, chosen.time, timezone).toISOString(),
        };
      }
    } else if ("taskId" in parsed.data) {
      task = await loadTask(org, parsed.data.taskId);
      if (!task) return { ok: false, error: "Esa limpieza ya no existe." };
      slot = task;
    } else {
      slot = {
        unit_id: parsed.data.unitId,
        booking_out_id: null,
        scheduled_for: parsed.data.scheduledFor,
      };
    }

    const [unitRes, stays, lastKeys, cleaners] = await Promise.all([
      org.admin
        .from("units")
        .select(`${UNIT_REF_SELECT}, max_guests`)
        .eq("id", slot.unit_id)
        .eq("organization_id", org.organizationId)
        .maybeSingle(),
      staysFor(org, { id: task?.id ?? "nueva", ...pickSlot(slot) }),
      loadLastKeys(org, slot.unit_id, task?.id ?? null),
      loadCleaners(org, task?.assigned_to ?? null),
    ]);
    if (unitRes.error) throw new Error(unitRes.error.message);
    if (!unitRes.data) return { ok: false, error: "No encontramos esa unidad." };

    return {
      ok: true,
      context: {
        task,
        unit: unitRes.data as unknown as CleaningBriefContext["unit"],
        date: ymdInTz(new Date(slot.scheduled_for), timezone),
        today: org.today,
        stays,
        lastKeys,
        cleaners,
        creates,
        moments,
      },
    };
  } catch (err) {
    console.error("[cleaning-brief/getCleaningBriefContext]", (err as Error).message);
    return { ok: false, error: "No se pudo abrir la nota. Probá de nuevo." };
  }
}

function pickSlot(slot: { unit_id: string; booking_out_id: string | null; scheduled_for: string }) {
  return {
    unit_id: slot.unit_id,
    booking_out_id: slot.booking_out_id,
    scheduled_for: slot.scheduled_for,
  };
}

// ─── Guardar ────────────────────────────────────────────────────────────────

const textField = (max: number) =>
  z
    .string()
    .max(max)
    .nullable()
    .transform((v) => v?.trim() || null);

const briefSchema = z.object({
  /** `null` = lo que diga la reserva que entra. */
  prep_guests: z.number().int().min(1).max(MAX_PREP_GUESTS).nullable(),
  keys_pickup: z.enum(KEYS_PICKUP).nullable(),
  keys_pickup_detail: textField(200),
  keys_dropoff: textField(200),
  contact: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("ninguno") }),
    z.object({ kind: z.literal("huesped"), bookingId: z.string().uuid(), phone: textField(40) }),
    z.object({ kind: z.literal("otro"), name: textField(80), phone: textField(40) }),
  ]),
  notes: textField(2000),
  /** Ausente = no tocar a quién está asignada. */
  assigned_to: z.string().uuid().nullable().optional(),
});

export type CleaningBriefInput = z.input<typeof briefSchema>;

export type SaveCleaningBriefResult =
  | {
      ok: true;
      task: CleaningTaskWithStays;
      /** Se creó la limpieza (todavía no estaba). */
      created: boolean;
      /** El teléfono quedó también en la ficha del huésped. */
      savedGuestPhone: boolean;
    }
  | { ok: false; error: string };

const BRIEF_KEYS = [
  "prep_guests",
  "keys_pickup",
  "keys_pickup_detail",
  "keys_dropoff",
  "contact_booking_id",
  "contact_name",
  "contact_phone",
  "notes",
] as const satisfies readonly (keyof BriefFields)[];

export async function saveCleaningBrief(
  target: CleaningBriefTarget,
  input: CleaningBriefInput,
): Promise<SaveCleaningBriefResult> {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!isAdminLevel(role)) return { ok: false, error: NO_PERMISSION };
  const parsedTarget = targetSchema.safeParse(target);
  if (!parsedTarget.success || "unitId" in parsedTarget.data) {
    return { ok: false, error: "No se pudo identificar la limpieza." };
  }
  const parsed = briefSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Hay un dato que no se entiende. Revisá la nota." };
  const brief = parsed.data;

  const timezone = organization.timezone || DEFAULT_ORG_TIMEZONE;
  const org: OrgContext = {
    admin: createAdminClient(),
    organizationId: organization.id,
    timezone,
    today: todayYmdInTz(timezone),
  };
  const { admin } = org;

  try {
    if (brief.contact.kind === "otro" && !usablePhone(brief.contact.phone)) {
      return { ok: false, error: "Falta el teléfono del contacto." };
    }
    if (brief.assigned_to) {
      const { data: member } = await admin
        .from("organization_members")
        .select("user_id")
        .eq("organization_id", org.organizationId)
        .eq("user_id", brief.assigned_to)
        .eq("active", true)
        .maybeSingle();
      if (!member) return { ok: false, error: "Esa persona ya no está en el equipo." };
    }

    // 1. La tarea: la que hay o, si se cargó antes de tiempo, la que corresponde crear.
    let task: CleaningTask | null;
    let created = false;
    if ("taskId" in parsedTarget.data) {
      task = await loadTask(org, parsedTarget.data.taskId);
    } else {
      const resolved = await resolveBooking(org, parsedTarget.data.bookingId);
      if (!resolved.ok) return resolved;
      const moment = parsedTarget.data.moment ?? defaultBookingMoment(resolved.booking, org.today);
      const pick = resolved.pick(moment);
      if (pick.kind === "none") return { ok: false, error: pick.reason };
      if (pick.kind === "task") {
        task = await loadTask(org, pick.taskId);
      } else {
        task = await createTask(org, session.userId, resolved.booking.unit_id, pick);
        created = true;
      }
    }
    if (!task) return { ok: false, error: "Esa limpieza ya no existe." };

    const stays = await staysFor(org, task);

    // 2. El contacto.
    const contact = await resolveContactColumns(org, task.unit_id, brief.contact);
    if (!contact.ok) return contact;

    const next: BriefFields = {
      prep_guests: brief.prep_guests,
      // Para QUÉ reserva se dijo ese número: si después entra otra, no vale.
      booking_in_id: brief.prep_guests ? (prepTarget(stays)?.booking_id ?? null) : null,
      keys_pickup: brief.keys_pickup,
      keys_pickup_detail: brief.keys_pickup ? brief.keys_pickup_detail : null,
      keys_dropoff: brief.keys_dropoff,
      ...contact.columns,
      notes: brief.notes,
    };

    // 3. Guardar. Sólo si cambió lo que dice la nota vuelve a figurar «sin ver».
    const prev = task;
    const changed = BRIEF_KEYS.filter((k) => (prev[k] || null) !== (next[k] || null));
    const reassigned = brief.assigned_to !== undefined && brief.assigned_to !== task.assigned_to;
    const update: Record<string, unknown> = { ...next };
    if (changed.length > 0) {
      update.brief_updated_at = hasWrittenBrief(next) ? new Date().toISOString() : null;
      update.brief_updated_by = session.userId;
    }
    if (reassigned) update.assigned_to = brief.assigned_to;

    const { data: saved, error } = await admin
      .from("cleaning_tasks")
      .update(update)
      .eq("id", task.id)
      .eq("organization_id", org.organizationId)
      .select(`*, unit:units(${UNIT_REF_SELECT})`)
      .single();
    if (error) throw new Error(error.message);

    const events: Array<Record<string, unknown>> = [];
    const base = { cleaning_task_id: task.id, organization_id: org.organizationId, actor_id: session.userId };
    if (changed.length > 0) {
      events.push({ ...base, event_type: "updated", metadata: { source: "brief", fields: changed } });
    }
    if (reassigned) {
      events.push({ ...base, event_type: "assigned", metadata: { assigned_to: brief.assigned_to, source: "brief" } });
    }
    if (events.length > 0) await admin.from("cleaning_events").insert(events);

    return {
      ok: true,
      // El teléfono recién cargado en la ficha no está en las estadías que se leyeron antes.
      task: {
        ...(saved as unknown as CleaningTask & { unit: UnitRef }),
        stays: contact.savedGuestPhone ? await staysFor(org, task) : stays,
      },
      created,
      savedGuestPhone: contact.savedGuestPhone,
    };
  } catch (err) {
    console.error("[cleaning-brief/saveCleaningBrief]", (err as Error).message);
    return { ok: false, error: RETRY };
  }
}

async function createTask(
  org: OrgContext,
  userId: string,
  unitId: string,
  pick: Extract<BookingCleaning, { kind: "create" }>,
): Promise<CleaningTask> {
  const { data, error } = await org.admin
    .from("cleaning_tasks")
    .insert({
      organization_id: org.organizationId,
      unit_id: unitId,
      booking_out_id: pick.bookingOutId,
      scheduled_for: zonedTimeToUtc(pick.date, pick.time, org.timezone).toISOString(),
      status: "pendiente",
      checklist: await checklistForOrg(org.admin, org.organizationId),
    })
    .select("*")
    .single();
  if (error) throw new Error(error.message);
  await org.admin.from("cleaning_events").insert({
    cleaning_task_id: data.id,
    organization_id: org.organizationId,
    actor_id: userId,
    event_type: "created",
    to_status: "pendiente",
    metadata: { source: "brief", booking_out_id: pick.bookingOutId },
  });
  return data as CleaningTask;
}

type ContactColumns = Pick<BriefFields, "contact_booking_id" | "contact_name" | "contact_phone">;

/**
 * El teléfono vive en la ficha del huésped y la nota lo lee de ahí. Si la ficha no
 * lo tiene (casi todo lo de Booking) y se escribe acá, se guarda en la ficha: es
 * el mismo dato que después hace falta para todo lo demás.
 */
async function resolveContactColumns(
  org: OrgContext,
  unitId: string,
  contact: z.output<typeof briefSchema>["contact"],
): Promise<{ ok: true; columns: ContactColumns; savedGuestPhone: boolean } | { ok: false; error: string }> {
  if (contact.kind === "ninguno") {
    return {
      ok: true,
      columns: { contact_booking_id: null, contact_name: null, contact_phone: null },
      savedGuestPhone: false,
    };
  }
  if (contact.kind === "otro") {
    return {
      ok: true,
      columns: { contact_booking_id: null, contact_name: contact.name, contact_phone: contact.phone },
      savedGuestPhone: false,
    };
  }

  const { data, error } = await org.admin
    .from("bookings")
    .select("id, guest:guests(id, phone)")
    .eq("id", contact.bookingId)
    .eq("organization_id", org.organizationId)
    .eq("unit_id", unitId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return { ok: false, error: "Esa reserva ya no está en este depto. Volvé a elegir el contacto." };

  const guest = (data as unknown as { guest: { id: string; phone: string | null } | null }).guest;
  const onFile = usablePhone(guest?.phone);
  const typed = usablePhone(contact.phone);
  if (!onFile && !typed) return { ok: false, error: "Falta el teléfono del huésped." };

  let savedGuestPhone = false;
  if (guest && !onFile && typed) {
    const digits = contactWhatsapp(typed);
    const { error: guestError } = await org.admin
      .from("guests")
      .update({ phone: typed, phone_e164: digits ? `+${digits}` : null })
      .eq("id", guest.id)
      .eq("organization_id", org.organizationId);
    if (guestError) console.error("[cleaning-brief/guestPhone]", guestError.message);
    else savedGuestPhone = true;
  }
  return {
    ok: true,
    columns: {
      contact_booking_id: contact.bookingId,
      contact_name: null,
      contact_phone: typed && !onFile && !savedGuestPhone ? typed : null,
    },
    savedGuestPhone,
  };
}

// ─── ¿La vio? ───────────────────────────────────────────────────────────────

/**
 * La persona asignada tuvo la nota en pantalla. Lo dispara sola la lista del
 * celular: pedirle a quien está limpiando que toque «leído» es pedirle de más.
 */
export async function markCleaningBriefSeen(taskId: string): Promise<{ ok: boolean }> {
  const session = await requireSession();
  const { organization } = await getCurrentOrg();
  if (!z.string().uuid().safeParse(taskId).success) return { ok: false };
  const { error } = await createAdminClient()
    .from("cleaning_tasks")
    .update({ brief_seen_at: new Date().toISOString(), brief_seen_by: session.userId })
    .eq("id", taskId)
    .eq("organization_id", organization.id)
    // Sólo cuenta la persona a la que se la asignaron.
    .eq("assigned_to", session.userId)
    .in("status", ["pendiente", "en_progreso"]);
  if (error) console.error("[cleaning-brief/markCleaningBriefSeen]", error.message);
  return { ok: !error };
}
