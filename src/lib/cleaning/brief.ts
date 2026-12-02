/**
 * La nota para limpieza: lo que necesita saber quien va a limpiar un depto.
 *
 * Pedido de Viaggiato (02/12/2026): el contacto del huésped, para cuántos tiene
 * que quedar listo y qué pasa con las llaves (las recibe, las coordinamos, dónde
 * quedan). Antes lo escribían en `notes` y la pantalla del celular no lo mostraba.
 *
 * Dos mitades:
 * - Lo que el calendario ya sabe (quién sale, quién entra, cuánto tiempo hay en el
 *   medio) se CALCULA al leer. Si la reserva se mueve, la nota no queda vieja.
 * - Lo que sólo sabe una persona (llaves, a quién llamar, para cuántos si la OTA
 *   no lo dijo) se guarda en la tarea de limpieza.
 *
 * Funciones puras: las usan el servidor, el tablero en vivo, el PDF y los tests.
 */

import { addDaysYmd } from "@/lib/dates";
import { toWhatsappDigits } from "@/lib/marketplace/staff-helpers";
import {
  isOpenCleaning,
  isStayContinuation,
  type CleanlinessStay,
  type CleanlinessTask,
} from "./cleanliness";
import type {
  BookingSource,
  BookingStatus,
  CleaningKeysPickup,
  CleaningTask,
  UnitRef,
} from "@/lib/types/database";

export const KEYS_PICKUP = ["recibe", "dejan", "coordinamos"] as const satisfies readonly CleaningKeysPickup[];

/** Tope de «para cuántos»: el mismo del CHECK de la base. */
export const MAX_PREP_GUESTS = 40;

// ─── Las estadías alrededor de la limpieza ──────────────────────────────────

/** Una reserva como la trae la base. */
export interface StayRow {
  id: string;
  unit_id: string;
  status: BookingStatus;
  source: BookingSource;
  check_in_date: string;
  check_in_time: string | null;
  check_out_date: string;
  check_out_time: string | null;
  guests_count: number | null;
  guest: { full_name: string | null; phone: string | null } | null;
}

/** Lo que a la limpieza le importa de una reserva. */
export interface BriefStay {
  booking_id: string;
  guest_name: string | null;
  /** `null` si no hay, no sirve o quien mira no tiene que verlo. */
  phone: string | null;
  /** `null` = no se sabe. Ver `knownGuestsCount`. */
  guests_count: number | null;
  checked_out: boolean;
  check_in_date: string;
  check_in_time: string | null;
  check_out_date: string;
  check_out_time: string | null;
}

export interface CleaningStays {
  /** Quien se va: la reserva que generó esta limpieza. */
  leaving: BriefStay | null;
  /** Hay alguien adentro y no se va: un repaso en el medio de la estadía. */
  staying: BriefStay | null;
  /** Para quién se deja listo. */
  arriving: BriefStay | null;
}

export const NO_STAYS: CleaningStays = { leaving: null, staying: null, arriving: null };

/**
 * Cuántos son, sólo si alguien lo dijo. El calendario de Airbnb y de Booking no
 * trae la cantidad y la reserva se crea con 1: en Apart CBA son 64 de 75 de
 * Airbnb. Mostrar «dejar para 1» ahí es mandar a armar una cama para una familia.
 */
export function knownGuestsCount(stay: Pick<StayRow, "source" | "guests_count">): number | null {
  const n = stay.guests_count ?? 0;
  if (n < 1) return null;
  if (n === 1 && (stay.source === "airbnb" || stay.source === "booking")) return null;
  return n;
}

/** Un teléfono con menos cifras que esto es un dato a medio cargar («+54»). */
const MIN_PHONE_DIGITS = 6;

export function usablePhone(raw: string | null | undefined): string | null {
  const text = (raw ?? "").trim();
  return text.replace(/\D/g, "").length >= MIN_PHONE_DIGITS ? text : null;
}

