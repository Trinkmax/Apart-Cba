/**
 * Lecturas de limpieza que comparten varias acciones. Reciben el cliente de
 * service role ya creado: acá no se decide quién puede ver qué.
 */

import type { createAdminClient } from "@/lib/supabase/server";
import { addDaysYmd, todayYmdInTz, ymdInTz } from "@/lib/dates";
import { CHECKOUT_BOOKING_STATUSES } from "./cleanliness";
import { DEFAULT_CHECKLIST } from "./default-checklist";
import { pickStays, type CleaningStays, type StayRow } from "./brief";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Plantilla de checklist de la organización, o la lista por defecto si todavía
 * no la editaron. Cada limpieza guarda SU copia: cambiar la plantilla no
 * reescribe las que ya se hicieron.
 */
export async function checklistForOrg(
  admin: Admin,
  organizationId: string,
): Promise<{ item: string; done: boolean }[]> {
  const { data } = await admin
    .from("organizations")
    .select("cleaning_checklist")
    .eq("id", organizationId)
    .maybeSingle();
  const items = (data?.cleaning_checklist as string[] | null) ?? [];
  const base = items.length > 0 ? items : DEFAULT_CHECKLIST;
  return base.map((item) => ({ item, done: false }));
}

// ─── Quién sale y quién entra ───────────────────────────────────────────────

const STAY_SELECT =
  "id, unit_id, status, source, check_in_date, check_in_time, check_out_date, check_out_time, guests_count, guest:guests(full_name, phone)";

/**
 * Sólo se buscan las estadías de las limpiezas recientes: hay organizaciones con
 * decenas de tareas viejas sin cerrar, y traer las reservas de todas choca con el
 * tope de 1000 filas de Supabase (cortaría justo las próximas entradas).
 */
const LOOK_BACK_DAYS = 14;
/** Más lejos que esto, quién entra después ya no dice nada sobre esta limpieza. */
const LOOK_AHEAD_DAYS = 60;

export interface TaskForStays {
  id: string;
  unit_id: string;
  booking_out_id: string | null;
  scheduled_for: string;
}

/**
 * Quién sale, quién sigue y quién entra en cada limpieza, por id de tarea.
 *
 * Si la lectura falla devuelve un mapa vacío: la lista de limpiezas tiene que
 * salir igual, con lo que escribió la administración.
 */
export async function loadCleaningStays(
  admin: Admin,
  organizationId: string,
  timezone: string,
  tasks: TaskForStays[],
): Promise<Map<string, CleaningStays>> {
  const today = todayYmdInTz(timezone);
  const oldest = addDaysYmd(today, -LOOK_BACK_DAYS);
  const recent = tasks
    .map((t) => ({ ...t, date: ymdInTz(new Date(t.scheduled_for), timezone) }))
    .filter((t) => t.date >= oldest);
  const result = new Map<string, CleaningStays>();
  if (recent.length === 0) return result;

  const unitIds = [...new Set(recent.map((t) => t.unit_id))];
  const outIds = [...new Set(recent.flatMap((t) => (t.booking_out_id ? [t.booking_out_id] : [])))];
  const dates = recent.map((t) => t.date).sort();

  const [aroundRes, leavingRes] = await Promise.all([
    admin
      .from("bookings")
      .select(STAY_SELECT)
      .eq("organization_id", organizationId)
      .eq("is_block", false)
      .in("status", [...CHECKOUT_BOOKING_STATUSES])
      .in("unit_id", unitIds)
      .gte("check_out_date", dates[0])
      .lte("check_in_date", addDaysYmd(dates[dates.length - 1], LOOK_AHEAD_DAYS))
      .order("check_in_date"),
    // Aparte: una limpieza pasada para otro día es de una salida anterior.
    outIds.length > 0
      ? admin
          .from("bookings")
          .select(STAY_SELECT)
          .eq("organization_id", organizationId)
          .in("status", [...CHECKOUT_BOOKING_STATUSES])
          .in("id", outIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const error = aroundRes.error ?? leavingRes.error;
  if (error) {
    console.error("[cleaning/loadCleaningStays]", error.message);
    return result;
  }

  const byId = new Map<string, StayRow>();
  for (const r of [...(aroundRes.data ?? []), ...(leavingRes.data ?? [])] as unknown as StayRow[]) {
    byId.set(r.id, r);
  }
  const byUnit = new Map<string, StayRow[]>();
  for (const r of byId.values()) {
    const list = byUnit.get(r.unit_id);
    if (list) list.push(r);
    else byUnit.set(r.unit_id, [r]);
  }
  for (const t of recent) result.set(t.id, pickStays(t, t.date, byUnit.get(t.unit_id) ?? []));
  return result;
}
