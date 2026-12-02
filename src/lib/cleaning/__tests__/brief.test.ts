import { describe, expect, it } from "vitest";
import {
  afterColon,
  arrivalEnd,
  briefMessage,
  briefReceipt,
  buildBrief,
  cleaningWindow,
  contactProblem,
  contactWhatsapp,
  dayLabel,
  defaultBookingMoment,
  departureEnd,
  keysSummary,
  knownGuestsCount,
  NO_STAYS,
  pickBookingCleaning,
  pickStays,
  prepShort,
  prepText,
  resolveContact,
  resolvePrep,
  shortName,
  staysForCleaner,
  unitWhere,
  usablePhone,
  type BriefFields,
  type StayRow,
} from "../brief";
import type { CleanlinessStay, CleanlinessTask } from "../cleanliness";

const TODAY = "2026-12-02"; // miércoles
const UNIT = "jac";

function row(id: string, checkIn: string, checkOut: string, extra: Partial<StayRow> = {}): StayRow {
  return {
    id,
    unit_id: UNIT,
    status: "confirmada",
    source: "directo",
    check_in_date: checkIn,
    check_in_time: "14:00:00",
    check_out_date: checkOut,
    check_out_time: "10:00:00",
    guests_count: 2,
    guest: { full_name: "Juan Carlos Pérez", phone: "+5493515551234" },
    ...extra,
  };
}

function fields(extra: Partial<BriefFields> = {}): BriefFields {
  return {
    prep_guests: null,
    booking_in_id: null,
    keys_pickup: null,
    keys_pickup_detail: null,
    keys_dropoff: null,
    contact_booking_id: null,
    contact_name: null,
    contact_phone: null,
    notes: null,
    ...extra,
  };
}

const out = row("sale", "2026-11-28", "2026-12-02", { status: "check_in", check_out_time: "12:00:00" });
const incoming = row("entra", "2026-12-02", "2026-12-04", {
  source: "airbnb",
  guests_count: 1,
  check_in_time: "15:00:00",
  guest: { full_name: "María González", phone: "351 555 9876" },
});

describe("pickStays", () => {
  it("encuentra quién sale y quién entra alrededor de la limpieza", () => {
    const later = row("despues", "2026-12-10", "2026-12-12");
    const s = pickStays({ unit_id: UNIT, booking_out_id: "sale" }, TODAY, [later, incoming, out]);
    expect(s.leaving?.booking_id).toBe("sale");
    expect(s.arriving?.booking_id).toBe("entra");
    expect(s.staying).toBeNull();
  });

  it("no mira otras unidades", () => {
    const other = row("otra", "2026-12-02", "2026-12-05", { unit_id: "lava" });
    expect(pickStays({ unit_id: UNIT, booking_out_id: null }, TODAY, [other])).toEqual(NO_STAYS);
  });

  it("un repaso en el medio de una estadía es para quien sigue adentro", () => {
    const mensual = row("mensual", "2026-11-01", "2026-12-31", { status: "check_in" });
    const s = pickStays({ unit_id: UNIT, booking_out_id: null }, TODAY, [mensual, row("enero", "2026-12-31", "2027-01-05")]);
    expect(s.staying?.booking_id).toBe("mensual");
    expect(s.arriving).toBeNull();
    expect(arrivalEnd(s, TODAY)).toBeNull();
    expect(departureEnd(s, TODAY, TODAY)).toEqual({ title: "Sigue adentro", detail: "Juan Carlos Pérez · hasta jue 31/12" });
  });

  it("limpieza pasada para el día siguiente: entra quien llegó desde la salida", () => {
    const s = pickStays({ unit_id: UNIT, booking_out_id: "sale" }, "2026-12-03", [out, incoming]);
    expect(s.arriving?.booking_id).toBe("entra");
  });

  it("salida anticipada: no toma como entrada a la misma reserva", () => {
    const early = row("sale", "2026-11-28", "2026-12-06", { status: "check_out" });
    const next = row("entra", "2026-12-06", "2026-12-08");
    const s = pickStays({ unit_id: UNIT, booking_out_id: "sale" }, TODAY, [early, next]);
    expect(s.leaving?.checked_out).toBe(true);
    expect(s.arriving?.booking_id).toBe("entra");
  });
});