function toBriefStay(row: StayRow): BriefStay {
  return {
    booking_id: row.id,
    guest_name: row.guest?.full_name?.trim() || null,
    phone: usablePhone(row.guest?.phone),
    guests_count: knownGuestsCount(row),
    checked_out: row.status === "check_out",
    check_in_date: row.check_in_date,
    check_in_time: row.check_in_time,
    check_out_date: row.check_out_date,
    check_out_time: row.check_out_time,
  };
}

/**
 * Quién sale, quién sigue y quién entra, para una limpieza de ese depto ese día.
 * Espera sólo las reservas vivas de la unidad (sin canceladas ni cierres).
 */
export function pickStays(
  task: { unit_id: string; booking_out_id: string | null },
  /** Día local de la limpieza (YYYY-MM-DD). */
  date: string,
  rows: StayRow[],
): CleaningStays {
  const unit = rows.filter((r) => r.unit_id === task.unit_id);
  const leaving =
    unit.find((r) => r.id === task.booking_out_id) ??
    // Una tarea creada a mano el día de una salida es la limpieza de esa salida.
    unit.find((r) => r.check_out_date === date) ??
    null;
  const staying = leaving
    ? null
    : (unit.find(
        (r) => r.status !== "check_out" && r.check_in_date < date && r.check_out_date > date,
      ) ?? null);

  let arriving: StayRow | null = null;
  if (!staying) {
    // Salida anticipada: la limpieza es antes de la fecha de salida de la reserva.
    const from = leaving && leaving.check_out_date < date ? leaving.check_out_date : date;
    arriving =
      unit
        .filter((r) => r.id !== leaving?.id && r.status !== "check_out" && r.check_in_date >= from)
        .sort((a, b) => a.check_in_date.localeCompare(b.check_in_date))[0] ?? null;
  }
  return {
    leaving: leaving && toBriefStay(leaving),
    staying: staying && toBriefStay(staying),
    arriving: arriving && toBriefStay(arriving),
  };
}

/** Para quién se deja listo: quien entra o, en un repaso, quien sigue adentro. */
export function prepTarget(stays: CleaningStays): BriefStay | null {
  return stays.staying ?? stays.arriving;
}

// ─── Lo que cargó una persona ───────────────────────────────────────────────

export type BriefFields = Pick<
  CleaningTask,
  | "prep_guests"
  | "booking_in_id"
  | "keys_pickup"
  | "keys_pickup_detail"
  | "keys_dropoff"
  | "contact_booking_id"
  | "contact_name"
  | "contact_phone"
  | "notes"
>;

/** Columnas de `cleaning_tasks` que arman la nota, para un `select`. */
export const BRIEF_SELECT =
  "prep_guests, booking_in_id, keys_pickup, keys_pickup_detail, keys_dropoff, contact_booking_id, contact_name, contact_phone, notes, brief_updated_at, brief_seen_at, brief_seen_by";

const clean = (v: string | null | undefined): string | null => v?.trim() || null;

/** ¿Alguien escribió algo, más allá de lo que sale del calendario? */
export function hasWrittenBrief(task: BriefFields): boolean {
  return Boolean(
    task.prep_guests ||
      task.keys_pickup ||
      clean(task.keys_dropoff) ||
      task.contact_booking_id ||
      clean(task.contact_phone) ||
      clean(task.notes),
  );
}

export interface BriefPrep {
  /** `null` = nadie lo sabe todavía. */
  count: number | null;
  origin: "nota" | "reserva" | null;
  /** La nota se cargó para una reserva que ya no es la que entra. */
  outdated: boolean;
  /** Lo que dice la reserva, si es distinto de la nota. */
  bookingSays: number | null;
}

/**
 * Para cuántos dejarlo listo. Lo que escribió una persona le gana a la reserva,
 * salvo que haya cambiado quién entra: «para 4» era para esa familia, y si ahora
 * entra otra reserva que dice 5, dejarlo para 4 es dejarlo mal.
 */
