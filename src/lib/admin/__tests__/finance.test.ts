import { describe, expect, it } from "vitest";
import { DEFAULT_CATEGORIES } from "../categories";
import { canRemoveFinanceMember, financeAllowed } from "../finance/access";
import { decideByRules, isLabelable, normalizeAiAnswer, type CatalogLabel, type LabelableMovement } from "../finance/labeling";
import { biggestChanges, breakEven, buildPnl, type PnlMovement } from "../finance/pnl";
import {
  aguinaldoFor,
  appliesIn,
  descriptionKey,
  dueDateFor,
  monthTotals,
  paymentCandidates,
  periodStatus,
  suggestRecurring,
  type RecurringItem,
  type RecurringPayment,
} from "../finance/recurring";
import { activeAdminGroup, activeAdminSection, ADMIN_BASE, visibleAdminGroups } from "../nav";

const catalog: CatalogLabel[] = DEFAULT_CATEGORIES.map((c, i) => ({
  id: `l${i}`,
  name: c.name,
  kind: c.kind,
  nature: c.nature,
  group: c.group_key,
  keywords: c.keywords,
  hint: c.hint,
  active: true,
  display_order: i,
}));
const idOf = (name: string) => catalog.find((c) => c.name === name)!.id;
const nameOf = (id: string | null | undefined) => catalog.find((c) => c.id === id)?.name ?? null;

const mv = (description: string, over: Partial<LabelableMovement> = {}): LabelableMovement => ({
  id: "m1",
  direction: "out",
  cash_category: "other",
  billable_to: "apartcba",
  description,
  amount: 10_000,
  currency: "ARS",
  ymd: "2026-12-04",
  supplier_name: null,
  unit_code: null,
  account_name: "MP",
  created_by_name: "Nico",
  ...over,
});