describe("para cuántos", () => {
  it("el 1 de Airbnb y Booking es lo que pone el importador, no un dato", () => {
    expect(knownGuestsCount({ source: "airbnb", guests_count: 1 })).toBeNull();
    expect(knownGuestsCount({ source: "booking", guests_count: 1 })).toBeNull();
    expect(knownGuestsCount({ source: "booking", guests_count: 3 })).toBe(3);
    expect(knownGuestsCount({ source: "directo", guests_count: 1 })).toBe(1);
    expect(knownGuestsCount({ source: "directo", guests_count: null })).toBeNull();
  });

  const stays = pickStays({ unit_id: UNIT, booking_out_id: "sale" }, TODAY, [out, incoming]);
  const staysKnown = pickStays({ unit_id: UNIT, booking_out_id: "sale" }, TODAY, [out, { ...incoming, guests_count: 5 }]);

  it("sin nota, lo que dice la reserva; y si no lo dice, no se inventa", () => {
    expect(resolvePrep(fields(), staysKnown)).toMatchObject({ count: 5, origin: "reserva" });
    expect(resolvePrep(fields(), stays)).toMatchObject({ count: null, origin: null });
  });

  it("lo que escribió una persona le gana a la reserva", () => {
    const p = resolvePrep(fields({ prep_guests: 4, booking_in_id: "entra" }), staysKnown);
    expect(p).toEqual({ count: 4, origin: "nota", outdated: false, bookingSays: 5 });
  });

  it("si cambió quién entra, la nota de la reserva anterior no manda", () => {
    const p = resolvePrep(fields({ prep_guests: 4, booking_in_id: "otra-reserva" }), staysKnown);
    expect(p).toMatchObject({ count: 5, origin: "reserva", outdated: true });
    // Sin otro dato se muestra la nota, marcada.
    expect(resolvePrep(fields({ prep_guests: 4, booking_in_id: "otra-reserva" }), stays)).toMatchObject({
      count: 4,
      outdated: true,
    });
    expect(resolvePrep(fields({ prep_guests: 4, booking_in_id: "entra" }), NO_STAYS).outdated).toBe(true);
  });

  it("sólo es una orden si la dio una persona", () => {
    const nota = fields({ prep_guests: 4, booking_in_id: "entra" });
    expect(prepText(buildBrief(nota, staysKnown))).toBe("Dejar para 4 personas");
    expect(prepText(buildBrief(fields(), staysKnown))).toBe("Entran 5 personas");
    expect(prepText(buildBrief(fields(), stays))).toBeNull();
    expect(prepShort(resolvePrep(nota, staysKnown))).toBe("Para 4");
    expect(prepShort(resolvePrep(fields(), staysKnown))).toBe("5 personas");
  });

  it("una nota cargada sin reserva a la vista no se marca como vieja", () => {
    expect(resolvePrep(fields({ prep_guests: 4 }), stays)).toMatchObject({ count: 4, outdated: false });
  });
});