export function resolvePrep(task: BriefFields, stays: CleaningStays): BriefPrep {
  const target = prepTarget(stays);
  const known = target?.guests_count ?? null;
  if (!task.prep_guests) {
    return { count: known, origin: known ? "reserva" : null, outdated: false, bookingSays: null };
  }
  const outdated = Boolean(task.booking_in_id) && task.booking_in_id !== (target?.booking_id ?? null);
  if (outdated && known) {
    return { count: known, origin: "reserva", outdated, bookingSays: null };
  }
  return {
    count: task.prep_guests,
    origin: "nota",
    outdated,
    bookingSays: known && known !== task.prep_guests ? known : null,
  };
}

export interface BriefContact {
  name: string | null;
  phone: string;
  who: "sale" | "sigue" | "entra" | "otro";
}

/**
 * El contacto que la administración decidió pasar, y ninguno más. Si era de una
 * reserva que ya no sale ni entra (se canceló, se movió), no se muestra.
 */
export function resolveContact(task: BriefFields, stays: CleaningStays): BriefContact | null {
  const typed = usablePhone(task.contact_phone);
  if (task.contact_booking_id) {
    const roles = [
      ["sale", stays.leaving],
      ["sigue", stays.staying],
      ["entra", stays.arriving],
    ] as const;
    for (const [who, stay] of roles) {
      if (stay?.booking_id !== task.contact_booking_id) continue;
      // Manda la ficha: lo escrito en la nota es para cuando no lo tiene.
      const phone = stay.phone ?? typed;
      return phone ? { name: stay.guest_name, phone, who } : null;
    }
    return null;
  }
  return typed ? { name: clean(task.contact_name), phone: typed, who: "otro" } : null;
}

/** Se eligió pasar un contacto y hoy no se puede mostrar: la oficina lo tiene que saber. */
export function contactProblem(task: BriefFields, stays: CleaningStays): string | null {
  if (!task.contact_booking_id || resolveContact(task, stays)) return null;
  const known = [stays.leaving, stays.staying, stays.arriving].some(
    (s) => s?.booking_id === task.contact_booking_id,
  );
  return known
    ? "Falta el teléfono del huésped."
    : "El huésped de este contacto ya no sale ni entra en esta limpieza.";
}

export interface CleaningBrief {
  stays: CleaningStays;
  prep: BriefPrep;
  keys: { pickup: CleaningKeysPickup | null; detail: string | null; dropoff: string | null } | null;
  contact: BriefContact | null;
  note: string | null;
  /** Hay algo escrito por una persona. */
  written: boolean;
}

export function buildBrief(task: BriefFields, stays: CleaningStays): CleaningBrief {
  const detail = task.keys_pickup ? clean(task.keys_pickup_detail) : null;
  const dropoff = clean(task.keys_dropoff);
  return {
    stays,
    prep: resolvePrep(task, stays),
    keys: task.keys_pickup || dropoff ? { pickup: task.keys_pickup, detail, dropoff } : null,
    contact: resolveContact(task, stays),
    note: clean(task.notes),
    written: hasWrittenBrief(task),
  };
}

/** ¿Hay algo para mostrar en un renglón, o sólo quién sale? */
export function briefHasSummary(brief: CleaningBrief): boolean {
  return Boolean(
    brief.stays.arriving || brief.prep.count || brief.keys || brief.contact || brief.note,
  );
}

/**
 * Lo que puede recibir el navegador de quien limpia: su rol no ve huéspedes, así
 * que los teléfonos que nadie decidió compartir no salen del servidor.
 */
export function staysForCleaner(task: BriefFields, stays: CleaningStays): CleaningStays {
  const strip = (stay: BriefStay | null): BriefStay | null =>
    stay && stay.booking_id !== task.contact_booking_id ? { ...stay, phone: null } : stay;
  return {
    leaving: strip(stays.leaving),
    staying: strip(stays.staying),
    arriving: strip(stays.arriving),
  };
}

/**
 * La nota sin ningún teléfono, para el Parte diario: lo abre todo el equipo, queda
 * guardado y sale como PDF por WhatsApp. El número lo ve quien limpia, en su lista.
 */
export function briefWithoutPhones(brief: CleaningBrief): CleaningBrief {
  const strip = (stay: BriefStay | null) => stay && { ...stay, phone: null };
  return {
    ...brief,
    contact: null,
    stays: {
      leaving: strip(brief.stays.leaving),
      staying: strip(brief.stays.staying),
      arriving: strip(brief.stays.arriving),
    },
  };
}