describe("etiquetas: el catálogo", () => {
  it("es coherente: gastos con su grupo, ingresos aparte, sin nombres repetidos", () => {
    const names = DEFAULT_CATEGORIES.map((c) => c.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    for (const c of DEFAULT_CATEGORIES) {
      expect(c.hint.length).toBeLessThanOrEqual(200);
      expect(c.name.length).toBeLessThanOrEqual(60);
      if (c.kind === "ingreso") expect(c.group_key).toBe("ingresos");
      else expect(c.group_key).not.toBe("ingresos");
    }
    // Lo que no es ganancia ni gasto está marcado como tal.
    for (const n of ["Retiros de socios", "Aportes y capital", "Devoluciones y garantías", "Fondos a rendir", "Garantías recibidas", "Cambio de moneda", "Aportes y préstamos de socios"]) {
      expect(DEFAULT_CATEGORIES.find((c) => c.name === n)?.nature).toBe("fuera");
    }
    expect(DEFAULT_CATEGORIES.find((c) => c.name === "Sueldos")?.nature).toBe("fijo");
    expect(DEFAULT_CATEGORIES.find((c) => c.name === "Lavandería")?.nature).toBe("variable");
  });
});

describe("etiquetas: lo que se decide sin Tex", () => {
  const rule = (d: string, over: Partial<LabelableMovement> = {}) => {
    const r = decideByRules(mv(d, over), catalog, []);
    return r.kind === "label" ? nameOf(r.labelId) : null;
  };

  it("etiqueta solo lo que carga el equipo de verdad (descripciones de Apart, dic-2026)", () => {
    expect(rule("Uber Debo 2-3/12")).toBe("Movilidad y trámites");
    expect(rule("uber y fotocopias")).toBe("Movilidad y trámites");
    expect(rule("LLAVES ITUZ")).toBe("Llaves y cerrajería");
    expect(rule("Magnéticos Ituzaingó 628 (en efectivo: retiro de MP en Rapipago)")).toBe("Llaves y cerrajería");
    expect(rule("raid")).toBe("Insumos de limpieza");
    expect(rule("Lavandería")).toBe("Lavandería");
    expect(rule("Fumigación por alacranes")).toBe("Fumigación y desinfección");
    expect(rule("reparación de monocomando de cocina")).toBe("Mantenimiento y arreglos");
    expect(rule("Pedido insumos de limpieza Agustin Paturzo")).toBe("Insumos de limpieza");
    expect(rule("Pago wifi oficina")).toBe("Internet y cable");
    expect(rule("Pago 2 oficinas")).toBe("Alquiler de oficina");
    expect(rule("Honorarios contabilidad Cintia")).toBe("Contador y honorarios");
    expect(rule("Devolución de garantía Fernando Aguilar")).toBe("Devoluciones y garantías");
    expect(rule("capital sociedad al banco cordoba")).toBe("Aportes y capital");
    expect(rule("Publicidad en Zonaprop (alquiler Independencia 369)")).toBe("Publicidad y marketing");
  });

  it("cuando pega con dos etiquetas no adivina: pasa a Tex con las dos pistas", () => {
    const r = decideByRules(mv("Pago sueldo Lourdes contenido."), catalog, []);
    expect(r.kind).toBe("ai");
    if (r.kind === "ai") expect(r.hints.map(nameOf).sort()).toEqual(["Publicidad y marketing", "Sueldos"]);
    const fondo = decideByRules(mv("Dinero para caja Pame (uber y demas)"), catalog, []);
    expect(fondo.kind === "ai" && fondo.hints.map(nameOf).includes("Fondos a rendir")).toBe(true);
    expect(decideByRules(mv("Perfumina (Carrefour)"), catalog, []).kind).toBe("label");
    expect(decideByRules(mv(""), catalog, []).kind).toBe("ai");
  });

  it("aprende de lo que corrigió una persona (misma descripción)", () => {
    const memory = [{ description: "Pago sueldo Lourdes contenido.", label_id: idOf("Publicidad y marketing"), direction: "out" as const }];
    const r = decideByRules(mv("pago sueldo lourdes contenido"), catalog, memory);
    expect(r.kind === "label" && nameOf(r.labelId)).toBe("Publicidad y marketing");
  });

  it("el comprobante y el gasto fijo mandan", () => {
    expect(rule("cualquier cosa", { doc_label_id: idOf("Luz") })).toBe("Luz");
    expect(rule("Uber", { recurring_label_id: idOf("Sueldos") })).toBe("Sueldos");
  });

  it("los ingresos llevan etiquetas de ingreso", () => {
    expect(rule("Pago limpieza final Karina", { direction: "in" })).toBe("Limpieza cobrada");
    expect(rule("Cobro extra: cochera", { direction: "in", cash_category: "extra_charge" })).toBe("Extras de huéspedes");
    expect(rule("", { direction: "in", cash_category: "agency_fee" })).toBe("Honorarios de alquileres");
    expect(rule("cambio de dolares a pesos 57 dolares", { direction: "in" })).toBe("Cambio de moneda");
    expect(rule("Puso Migue de su cuenta personal para completar la lavandería · se le debe", { direction: "in" })).toBe("Aportes y préstamos de socios");
  });

  it("qué lleva etiqueta y qué no", () => {
    expect(isLabelable({ direction: "out", cash_category: "maintenance", billable_to: "owner" })).toBe(true);
    expect(isLabelable({ direction: "out", cash_category: "owner_settlement", billable_to: "owner" })).toBe(false);
    expect(isLabelable({ direction: "out", cash_category: "transfer", billable_to: "apartcba" })).toBe(false);
    expect(isLabelable({ direction: "in", cash_category: "booking_payment", billable_to: "owner" })).toBe(false);
    expect(isLabelable({ direction: "in", cash_category: "other", billable_to: "guest" })).toBe(false);
    expect(isLabelable({ direction: "in", cash_category: "agency_fee", billable_to: "apartcba" })).toBe(true);
  });
});

describe("etiquetas: lo que contesta Tex", () => {
  const m = { direction: "out" as const, description: "Pago Lourdes", amount: 215_000 };
  it("una etiqueta que existe y con confianza se guarda", () => {
    const d = normalizeAiAnswer({ etiqueta: "publicidad y marketing", confianza: "media", motivo: "Lourdes hace contenido", pregunta: null, opciones: [] }, m, catalog);
    expect(d.kind).toBe("label");
    if (d.kind === "label") expect(nameOf(d.labelId)).toBe("Publicidad y marketing");
  });
  it("con dudas pregunta con opciones reales (nunca una que no existe)", () => {
    const d = normalizeAiAnswer({ etiqueta: "Sueldos", confianza: "baja", motivo: "Puede ser sueldo o marketing", pregunta: "¿Lourdes es parte del equipo o un servicio de marketing?", opciones: ["Sueldos", "Publicidad y marketing", "Inventada"] }, m, catalog);
    expect(d.kind).toBe("doubt");
    if (d.kind === "doubt") {
      expect(d.options.map(nameOf)).toEqual(["Sueldos", "Publicidad y marketing"]);
      expect(d.question).toContain("Lourdes");
    }
  });
  it("si nombra una etiqueta que no existe, es una duda con al menos dos opciones", () => {
    const d = normalizeAiAnswer({ etiqueta: "Otra cosa", confianza: "alta", motivo: "", pregunta: null, opciones: [] }, { ...m, description: "" }, catalog, [idOf("Lavandería")], (n) => `$ ${n}`);
    expect(d.kind).toBe("doubt");
    if (d.kind === "doubt") {
      expect(d.options.length).toBeGreaterThanOrEqual(2);
      expect(d.question).toBe("¿Qué fue este gasto de $ 215000?");
    }
  });
});

describe("finanzas: quién la ve", () => {
  it("por persona, no por rol", () => {
    const members = ["mati", "miguel", "nacho"];
    expect(financeAllowed({ role: "admin", userId: "mati", members, adminEnabled: true })).toBe(true);
    expect(financeAllowed({ role: "admin", userId: "nico", members, adminEnabled: true })).toBe(false);
    expect(financeAllowed({ role: "recepcion", userId: "nico", members: [], adminEnabled: true })).toBe(false);
    expect(financeAllowed({ role: "admin", userId: "x", members: [], adminEnabled: true })).toBe(true);
    expect(financeAllowed({ role: "admin", userId: "mati", members, adminEnabled: false })).toBe(false);
    expect(financeAllowed({ role: "owner_view", userId: "mati", members, adminEnabled: true })).toBe(false);
  });
  it("no se puede vaciar la lista", () => {
    expect(canRemoveFinanceMember(["a", "b"], "a").ok).toBe(true);
    expect(canRemoveFinanceMember(["a"], "a").ok).toBe(false);
    expect(canRemoveFinanceMember(["a", "b"], "c").ok).toBe(false);
  });
});

describe("navegación anidada", () => {
  it("cada ruta cae en su grupo y su pestaña", () => {
    expect(activeAdminSection(`${ADMIN_BASE}/finanzas`)).toBe("resultados");
    expect(activeAdminSection(`${ADMIN_BASE}/finanzas/fijos`)).toBe("fijos");
    expect(activeAdminSection(`${ADMIN_BASE}/finanzas/sueldos/`)).toBe("sueldos");
    expect(activeAdminGroup(`${ADMIN_BASE}/finanzas/sueldos`)).toBe("finanzas");
    expect(activeAdminGroup(`${ADMIN_BASE}/etiquetas`)).toBe("gastos");
    expect(activeAdminGroup(`${ADMIN_BASE}/comprobantes`)).toBe("gastos");
    expect(activeAdminGroup(`${ADMIN_BASE}/conciliacion/abc`)).toBe("cuentas");
    expect(activeAdminGroup(ADMIN_BASE)).toBe("resumen");
  });
  it("Finanzas sólo con acceso", () => {
    expect(visibleAdminGroups({ finance: false }).some((g) => g.key === "finanzas")).toBe(false);
    expect(visibleAdminGroups({ finance: true }).some((g) => g.key === "finanzas")).toBe(true);
  });
});

// ── Gastos fijos y sueldos ───────────────────────────────────────────────────

const item = (over: Partial<RecurringItem> = {}): RecurringItem => ({
  id: "r1",
  kind: "fijo",
  name: "Alquiler de las oficinas",
  category_id: idOf("Alquiler de oficina"),
  pay_mode: "fijo",
  amount: 351_000,
  hourly_rate: null,
  currency: "ARS",
  due_day: 10,
  account_id: null,
  supplier_id: null,
  member_user_id: null,
  role_label: null,
  aguinaldo: false,
  match_words: "oficina, oficinas",
  starts_on: "2026-10-01",
  ends_on: null,
  active: true,
  notes: null,
  ...over,
});
const pay = (over: Partial<RecurringPayment> = {}): RecurringPayment => ({
  id: `p${Math.random()}`,
  recurring_id: "r1",
  period: "2026-12",
  kind: "pago",
  movement_id: "mv",
  amount: 351_000,
  paid_on: "2026-12-09",
  account_name: "MP",
  hours: null,
  note: null,
  ...over,
});

describe("gastos fijos: el estado de cada mes se calcula", () => {
  it("pendiente, vencido, parcial y pagado", () => {
    const r = item();
    expect(periodStatus(r, "2026-12", [], "2026-12-05").state).toBe("pendiente");
    expect(periodStatus(r, "2026-12", [], "2026-12-11").state).toBe("vencido");
    expect(periodStatus(r, "2026-12", [pay({ amount: 100_000 })], "2026-12-11").state).toBe("parcial");
    const s = periodStatus(r, "2026-12", [pay()], "2026-12-11");
    expect(s.state).toBe("pagado");
    expect(s.remaining).toBe(0);
    // Pagado de otro mes no cuenta.
    expect(periodStatus(r, "2026-12", [pay({ period: "2026-11" })], "2026-12-05").state).toBe("pendiente");
  });
  it("no corresponde antes de empezar ni después de darlo de baja", () => {
    expect(periodStatus(item({ starts_on: "2027-01-01" }), "2026-12", [], "2026-12-05").state).toBe("no_aplica");
    expect(appliesIn(item({ ends_on: "2026-11-01" }), "2026-12")).toBe(false);
    expect(appliesIn(item({ ends_on: "2026-11-01" }), "2026-12", true)).toBe(true);
    expect(periodStatus(item(), "2026-12", [pay({ kind: "omitido", movement_id: null, amount: 0 })], "2026-12-20").state).toBe("omitido");
  });
  it("el vencimiento existe siempre (31 en febrero = 28)", () => {
    expect(dueDateFor({ due_day: 31 }, "2027-02")).toBe("2027-02-28");
    expect(dueDateFor({ due_day: null }, "2027-02")).toBeNull();
  });
  it("un variable se estima con los meses anteriores y queda pagado con un pago", () => {
    const luz = item({ id: "r2", name: "Luz oficina", pay_mode: "variable", amount: 40_000 });
    const hist = [pay({ recurring_id: "r2", period: "2026-10", amount: 50_000 }), pay({ recurring_id: "r2", period: "2026-11", amount: 60_000 })];
    const s = periodStatus(luz, "2026-12", hist, "2026-12-05");
    expect(s.approx).toBe(true);
    expect(s.expected).toBe(55_000);
    expect(periodStatus(luz, "2026-12", [...hist, pay({ recurring_id: "r2", amount: 48_000 })], "2026-12-05").state).toBe("pagado");
  });
  it("un sueldo por hora: horas × valor, con adelantos", () => {
    const mel = item({ id: "r3", kind: "sueldo", name: "Mel", pay_mode: "por_hora", amount: null, hourly_rate: 6000, category_id: idOf("Horas y jornales") });
    const adelanto = pay({ recurring_id: "r3", kind: "adelanto", amount: 10_000 });
    const s1 = periodStatus(mel, "2026-12", [adelanto], "2026-12-05");
    expect(s1.state).toBe("parcial");
    const final = pay({ recurring_id: "r3", amount: 317_000, hours: 54.5 });
    const s2 = periodStatus(mel, "2026-12", [adelanto, final], "2026-12-05");
    expect(s2.expected).toBe(327_000);
    expect(s2.state).toBe("pagado");
    expect(s2.hours).toBe(54.5);
  });
  it("totales del mes", () => {
    const items = [item(), item({ id: "r2", name: "Wifi oficina", amount: 26_000, due_day: 15 })];
    const t = monthTotals(items, "2026-12", [pay()], "2026-12-20");
    expect(t.expected).toBe(377_000);
    expect(t.paid).toBe(351_000);
    expect(t.remaining).toBe(26_000);
    expect(t.overdue).toBe(1);
    expect(t.settled).toBe(1);
  });
});

describe("sueldos: aguinaldo", () => {
  it("la mitad del mejor sueldo del semestre, sólo en junio y diciembre", () => {
    const nico = item({ id: "n", kind: "sueldo", name: "Nico", amount: 680_000, aguinaldo: true, starts_on: "2026-05-01" });
    const hist = [pay({ recurring_id: "n", period: "2026-09", amount: 700_000 }), pay({ recurring_id: "n", period: "2026-10", amount: 680_000 })];
    const a = aguinaldoFor(nico, "2026-12", hist, "2026-12-09");
    expect(a?.suggested).toBe(350_000);
    expect(a?.dueDate).toBe("2026-12-18");
    expect(a?.bestMonth).toBe("2026-09");
    expect(aguinaldoFor(nico, "2026-11", hist, "2026-11-09")).toBeNull();
    // Entró en octubre: 3 de 6 meses del semestre.
    const nuevo = { ...nico, id: "nv", starts_on: "2026-10-01" };
    const a2 = aguinaldoFor(nuevo, "2026-12", [pay({ recurring_id: "nv", period: "2026-10", amount: 600_000 })], "2026-12-09");
    expect(a2?.monthsWorked).toBe(3);
    expect(a2?.suggested).toBe(170_000);
    expect(aguinaldoFor({ ...nico, aguinaldo: false }, "2026-12", hist, "2026-12-09")).toBeNull();
  });
});

describe("gastos fijos: encontrar el pago en Caja y lo que se repite", () => {
  const movs = [
    { id: "a", ymd: "2026-10-15", amount: 351_000, currency: "ARS", description: "Pago 2 oficinas", label_id: null, account_name: "MP" },
    { id: "b", ymd: "2026-11-24", amount: 25_300, currency: "ARS", description: "INTERNET OFI", label_id: idOf("Internet y cable"), account_name: "MP" },
    { id: "c", ymd: "2026-10-15", amount: 26_000, currency: "ARS", description: "Pago wifi oficina", label_id: idOf("Internet y cable"), account_name: "MP" },
    { id: "d", ymd: "2026-12-04", amount: 15_000, currency: "ARS", description: "Uber Debo 2-3/12", label_id: idOf("Movilidad y trámites"), account_name: "MP" },
    { id: "e", ymd: "2026-11-20", amount: 14_000, currency: "ARS", description: "Uber para las chicas", label_id: idOf("Movilidad y trámites"), account_name: "MP" },
  ];
  it("propone el movimiento que paga el fijo (palabra o etiqueta, importe parecido)", () => {
    const c = paymentCandidates(item(), "2026-10", movs, 351_000, new Set());
    expect(c[0]?.id).toBe("a");
    expect(paymentCandidates(item(), "2026-10", movs, 351_000, new Set(["a"])).some((m) => m.id === "a")).toBe(false);
  });
  it("la firma de una descripción no depende del mes ni de los números", () => {
    expect(descriptionKey("Lavanderia pdo octubre")).toBe(descriptionKey("Lavandería noviembre"));
    expect(descriptionKey("Pago wifi oficina 15/10")).toBe("wifi oficina");
  });
  it("detecta lo que se repite y todavía no es un fijo", () => {
    const sug = suggestRecurring(
      [
        ...movs,
        { id: "f", ymd: "2026-11-15", amount: 26_500, currency: "ARS", description: "Pago wifi oficina", label_id: idOf("Internet y cable"), account_name: "MP" },
      ],
      "2026-12",
      [item()],
      new Set(),
    );
    expect(sug.some((s) => s.key === "wifi oficina")).toBe(true);
    // El alquiler ya es un fijo: no se vuelve a sugerir.
    expect(sug.some((s) => s.key.includes("oficinas"))).toBe(false);
  });
});

// ── Resultado del mes ────────────────────────────────────────────────────────

const lab = (name: string) => {
  const c = catalog.find((x) => x.name === name)!;
  return { id: c.id, name: c.name, group: c.group, nature: c.nature, kind: c.kind };
};
const pm = (over: Partial<PnlMovement>): PnlMovement => ({
  id: `x${Math.random()}`,
  ymd: "2026-12-04",
  amount: 1000,
  currency: "ARS",
  direction: "out",
  billable_to: "apartcba",
  cash_category: "other",
  description: null,
  label: null,
  doubt: false,
  recurringKind: null,
  period: "2026-12",
  ...over,
});
const booking = { currency: "ARS", commission: 3_000_000, commissionEstimated: 1_000_000, rateDiff: 500_000, bookings: 40, settledBookings: 30, estimatedBookings: 10, unreconciledBookings: 1 };

describe("resultado del mes", () => {
  const movements = [
    pm({ amount: 920_000, label: lab("Sueldos"), cash_category: "salary" }),
    pm({ amount: 672_300, label: lab("Lavandería"), cash_category: "cleaning" }),
    pm({ amount: 351_000, label: lab("Alquiler de oficina"), recurringKind: "fijo" }),
    pm({ amount: 15_000, label: null, doubt: true }),
    pm({ amount: 350_000, label: lab("Devoluciones y garantías") }),
    pm({ amount: 30_000, billable_to: "owner", label: lab("Blanquería y equipamiento"), cash_category: "supplies" }),
    pm({ amount: 1_258_421, cash_category: "transfer" }),
    pm({ amount: 50_000, direction: "in", label: lab("Limpieza cobrada") }),
    pm({ amount: 4_553, direction: "in", label: lab("Aportes y préstamos de socios") }),
    pm({ amount: 176_519, direction: "in", label: null }),
    pm({ amount: 99_000, direction: "in", cash_category: "booking_payment", billable_to: "owner" }),
    pm({ amount: 5_000, currency: "USD", label: lab("Varios") }),
    pm({ amount: 500_000, label: lab("Sueldos"), period: "2026-11" }),
  ];
  const p = buildPnl({ month: "2026-12", currency: "ARS", booking, movements });

  it("ingresos: comisión (con lo estimado) + diferencia + lo cobrado a nombre de la empresa", () => {
    expect(p.income.commission).toBe(4_000_000);
    expect(p.income.rateDiff).toBe(500_000);
    expect(p.income.other).toBe(226_519);
    expect(p.income.otherUnlabeled).toBe(176_519);
    expect(p.income.total).toBe(4_726_519);
  });
  it("gastos: sólo los de la empresa, en la moneda y el mes; fijo por etiqueta o por ser un fijo", () => {
    expect(p.expenses.total).toBe(1_958_300);
    expect(p.expenses.fixed).toBe(1_271_000);
    expect(p.expenses.variable).toBe(687_300);
    expect(p.expenses.unlabeled).toBe(15_000);
    expect(p.expenses.doubts).toBe(1);
    expect(p.expenses.byGroup[0].group).toBe("personal");
  });
  it("lo que no cuenta va aparte y la ganancia cierra", () => {
    expect(p.outside.outTotal).toBe(350_000);
    expect(p.outside.inTotal).toBe(4_553);
    expect(p.result).toBe(2_768_219);
    expect(p.margin).toBeCloseTo(2_768_219 / 4_726_519, 6);
  });
  it("punto de equilibrio: cada reserva deja comisión menos variables", () => {
    const be = breakEven(p, 26_000)!;
    expect(be.perBooking).toBe(112_500);
    expect(be.contribution).toBeCloseTo(112_500 - 687_300 / 40, 2);
    expect(be.fixedCosts).toBe(1_297_000);
    expect(be.needed).toBe(Math.ceil(1_297_000 / (112_500 - 687_300 / 40)));
    expect(breakEven(buildPnl({ month: "2026-12", currency: "ARS", booking: { ...booking, bookings: 1 }, movements }), 0)).toBeNull();
  });
  it("lo que más subió contra el mes anterior", () => {
    const before = buildPnl({ month: "2026-11", currency: "ARS", booking, movements: [pm({ amount: 440_880, label: lab("Lavandería"), period: "2026-11" })] });
    const ch = biggestChanges(p, before);
    expect(ch[0].label).toBe("Sueldos");
    expect(ch.find((c) => c.label === "Lavandería")?.pct).toBeCloseTo(52.5, 0);
  });
});