describe("contacto", () => {
  const stays = pickStays({ unit_id: UNIT, booking_out_id: "sale" }, TODAY, [out, incoming]);

  it("sólo el que se eligió compartir", () => {
    expect(resolveContact(fields(), stays)).toBeNull();
    expect(resolveContact(fields({ contact_booking_id: "sale" }), stays)).toEqual({
      name: "Juan Carlos Pérez",
      phone: "+5493515551234",
      who: "sale",
    });
    expect(resolveContact(fields({ contact_booking_id: "entra" }), stays)?.who).toBe("entra");
  });

  it("manda la ficha; el número de la nota es para cuando la ficha no lo tiene", () => {
    const f = fields({ contact_booking_id: "sale", contact_phone: "3516000000" });
    expect(resolveContact(f, stays)?.phone).toBe("+5493515551234");
    const noGuest = pickStays({ unit_id: UNIT, booking_out_id: "sale" }, TODAY, [{ ...out, guest: null }]);
    expect(resolveContact(f, noGuest)).toEqual({ name: null, phone: "3516000000", who: "sale" });
  });

  it("otro contacto (portería)", () => {
    expect(resolveContact(fields({ contact_name: "Portería", contact_phone: "3514001122" }), stays)).toEqual({
      name: "Portería",
      phone: "3514001122",
      who: "otro",
    });
  });

  it("un huésped que ya no sale ni entra no se muestra, y la oficina se entera", () => {
    const f = fields({ contact_booking_id: "cancelada" });
    expect(resolveContact(f, stays)).toBeNull();
    expect(contactProblem(f, stays)).toMatch(/ya no sale ni entra/);
    expect(contactProblem(fields({ contact_booking_id: "sale" }), stays)).toBeNull();
    const noPhone = pickStays({ unit_id: UNIT, booking_out_id: "sale" }, TODAY, [
      { ...out, guest: { full_name: "Ana", phone: "+54" } },
    ]);
    expect(contactProblem(fields({ contact_booking_id: "sale" }), noPhone)).toBe("Falta el teléfono del huésped.");
  });

  it("al celular de quien limpia no viajan los demás teléfonos", () => {
    const safe = staysForCleaner(fields({ contact_booking_id: "sale" }), stays);
    expect(safe.leaving?.phone).toBe("+5493515551234");
    expect(safe.arriving?.phone).toBeNull();
    expect(safe.arriving?.guest_name).toBe("María González");
    expect(staysForCleaner(fields(), stays).leaving?.phone).toBeNull();
  });

  it("teléfonos como están en las fichas → wa.me", () => {
    expect(contactWhatsapp("+5493515551234")).toBe("5493515551234");
    expect(contactWhatsapp("+54 351 555-1234")).toBe("5493515551234");
    expect(contactWhatsapp("3515551234")).toBe("5493515551234");
    expect(contactWhatsapp("0351 15 5551234")).toBe("5493515551234");
    expect(contactWhatsapp("‪+54 9 351 555‑1234‬")).toBe("5493515551234");
    expect(contactWhatsapp("+39 315 1234567")).toBe("393151234567");
    expect(contactWhatsapp("4771234")).toBe("");
    expect(usablePhone("+54")).toBeNull();
    expect(usablePhone("  351 555 ")).toBe("351 555");
  });
});

describe("el tiempo en el medio", () => {
  const win = (o: Partial<StayRow>, i: Partial<StayRow>) =>
    cleaningWindow(pickStays({ unit_id: UNIT, booking_out_id: "sale" }, TODAY, [{ ...out, ...o }, { ...incoming, ...i }]));

  it("mismo día: horas entre la salida y la entrada", () => {
    expect(win({}, {})).toEqual({ label: "3 h", tight: true });
    expect(win({ check_out_time: "10:00:00" }, { check_in_time: "15:30:00" })).toEqual({ label: "5 h 30", tight: false });
    expect(win({ check_out_time: "12:00:00" }, { check_in_time: "12:00:00" })).toEqual({ label: "Sin margen", tight: true });
    expect(win({ check_out_time: null }, {})).toEqual({ label: "El mismo día", tight: true });
  });

  it("otro día: cuántos días quedan libres", () => {
    expect(win({}, { check_in_date: "2026-12-03", check_out_date: "2026-12-05" })).toEqual({ label: "1 día", tight: false });
    expect(win({}, { check_in_date: "2026-12-07", check_out_date: "2026-12-09" })).toEqual({ label: "5 días", tight: false });
  });

  it("si no entra nadie no hay ventana", () => {
    expect(cleaningWindow(NO_STAYS)).toBeNull();
  });
});