// ─── ¿La vio? ───────────────────────────────────────────────────────────────

export type BriefReceipt =
  | { state: "sin_nota" }
  | { state: "sin_asignar" }
  | { state: "sin_ver" }
  | { state: "vista"; at: string };

/**
 * ¿La persona asignada vio la ÚLTIMA versión? Si la nota cambió después o la
 * tarea pasó a otra persona, no: ésa todavía no la leyó.
 */
export function briefReceipt(
  task: BriefFields &
    Pick<CleaningTask, "assigned_to" | "brief_updated_at" | "brief_seen_at" | "brief_seen_by">,
): BriefReceipt {
  if (!hasWrittenBrief(task)) return { state: "sin_nota" };
  if (!task.assigned_to) return { state: "sin_asignar" };
  const seen =
    task.brief_seen_at !== null &&
    task.brief_seen_by === task.assigned_to &&
    (task.brief_updated_at === null ||
      new Date(task.brief_seen_at).getTime() >= new Date(task.brief_updated_at).getTime());
  return seen ? { state: "vista", at: task.brief_seen_at as string } : { state: "sin_ver" };
}

// ─── El tiempo entre que uno sale y otro entra ──────────────────────────────

/** Con menos de esto entre la salida y la entrada, es lo primero que hay que hacer. */
export const TIGHT_WINDOW_MINUTES = 180;

export interface CleaningWindow {
  /** "3 h", "4 h 30", "2 días". */
  label: string;
  tight: boolean;
}

function minutesOf(time: string | null): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(time ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Cuánto tiempo hay para dejarlo listo. `null` si no entra nadie o no se sabe. */
export function cleaningWindow(stays: CleaningStays): CleaningWindow | null {
  const { leaving, arriving } = stays;
  if (!leaving || !arriving) return null;
  const days = daysBetween(leaving.check_out_date, arriving.check_in_date);
  if (days > 0) return { label: days === 1 ? "1 día" : `${days} días`, tight: false };
  const out = minutesOf(leaving.check_out_time);
  const entry = minutesOf(arriving.check_in_time);
  if (out === null || entry === null) return { label: "El mismo día", tight: true };
  const minutes = entry - out;
  if (minutes <= 0) return { label: "Sin margen", tight: true };
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return {
    label: h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m}`,
    tight: minutes <= TIGHT_WINDOW_MINUTES,
  };
}

// ─── Textos ─────────────────────────────────────────────────────────────────

const WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

/** "hoy", "mañana", "ayer" o "vie 5/12". Fechas de calendario, sin zona horaria. */
export function dayLabel(ymd: string, today: string): string {
  if (ymd === today) return "hoy";
  if (ymd === addDaysYmd(today, 1)) return "mañana";
  if (ymd === addDaysYmd(today, -1)) return "ayer";
  const [y, m, d] = ymd.split("-").map(Number);
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d}/${m}`;
}

export function hhmm(time: string | null): string | null {
  return /^\d{2}:\d{2}/.test(time ?? "") ? (time as string).slice(0, 5) : null;
}

/** "Juan Carlos" de "Juan Carlos Pérez Moreno": lo que entra en una punta de la tarjeta. */
export function shortName(name: string | null): string | null {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  let out = words[0];
  for (const w of words.slice(1)) {
    if (`${out} ${w}`.length > 18) break;
    out = `${out} ${w}`;
  }
  return out;
}

export function peopleLabel(n: number): string {
  return n === 1 ? "1 persona" : `${n} personas`;
}

/**
 * «Dejar para 4» es una orden: sólo si la dio una persona. Lo que sale de la
 * reserva se dice como dato («Entran 5»), para no contradecir a una nota escrita a
 * mano: en JAC (Viaggiato) la reserva decía 5 y habían pedido dejarlo para 4.
 */
export function prepText(brief: Pick<CleaningBrief, "prep" | "stays">): string | null {
  const { count, origin } = brief.prep;
  if (!count) return null;
  if (origin === "nota") return `Dejar para ${peopleLabel(count)}`;
  if (brief.stays.staying) return count === 1 ? "Hay 1 persona" : `Son ${peopleLabel(count)}`;
  return count === 1 ? "Entra 1 persona" : `Entran ${peopleLabel(count)}`;
}

/** Para un renglón: "Para 4" (lo pidieron) o "5 personas" (lo dice la reserva). */
export function prepShort(prep: BriefPrep): string | null {
  if (!prep.count) return null;
  return prep.origin === "nota" ? `Para ${prep.count}` : peopleLabel(prep.count);
}

export function nightsLabel(stay: Pick<BriefStay, "check_in_date" | "check_out_date">): string {
  const n = Math.max(1, daysBetween(stay.check_in_date, stay.check_out_date));
  return n === 1 ? "1 noche" : `${n} noches`;
}

const join = (parts: Array<string | null | undefined>, sep = " · ") => parts.filter(Boolean).join(sep);

export interface RouteEnd {
  title: string;
  detail: string | null;
}

/** La punta de quien está o se va. */
export function departureEnd(stays: CleaningStays, date: string, today: string): RouteEnd {
  const { leaving, staying } = stays;
  if (leaving) {
    const name = shortName(leaving.guest_name);
    if (leaving.checked_out) return { title: "Ya se fue", detail: name };
    const time = hhmm(leaving.check_out_time);
    // El día sólo si no es el de la limpieza: ése ya está arriba de la tarjeta.
    const day = leaving.check_out_date === date ? null : dayLabel(leaving.check_out_date, today);
    return { title: join(["Sale", day, time], " "), detail: name };
  }
  if (staying) {
    return {
      title: "Sigue adentro",
      detail: join([shortName(staying.guest_name), `hasta ${dayLabel(staying.check_out_date, today)}`]),
    };
  }
  return { title: "Está libre", detail: null };
}

/** La punta de quien entra. `null` en un repaso: no entra nadie. */
export function arrivalEnd(stays: CleaningStays, today: string): RouteEnd | null {
  if (stays.staying) return null;
  const { arriving } = stays;
  if (!arriving) return { title: "Sin reserva después", detail: null };
  const verb = arriving.check_in_date < today ? "Entró" : "Entra";
  return {
    title: join([verb, dayLabel(arriving.check_in_date, today), hhmm(arriving.check_in_time)], " "),
    detail: join([shortName(arriving.guest_name), nightsLabel(arriving)]),
  };
}

/** Desde dónde se lee: a quien limpia se le habla de vos. */
export type BriefVoice = { to: "limpieza" } | { to: "oficina"; cleanerName: string | null };

export function keysPickupText(pickup: CleaningKeysPickup, voice: BriefVoice): string {
  if (pickup === "dejan") return "El huésped deja las llaves";
  if (voice.to === "limpieza") {
    return pickup === "recibe"
      ? "El huésped te da las llaves"
      : "Las llaves las coordinamos nosotros";
  }
  return pickup === "recibe"
    ? `${voice.cleanerName ?? "Quien limpia"} recibe las llaves`
    : "Coordinamos las llaves nosotros";
}

/** "En portería" → "en portería" para seguir una frase, sin tocar un nombre propio. */
export function afterColon(text: string): string {
  return /^(en|adentro|afuera|abajo|arriba|sobre|debajo|detrás|donde|con|al|a|la|el|las|los|se|que)(?![\p{L}\d])/iu.test(text)
    ? text.charAt(0).toLowerCase() + text.slice(1)
    : text;
}

/** Todo lo de las llaves en un renglón, para una lista o el PDF. */
export function keysSummary(keys: NonNullable<CleaningBrief["keys"]>, voice: BriefVoice): string {
  const pickup = keys.pickup
    ? join([keysPickupText(keys.pickup, voice), keys.detail && afterColon(keys.detail)], ": ")
    : null;
  const leave = voice.to === "limpieza" ? "dejalas" : "dejarlas";
  const dropoff = keys.dropoff ? `Al terminar, ${leave} ${afterColon(keys.dropoff)}` : null;
  return join([pickup, dropoff], ". ");
}

const WHO_LABEL: Record<BriefContact["who"], string> = {
  sale: "sale",
  sigue: "está adentro",
  entra: "entra",
  otro: "",
};

export function contactWhoLabel(who: BriefContact["who"]): string {
  return WHO_LABEL[who];
}

/**
 * Dígitos para wa.me, o "" si no alcanza para abrir un chat. En las fichas hay de
 * todo: con +54, sin código de país, con el 15, y con caracteres invisibles
 * pegados desde WhatsApp.
 */
export function contactWhatsapp(raw: string): string {
  const compact = raw.replace(/[^\d+]/g, "");
  let digits: string;
  if (compact.startsWith("+")) {
    // Con código de país se respeta el que pusieron; a Argentina le falta el 9.
    digits = compact.replace(/\D/g, "");
    if (digits.length === 12 && digits.startsWith("54") && digits[2] !== "9") {
      digits = `549${digits.slice(2)}`;
    }
  } else {
    digits = toWhatsappDigits(compact);
  }
  return digits.length >= 10 && digits.length <= 15 ? digits : "";
}

export function contactTel(raw: string): string {
  return `tel:${raw.replace(/[^\d+]/g, "")}`;
}

/** "Jacarandá 123 · Torre 2 · Piso 4 · Depto B": cómo llegar, en un renglón. */
export function unitWhere(
  unit: Pick<UnitRef, "address" | "neighborhood" | "tower" | "floor" | "apartment">,
): string | null {
  return (
    join([
      clean(unit.address) ?? clean(unit.neighborhood),
      clean(unit.tower) && `Torre ${clean(unit.tower)}`,
      clean(unit.floor) && `Piso ${clean(unit.floor)}`,
      clean(unit.apartment) && `Depto ${clean(unit.apartment)}`,
    ]) || null
  );
}

/**
 * La nota como mensaje, para mandarla por WhatsApp: en varias organizaciones quien
 * limpia no usa el sistema. Sin emojis: `wa.me?text=` los rompe en iPhone.
 */
export function briefMessage({
  unitLabel,
  address,
  date,
  today,
  brief,
}: {
  unitLabel: string;
  address: string | null;
  date: string;
  today: string;
  brief: CleaningBrief;
}): string {
  const voice: BriefVoice = { to: "limpieza" };
  const lines: string[] = [`*${unitLabel}* (limpieza de ${dayLabel(date, today)})`];
  if (address) lines.push(address);
  lines.push("");

  const line = (end: RouteEnd) => join([end.title, end.detail], ", ");
  lines.push(line(departureEnd(brief.stays, date, today)));
  const arrival = arrivalEnd(brief.stays, today);
  if (arrival) lines.push(line(arrival));
  const people = prepText(brief);
  if (people) lines.push(`${people}.`);

  if (brief.keys) {
    const { pickup, detail, dropoff } = brief.keys;
    if (pickup) lines.push(`${join([keysPickupText(pickup, voice), detail && afterColon(detail)], ": ")}.`);
    if (dropoff) lines.push(`Al terminar, dejá las llaves ${afterColon(dropoff)}.`);
  }
  if (brief.contact) {
    const who = contactWhoLabel(brief.contact.who);
    lines.push(
      `Contacto: ${join([brief.contact.name, who ? `(${who})` : null, brief.contact.phone], " ")}`,
    );
  }
  if (brief.note) lines.push("", brief.note);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\.\.(?=\n|$)/g, ".").trim();
}