describe("¿la vio?", () => {
  const base = {
    ...fields({ notes: "Cama extra" }),
    assigned_to: "luz",
    brief_updated_at: "2026-12-02T12:00:00Z",
    brief_seen_at: "2026-12-02T12:30:00+00:00",
    brief_seen_by: "luz",
  };
  it("vista sólo si es la última versión y la persona asignada", () => {
    expect(briefReceipt(base)).toEqual({ state: "vista", at: base.brief_seen_at });
    expect(briefReceipt({ ...base, brief_updated_at: "2026-12-02T13:00:00Z" }).state).toBe("sin_ver");
    expect(briefReceipt({ ...base, assigned_to: "brenda" }).state).toBe("sin_ver");
    expect(briefReceipt({ ...base, brief_seen_at: null }).state).toBe("sin_ver");
    expect(briefReceipt({ ...base, assigned_to: null }).state).toBe("sin_asignar");
    expect(briefReceipt({ ...base, notes: "  " }).state).toBe("sin_nota");
  });
});

describe("textos", () => {
  it("días y nombres", () => {
    expect(dayLabel("2026-12-02", TODAY)).toBe("hoy");
    expect(dayLabel("2026-12-03", TODAY)).toBe("mañana");
    expect(dayLabel("2026-12-01", TODAY)).toBe("ayer");
    expect(dayLabel("2026-12-05", TODAY)).toBe("sáb 5/12");
    expect(shortName("Juan Carlos Pérez Moreno")).toBe("Juan Carlos Pérez");
    expect(shortName("Maximiliano Schwarzenberger")).toBe("Maximiliano");
    expect(shortName("  ")).toBeNull();
  });

  it("puntas del recorrido", () => {
    const s = pickStays({ unit_id: UNIT, booking_out_id: "sale" }, TODAY, [out, incoming]);
    expect(departureEnd(s, TODAY, TODAY)).toEqual({ title: "Sale 12:00", detail: "Juan Carlos Pérez" });
    expect(arrivalEnd(s, TODAY)).toEqual({ title: "Entra hoy 15:00", detail: "María González · 2 noches" });
    const gone = pickStays({ unit_id: UNIT, booking_out_id: "sale" }, TODAY, [{ ...out, status: "check_out" }]);
    expect(departureEnd(gone, TODAY, TODAY).title).toBe("Ya se fue");
    expect(arrivalEnd(gone, TODAY)).toEqual({ title: "Sin reserva después", detail: null });
    expect(departureEnd(NO_STAYS, TODAY, TODAY)).toEqual({ title: "Está libre", detail: null });
  });

  it("cómo llegar, sin renglones a medio cargar", () => {
    const unit = { address: "Jacarandá 123 ", neighborhood: "Centro", tower: null, floor: "4", apartment: "B" };
    expect(unitWhere(unit)).toBe("Jacarandá 123 · Piso 4 · Depto B");
    expect(unitWhere({ ...unit, address: "", floor: null, apartment: " " })).toBe("Centro");
    expect(unitWhere({ address: null, neighborhood: null, tower: null, floor: null, apartment: null })).toBeNull();
  });

  it("las llaves, según quién lee", () => {
    const keys = { pickup: "recibe" as const, detail: "12 hs en la puerta", dropoff: "en la caja" };
    expect(keysSummary(keys, { to: "limpieza" })).toBe("El huésped te da las llaves: 12 hs en la puerta. Al terminar, dejalas en la caja");
    expect(keysSummary(keys, { to: "oficina", cleanerName: "Luz" })).toBe("Luz recibe las llaves: 12 hs en la puerta. Al terminar, dejarlas en la caja");
    expect(keysSummary({ pickup: null, detail: null, dropoff: "en la oficina" }, { to: "limpieza" })).toBe("Al terminar, dejalas en la oficina");
  });

  it("lo que se toca como respuesta sigue la frase; un nombre propio queda igual", () => {
    expect(afterColon("En portería")).toBe("en portería");
    expect(afterColon("Adentro, sobre la mesada")).toBe("adentro, sobre la mesada");
    expect(afterColon("12 hs")).toBe("12 hs");
    expect(afterColon("María del 4A")).toBe("María del 4A");
    expect(afterColon("Enrique, el portero")).toBe("Enrique, el portero");
  });

  it("un detalle de llaves sin opción elegida no se muestra suelto", () => {
    expect(buildBrief(fields({ keys_pickup_detail: "12 hs" }), NO_STAYS).keys).toBeNull();
  });

  it("el mensaje para WhatsApp: sin emojis y sin renglones vacíos", () => {
    const stays = pickStays({ unit_id: UNIT, booking_out_id: "sale" }, TODAY, [out, incoming]);
    const text = briefMessage({
      unitLabel: "JAC · Jacarandá",
      address: "Jacarandá 123, piso 2",
      date: TODAY,
      today: TODAY,
      brief: buildBrief(
        fields({
          prep_guests: 4,
          booking_in_id: "entra",
          keys_pickup: "recibe",
          keys_pickup_detail: "12 hs en la puerta",
          keys_dropoff: "adentro.",
          contact_booking_id: "sale",
          notes: "Cama extra en el placard",
        }),
        stays,
      ),
    });
    expect(text).toBe(
      [
        "*JAC · Jacarandá* (limpieza de hoy)",
        "Jacarandá 123, piso 2",
        "",
        "Sale 12:00, Juan Carlos Pérez",
        "Entra hoy 15:00, María González · 2 noches",
        "Dejar para 4 personas.",
        "El huésped te da las llaves: 12 hs en la puerta.",
        "Al terminar, dejá las llaves adentro.",
        "Contacto: Juan Carlos Pérez (sale) +5493515551234",
        "",
        "Cama extra en el placard",
      ].join("\n"),
    );
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe("pickBookingCleaning", () => {
  const stay = (id: string, i: string, o: string, extra: Partial<CleanlinessStay> = {}) => ({
    id,
    unit_id: UNIT,
    status: "confirmada" as CleanlinessStay["status"],
    check_in_date: i,
    check_out_date: o,
    check_out_time: "10:00:00",
    guest_id: `g-${id}`,
    lease_group_id: null,
    ...extra,
  });
  const task = (id: string, date: string, extra: Partial<CleanlinessTask> = {}): CleanlinessTask => ({
    id,
    unit_id: UNIT,
    status: "pendiente",
    scheduled_date: date,
    booking_out_id: null,
    ...extra,
  });
  const inHouse = stay("adentro", "2026-11-30", "2026-12-05", { status: "check_in" });
  const next = stay("proxima", "2026-12-05", "2026-12-08");

  it("al salir: usa la tarea que ya está, o dice cuál crear", () => {
    const base = { booking: inHouse, stays: [next], today: TODAY, moment: "sale" as const };
    expect(pickBookingCleaning({ ...base, tasks: [] })).toEqual({
      kind: "create", bookingOutId: "adentro", date: "2026-12-05", time: "10:00", reason: "salida",
    });
    expect(pickBookingCleaning({ ...base, tasks: [task("t", "2026-12-05", { booking_out_id: "adentro" })] })).toEqual({ kind: "task", taskId: "t" });
    // Una por depto por día: la creada a mano ese día es la misma limpieza.
    expect(pickBookingCleaning({ ...base, tasks: [task("mano", "2026-12-05")] })).toEqual({ kind: "task", taskId: "mano" });
  });

  it("al salir: no inventa una limpieza si renovó, si ya se hizo o si ya pasó", () => {
    const renewed = stay("renueva", "2026-12-05", "2026-12-20", { guest_id: "g-adentro" });
    expect(pickBookingCleaning({ booking: inHouse, stays: [renewed], tasks: [], today: TODAY, moment: "sale" }).kind).toBe("none");
    const done = task("h", "2026-12-05", { booking_out_id: "adentro", status: "verificada" });
    expect(pickBookingCleaning({ booking: inHouse, stays: [], tasks: [done], today: TODAY, moment: "sale" }).kind).toBe("none");
    const past = stay("vieja", "2026-11-20", "2026-11-25", { status: "check_out" });
    expect(pickBookingCleaning({ booking: past, stays: [], tasks: [], today: TODAY, moment: "sale" }).kind).toBe("none");
  });

  it("al salir: una cancelada no impide volver a pedirla", () => {
    const cancelled = task("c", "2026-12-05", { booking_out_id: "adentro", status: "cancelada" });
    expect(pickBookingCleaning({ booking: inHouse, stays: [], tasks: [cancelled], today: TODAY, moment: "sale" }).kind).toBe("create");
  });

  it("antes de entrar: es la limpieza de quien sale antes", () => {
    const base = { booking: next, stays: [inHouse], today: TODAY, moment: "entra" as const };
    expect(pickBookingCleaning({ ...base, tasks: [] })).toEqual({
      kind: "create", bookingOutId: "adentro", date: "2026-12-05", time: "10:00", reason: "salida",
    });
    expect(pickBookingCleaning({ ...base, tasks: [task("t", "2026-12-05", { booking_out_id: "adentro" })] })).toEqual({ kind: "task", taskId: "t" });
    // Se pasó para el día siguiente a la salida: sigue siendo la de antes de entrar.
    const later = stay("tarde", "2026-12-08", "2026-12-10");
    expect(
      pickBookingCleaning({ booking: later, stays: [inHouse], tasks: [task("t", "2026-12-06", { booking_out_id: "adentro" })], today: TODAY, moment: "entra" }),
    ).toEqual({ kind: "task", taskId: "t" });
  });

  it("antes de entrar con el depto ya limpio: un repaso", () => {
    const gone = stay("fue", "2026-11-25", "2026-11-30", { status: "check_out" });
    const done = task("h", "2026-11-30", { booking_out_id: "fue", status: "verificada" });
    expect(pickBookingCleaning({ booking: next, stays: [gone], tasks: [done], today: TODAY, moment: "entra" })).toEqual({
      kind: "create", bookingOutId: null, date: "2026-12-05", time: "10:00", reason: "repaso",
    });
  });

  it("antes de entrar: una tarea vieja sin cerrar de otra salida no es la de ésta", () => {
    const old = task("vieja", "2026-09-10", { booking_out_id: "hace-meses" });
    expect(pickBookingCleaning({ booking: next, stays: [inHouse], tasks: [old], today: TODAY, moment: "entra" })).toMatchObject({
      kind: "create", bookingOutId: "adentro",
    });
  });

  it("antes de entrar: si ya entró o es el mismo huésped, no hay limpieza", () => {
    expect(pickBookingCleaning({ booking: inHouse, stays: [], tasks: [], today: TODAY, moment: "entra" }).kind).toBe("none");
    const renewed = stay("renueva", "2026-12-05", "2026-12-20", { guest_id: "g-adentro" });
    expect(pickBookingCleaning({ booking: renewed, stays: [inHouse], tasks: [], today: TODAY, moment: "entra" }).kind).toBe("none");
  });

  it("por dónde se abre desde una reserva", () => {
    expect(defaultBookingMoment(inHouse, TODAY)).toBe("sale");
    expect(defaultBookingMoment(next, TODAY)).toBe("entra");
    expect(defaultBookingMoment({ status: "confirmada", check_in_date: "2026-12-01" }, TODAY)).toBe("sale");
  });
});