// ─── Desde una reserva, ¿qué limpieza es? ───────────────────────────────────

/** `entra`: la de antes de que llegue. `sale`: la de cuando se va. */
export type BookingMoment = "entra" | "sale";

export type BookingCleaning =
  | { kind: "task"; taskId: string }
  | {
      kind: "create";
      bookingOutId: string | null;
      date: string;
      time: string;
      /** `repaso`: ese depto ya está limpio; no hay una salida que la genere. */
      reason: "salida" | "repaso";
    }
  | { kind: "none"; reason: string };

type StayForTarget = CleanlinessStay & { check_out_time: string | null };

/**
 * Una reserva toca DOS limpiezas: la que se hace antes de que entre y la de
 * cuando se va. Las tareas las crea el cron recién el día anterior, pero lo que
 * hay que avisar («se va a las 7 y deja las llaves adentro») se sabe antes: si
 * todavía no hay tarea, acá se decide cuál crear.
 */
export function pickBookingCleaning({
  booking,
  stays,
  tasks,
  today,
  moment,
}: {
  booking: StayForTarget;
  /** Las demás reservas vivas de la unidad. */
  stays: StayForTarget[];
  /** Las limpiezas de la unidad. */
  tasks: CleanlinessTask[];
  today: string;
  moment: BookingMoment;
}): BookingCleaning {
  const others = stays.filter((s) => s.id !== booking.id && s.unit_id === booking.unit_id);
  const open = tasks.filter((t) => isOpenCleaning(t.status));

  if (moment === "sale") {
    if (others.some((next) => isStayContinuation(booking, next))) {
      return { kind: "none", reason: "Sigue el mismo huésped: ese día no hay salida ni limpieza." };
    }
    const mine =
      open.find((t) => t.booking_out_id === booking.id) ??
      open.find((t) => t.scheduled_date === booking.check_out_date);
    if (mine) return { kind: "task", taskId: mine.id };
    const done = tasks.some(
      (t) =>
        t.booking_out_id === booking.id &&
        t.status !== "cancelada" &&
        t.scheduled_date >= booking.check_out_date,
    );
    if (done) return { kind: "none", reason: "La limpieza de esta salida ya está hecha." };
    if (booking.check_out_date < today) return { kind: "none", reason: "Esta salida ya pasó." };
    return {
      kind: "create",
      bookingOutId: booking.id,
      date: booking.check_out_date,
      time: hhmm(booking.check_out_time) ?? "11:00",
      reason: "salida",
    };
  }

  if (booking.check_in_date < today) return { kind: "none", reason: "Este huésped ya entró." };
  const prev =
    others
      .filter((s) => s.check_out_date <= booking.check_in_date)
      .sort((a, b) => b.check_out_date.localeCompare(a.check_out_date))[0] ?? null;
  if (prev && isStayContinuation(prev, booking)) {
    return { kind: "none", reason: "Es el mismo huésped que ya está: no se limpia en el medio." };
  }
  // Una tarea vieja sin cerrar de otra salida no es la de esta entrada.
  const week = addDaysYmd(today, -7);
  const floor = prev && prev.check_out_date > week ? prev.check_out_date : week;
  const before = open
    .filter(
      (t) =>
        t.scheduled_date <= booking.check_in_date &&
        (t.scheduled_date >= floor || (prev !== null && t.booking_out_id === prev.id)),
    )
    .sort((a, b) => b.scheduled_date.localeCompare(a.scheduled_date))[0];
  if (before) return { kind: "task", taskId: before.id };
  const prevDone =
    prev !== null &&
    tasks.some(
      (t) =>
        t.booking_out_id === prev.id &&
        (t.status === "completada" || t.status === "verificada") &&
        t.scheduled_date >= prev.check_out_date,
    );
  if (prev && prev.status !== "check_out" && prev.check_out_date >= today && !prevDone) {
    return {
      kind: "create",
      bookingOutId: prev.id,
      date: prev.check_out_date,
      time: hhmm(prev.check_out_time) ?? "11:00",
      reason: "salida",
    };
  }
  return {
    kind: "create",
    bookingOutId: null,
    date: booking.check_in_date,
    time: "10:00",
    reason: "repaso",
  };
}

/** Al abrir desde una reserva: si todavía no llegó, lo que importa es cómo la espera el depto. */
export function defaultBookingMoment(
  booking: Pick<CleanlinessStay, "status" | "check_in_date">,
  today: string,
): BookingMoment {
  const arrived = booking.status === "check_in" || booking.status === "check_out";
  return arrived || booking.check_in_date < today ? "sale" : "entra";
}
