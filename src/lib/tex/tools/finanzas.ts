/**
 * Tex en Finanzas y etiquetas (migración 088, dic-2026).
 *
 * `finanzas_del_mes`, `fijos_y_sueldos` y `pagar_fijo_o_sueldo` sólo existen
 * para las personas con acceso a Finanzas (`finance: true`, por persona). Las
 * etiquetas (`dudas_de_etiquetas`, `etiquetar_movimiento`) son de todo el que
 * usa Administración. Mismas reglas que el resto: lo que escribe PROPONE y la
 * persona confirma; los importes salen del sistema, nunca del modelo.
 */
import { z } from "zod/v4";
import { payRecurringItem } from "@/lib/actions/admin-finance";
import { setLabel } from "@/lib/actions/admin-labels";
import { findCategoryByName, foldText } from "@/lib/admin/categories";
import { labelsFor } from "@/lib/admin/finance/labeling";
import { aguinaldoFor, periodStatus, type RecurringItem } from "@/lib/admin/finance/recurring";
import { adminHref } from "@/lib/admin/nav";
import { isMonthKey, monthLabel } from "@/lib/admin/periods";
import { adminContext } from "@/lib/admin/server/access";
import { financeContext } from "@/lib/admin/server/finance";
import { loadLabels, toCatalog } from "@/lib/admin/server/labels";
import { loadAccounts } from "@/lib/admin/server/ledger";
import { loadDoubts, loadFinanceMonth } from "@/lib/admin/server/pnl-loader";
import { loadRecurring, loadRecurringPayments } from "@/lib/admin/server/recurring";
import { addMonths } from "@/lib/admin/periods";
import { attempt, defineRead, defineWrite } from "../tool";
import { clip, isYmd, money, shortDate } from "../format";
import type { CardRow, TexCard } from "../types";
import { resolveAccount } from "./_resolve";

async function finCtx(action: "view" | "create" | "update" = "view") {
  const r = await attempt(() => financeContext(action));
  if (!r.ok) return { ok: false as const, error: r.error };
  if (!r.value.ok) return { ok: false as const, error: r.value.error };
  return { ok: true as const, ctx: r.value.ctx };
}

async function modCtx(action: "view" | "update" = "view") {
  const r = await attempt(() => adminContext(action));
  if (!r.ok) return { ok: false as const, error: r.error };
  if (!r.value.ok) return { ok: false as const, error: r.value.error };
  return { ok: true as const, ctx: r.value.ctx };
}

const pct = (n: number | null) => (n === null ? null : `${Math.round(n * 100)} %`);

// ── El resultado del mes ─────────────────────────────────────────────────────

export const finanzasDelMes = defineRead({
  name: "finanzas_del_mes",
  label: "Sacando la cuenta del mes…",
  module: "admin",
  finance: true,
  description:
    "La GANANCIA de la empresa en un mes: lo que dejaron las reservas (comisión y diferencia de tarifa, con lo que falta liquidar estimado) más otros ingresos, " +
    "menos los gastos de la empresa (fijos y variables, por etiqueta). Dice qué falta pagar de gastos fijos y sueldos, cómo cerraría el mes, " +
    "cuántas reservas hacen falta para cubrir los fijos y qué subió contra el mes anterior. Lo que no es ganancia ni gasto (retiros de socios, garantías) va aparte. " +
    "Usala para «¿cuánto ganamos?», «¿cómo venimos este mes?», «¿en qué se va la plata?», «¿cubrimos los fijos?».",
  input: z.object({ mes: z.string().describe("El mes, YYYY-MM. Si no se indica, el mes en curso.").optional() }),
  resource: "administracion",
  action: "view",
  async run(input, ctx) {
    const m = await finCtx();
    if (!m.ok) return m;
    const month = input.mes ?? ctx.today.slice(0, 7);
    if (!isMonthKey(month)) return { ok: false, error: "El mes tiene que ser YYYY-MM." };
    const f = await loadFinanceMonth(m.ctx, month);
    const p = f.pnl;
    const cur = p.currency;
    const label = monthLabel(month);
    const tiles = [
      { label: "Ganancia", value: money(p.result, cur), tone: p.result >= 0 ? ("good" as const) : ("bad" as const), hint: pct(p.margin) ? `${pct(p.margin)} de lo que entró` : undefined },
      { label: "Entró", value: money(p.income.total, cur) },
      { label: "Salió", value: money(p.expenses.total, cur), hint: `fijos ${money(p.expenses.fixed, cur)}` },
      ...(f.projected !== null ? [{ label: "Si pagás lo que falta", value: money(f.projected, cur), tone: f.projected >= 0 ? ("good" as const) : ("bad" as const) }] : []),
    ];
    const cards: TexCard[] = [{ kind: "stats", title: `Finanzas de ${label}`, icon: "chart", tiles, footer: { label: "Abrir Finanzas", href: adminHref.finance(month === ctx.today.slice(0, 7) ? undefined : month) } }];
    if (p.expenses.byLabel.length) {
      cards.push({
        kind: "list",
        title: "En qué se fue la plata",
        icon: "list",
        rows: p.expenses.byLabel.slice(0, 8).map((l): CardRow => ({ title: l.label, subtitle: l.nature === "fijo" ? "Fijo" : l.labelId ? "Variable" : "Sin etiqueta", amount: { value: money(l.amount, cur) } })),
      });
    }
    return {
      ok: true,
      data: {
        mes: month,
        moneda: cur,
        ganancia: money(p.result, cur),
        margen: pct(p.margin),
        ingresos: {
          total: money(p.income.total, cur),
          comision_de_reservas: money(p.income.commission, cur),
          ...(p.income.commissionEstimated > 0 ? { de_eso_estimado_sin_liquidar: money(p.income.commissionEstimated, cur) } : {}),
          diferencia_de_tarifa: money(p.income.rateDiff, cur),
          otros: p.income.otherByLabel.map((l) => ({ etiqueta: l.label, total: money(l.amount, cur) })),
          reservas: p.income.bookings?.bookings ?? 0,
        },
        gastos: {
          total: money(p.expenses.total, cur),
          fijos: money(p.expenses.fixed, cur),
          variables: money(p.expenses.variable, cur),
          por_etiqueta: p.expenses.byLabel.slice(0, 12).map((l) => ({ etiqueta: l.label, total: money(l.amount, cur), fijo: l.nature === "fijo" })),
          ...(p.expenses.unlabeledCount ? { sin_etiqueta: p.expenses.unlabeledCount } : {}),
          ...(p.expenses.doubts ? { con_duda_de_tex: p.expenses.doubts } : {}),
        },
        ...(f.previous ? { mes_anterior: { ganancia: money(f.previous.result, cur), ingresos: money(f.previous.income.total, cur), gastos: money(f.previous.expenses.total, cur) } } : {}),
        lo_que_mas_subio: f.changes.map((c) => ({ etiqueta: c.label, ahora: money(c.now, cur), antes: money(c.before, cur), ...(c.pct !== null ? { variacion_pct: c.pct } : {}) })),
        falta_pagar_de_fijos_y_sueldos: {
          total: money(f.pending.total, cur),
          detalle: f.pending.items.slice(0, 10).map((i) => ({
            concepto: i.name,
            tipo: i.kind,
            falta: i.remaining === null ? "sin importe" : money(i.remaining, cur),
            vence: i.dueDate,
            vencido: i.overdue,
            ...(i.maybePaid ? { parece_pagado_en_caja: `el ${i.maybePaid.ymd}, ${money(i.maybePaid.amount, cur)}: falta unirlo en Gastos fijos` } : {}),
          })),
        },
        ...(f.projected !== null ? { cerraria_el_mes_en: money(f.projected, cur) } : {}),
        ...(f.breakEven
          ? {
              punto_de_equilibrio: {
                deja_cada_reserva: money(f.breakEven.contribution, cur),
                fijos_del_mes: money(f.breakEven.fixedCosts, cur),
                reservas_necesarias: f.breakEven.needed,
                reservas_del_mes: f.breakEven.bookings,
              },
            }
          : {}),
        no_cuenta_en_el_resultado: [...p.outside.out.map((l) => ({ etiqueta: l.label, salio: money(l.amount, cur) })), ...p.outside.in.map((l) => ({ etiqueta: l.label, entro: money(l.amount, cur) }))],
        ...(f.others.length
          ? { otras_monedas: f.others.map((o) => ({ moneda: o.currency, entro: money(o.income.total, o.currency), salio: money(o.expenses.total, o.currency), ganancia: money(o.result, o.currency), reservas: o.income.bookings?.bookings ?? 0 })), nota_monedas: "Cada moneda va por separado: no se suman." }
          : {}),
        ...(f.incomeError ? { aviso: "No se pudo calcular lo de las reservas: la ganancia sale sin la comisión." } : {}),
        nota: "Las reservas cuentan en el mes de su salida (las mensuales, por noches). Un gasto fijo o un sueldo cuenta en el mes al que corresponde aunque se pague después.",
      },
      cards,
    };
  },
});

// ── Gastos fijos y sueldos ───────────────────────────────────────────────────

const STATE_LABEL = { pagado: "Pagado", parcial: "Pagado en parte", pendiente: "Por pagar", vencido: "Vencido", omitido: "No corresponde", no_aplica: "—" } as const;

export const fijosYSueldos = defineRead({
  name: "fijos_y_sueldos",
  label: "Mirando los fijos y los sueldos…",
  module: "admin",
  finance: true,
  description:
    "Los gastos fijos (alquiler de oficina, internet, contador, sistemas…) y los sueldos del equipo de un mes: cuánto es cada uno, si ya se pagó, cuánto falta, cuándo vence y, en junio y diciembre, el aguinaldo sugerido. " +
    "Usala para «¿qué falta pagar este mes?», «¿le pagamos a Nico?», «¿cuánto es el aguinaldo?».",
  input: z.object({
    mes: z.string().describe("El mes, YYYY-MM. Si no se indica, el mes en curso.").optional(),
    tipo: z.enum(["fijos", "sueldos", "todos"]).describe("Por defecto, todos.").optional(),
  }),
  resource: "administracion",
  action: "view",
  async run(input, ctx) {
    const m = await finCtx();
    if (!m.ok) return m;
    const month = input.mes ?? ctx.today.slice(0, 7);
    if (!isMonthKey(month)) return { ok: false, error: "El mes tiene que ser YYYY-MM." };
    const tipo = input.tipo ?? "todos";
    const [items, payments] = await Promise.all([loadRecurring(m.ctx), loadRecurringPayments(m.ctx, addMonths(month, -6), month)]);
    const list = items.filter((r) => tipo === "todos" || (tipo === "fijos" ? r.kind === "fijo" : r.kind === "sueldo"));
    const rows = list
      .map((r) => ({ r, s: periodStatus(r, month, payments, m.ctx.today), a: aguinaldoFor(r, month, payments, m.ctx.today) }))
      .filter((x) => x.s.state !== "no_aplica");
    if (!rows.length) {
      return {
        ok: true,
        data: { mes: month, nada_cargado: "Todavía no hay gastos fijos ni sueldos cargados. Se cargan en Administración → Finanzas." },
        card: { kind: "link", title: "Gastos fijos y sueldos", description: "Todavía no hay nada cargado.", href: adminHref.fixed(), cta: "Cargar" },
      };
    }
    return {
      ok: true,
      data: {
        mes: month,
        items: rows.map(({ r, s, a }) => ({
          concepto: r.name,
          tipo: r.kind === "sueldo" ? "sueldo" : "gasto fijo",
          ...(r.role_label ? { puesto: r.role_label } : {}),
          estado: STATE_LABEL[s.state],
          esperado: s.expected === null ? "se calcula por horas" : `${s.approx ? "≈ " : ""}${money(s.expected, r.currency)}`,
          pagado: money(s.paid, r.currency),
          ...(s.remaining ? { falta: money(s.remaining, r.currency) } : {}),
          ...(s.dueDate ? { vence: s.dueDate } : {}),
          ...(r.pay_mode === "por_hora" && r.hourly_rate ? { valor_hora: money(r.hourly_rate, r.currency), ...(s.hours ? { horas: s.hours } : {}) } : {}),
          ...(a ? { aguinaldo: { sugerido: money(a.suggested, r.currency), pagado: money(a.paid, r.currency), hasta: a.dueDate } } : {}),
        })),
      },
      card: {
        kind: "list",
        title: `Fijos y sueldos · ${monthLabel(month)}`,
        icon: "wallet",
        rows: rows.slice(0, 12).map(({ r, s }) => ({
          title: r.name,
          subtitle: [r.kind === "sueldo" ? "Sueldo" : "Gasto fijo", s.dueDate ? `vence ${shortDate(s.dueDate, ctx.today)}` : null].filter(Boolean).join(" · "),
          badge: { label: STATE_LABEL[s.state], tone: s.state === "pagado" || s.state === "omitido" ? "good" : s.state === "vencido" ? "bad" : s.state === "parcial" ? "warn" : "neutral" },
          amount: s.expected !== null ? { value: money(s.state === "pagado" ? s.paid : (s.remaining ?? s.expected), r.currency) } : undefined,
          href: r.kind === "sueldo" ? adminHref.salaries() : adminHref.fixed(),
        })),
        footer: { label: "Abrir", href: tipo === "sueldos" ? adminHref.salaries() : adminHref.fixed() },
      },
    };
  },
});

function findRecurring(items: readonly RecurringItem[], query: string): { ok: true; item: RecurringItem } | { ok: false; error: string } | { ok: "choose"; question: string; options: Array<{ id: string; label: string; detail?: string }> } {
  const q = foldText(query);
  const pool = items.filter((r) => r.active);
  const exact = pool.filter((r) => foldText(r.name) === q);
  if (exact.length === 1) return { ok: true, item: exact[0] };
  const hits = pool.filter((r) => foldText(r.name).includes(q) || q.includes(foldText(r.name)) || (r.match_words ?? "").split(",").some((w) => foldText(w) && q.includes(foldText(w))));
  if (hits.length === 1) return { ok: true, item: hits[0] };
  if (hits.length === 0) return { ok: false, error: `No hay un gasto fijo ni un sueldo «${query}». Se cargan en Finanzas.` };
  return { ok: "choose", question: `¿Cuál de estos?`, options: hits.slice(0, 8).map((r) => ({ id: r.id, label: r.name, detail: r.kind === "sueldo" ? "Sueldo" : "Gasto fijo" })) };
}

export const pagarFijoOSueldo = defineWrite({
  name: "pagar_fijo_o_sueldo",
  label: "Preparando el pago…",
  module: "admin",
  finance: true,
  description:
    "Prepara el PAGO de un gasto fijo o de un sueldo de un mes (también un adelanto o el aguinaldo) para que la persona lo confirme: queda en Caja con su etiqueta, atado a ese mes. " +
    "El importe, si no lo dijeron, es lo que falta de ese mes (o horas × valor en un sueldo por hora). Usá fijos_y_sueldos antes si no sabés cómo se llama.",
  input: z.object({
    concepto: z.string().min(2).max(80).describe("El gasto fijo o la persona («alquiler oficina», «Nico»)."),
    mes: z.string().describe("El mes que se paga, YYYY-MM. Si no lo dijo, el mes en curso.").optional(),
    tipo: z.enum(["pago", "adelanto", "aguinaldo"]).describe("Por defecto, pago.").optional(),
    importe: z.number().positive().describe("Sólo si la persona lo dijo.").optional(),
    horas: z.number().positive().max(744).describe("Sueldo por hora: las horas del mes, si las dijo.").optional(),
    cuenta: z.string().describe("De qué cuenta de Caja sale, si lo dijo.").optional(),
    fecha: z.string().describe("Día del pago, YYYY-MM-DD. Si no lo dijo, hoy.").optional(),
  }),
  payload: z.object({
    recurring_id: z.guid(),
    period: z.string(),
    kind: z.enum(["pago", "adelanto", "aguinaldo"]),
    amount: z.number().positive(),
    account_id: z.guid(),
    paid_on: z.string(),
    hours: z.number().positive().nullable(),
  }),
  resource: "administracion",
  action: "create",
  async propose(input, ctx) {
    const m = await finCtx("create");
    if (!m.ok) return m;
    const month = input.mes ?? ctx.today.slice(0, 7);
    if (!isMonthKey(month)) return { ok: false, error: "El mes tiene que ser YYYY-MM." };
    const paidOn = input.fecha ?? ctx.today;
    if (!isYmd(paidOn) || paidOn > ctx.today) return { ok: false, error: "La fecha tiene que ser un día real, no futuro (YYYY-MM-DD)." };
    const [items, payments] = await Promise.all([loadRecurring(m.ctx), loadRecurringPayments(m.ctx, addMonths(month, -6), month)]);
    const found = findRecurring(items, input.concepto);
    if (found.ok !== true) return found;
    const r = found.item;
    const kind = input.tipo ?? "pago";
    const s = periodStatus(r, month, payments, m.ctx.today);
    if (kind === "pago" && s.state === "pagado") return { ok: false, error: `${r.name} de ${monthLabel(month)} ya figura pagado.` };
    let hours: number | null = input.horas ?? null;
    let amount = input.importe ?? null;
    if (amount === null) {
      if (kind === "aguinaldo") amount = aguinaldoFor(r, month, payments, m.ctx.today)?.suggested ?? null;
      else if (r.pay_mode === "por_hora") amount = hours && r.hourly_rate ? Math.round(hours * r.hourly_rate * 100) / 100 - s.paid : null;
      else if (kind === "pago") amount = s.remaining ?? s.expected;
    }
    if (!amount || amount <= 0) {
      if (r.pay_mode === "por_hora" && !hours) return { ok: "ask", question: `¿Cuántas horas trabajó ${r.name} en ${monthLabel(month)}?` };
      return { ok: "ask", question: `¿De cuánto es el ${kind === "adelanto" ? "adelanto" : kind === "aguinaldo" ? "aguinaldo" : "pago"} de ${r.name}?` };
    }
    if (r.pay_mode !== "por_hora") hours = null;
    let account = null as null | { id: string; name: string; currency: string };
    if (input.cuenta || !r.account_id) {
      const a = await resolveAccount(input.cuenta, { currency: r.currency, preferExpenseDefault: true });
      if (a.ok !== true) return a;
      account = { id: a.value.id, name: a.value.name, currency: a.value.currency };
    } else {
      const acc = (await loadAccounts(m.ctx)).find((a) => a.id === r.account_id);
      if (acc) account = { id: acc.id, name: acc.name, currency: acc.currency };
      else {
        const a = await resolveAccount(undefined, { currency: r.currency, preferExpenseDefault: true });
        if (a.ok !== true) return a;
        account = { id: a.value.id, name: a.value.name, currency: a.value.currency };
      }
    }
    if (account.currency !== r.currency) return { ok: false, error: `${r.name} se paga en ${r.currency} y esa cuenta es en ${account.currency}.` };
    const rounded = Math.round(amount * 100) / 100;
    return {
      ok: true,
      payload: { recurring_id: r.id, period: month, kind, amount: rounded, account_id: account.id, paid_on: paidOn, hours },
      summary: {
        title: kind === "adelanto" ? `Adelanto a ${r.name}` : kind === "aguinaldo" ? `Aguinaldo de ${r.name}` : `Pagar ${r.name} · ${monthLabel(month)}`,
        lines: [
          { label: "Importe", value: money(rounded, r.currency) },
          ...(hours && r.hourly_rate ? [{ label: "Horas", value: `${hours.toLocaleString("es-AR")} h × ${money(r.hourly_rate, r.currency)}` }] : []),
          { label: "Sale de", value: `${account.name.trim()} (${account.currency})` },
          { label: "Fecha", value: shortDate(paidOn, ctx.today) },
          { label: "Mes", value: monthLabel(month) },
        ],
        confirmLabel: "Registrar pago",
      },
    };
  },
  async execute(p) {
    const r = await attempt(() => payRecurringItem({ recurring_id: p.recurring_id, period: p.period, kind: p.kind, amount: p.amount, account_id: p.account_id, paid_on: p.paid_on, hours: p.hours }));
    if (!r.ok) return r;
    if (!r.value.ok) return { ok: false, error: r.value.error };
    return { ok: true, message: "Pago registrado: ya está en Caja y el mes figura pagado.", href: adminHref.fixed(p.period), data: { movimiento_id: r.value.movementId } };
  },
});

// ── Etiquetas ────────────────────────────────────────────────────────────────

export const dudasDeEtiquetas = defineRead({
  name: "dudas_de_etiquetas",
  label: "Mirando qué no supe etiquetar…",
  module: "admin",
  description:
    "Los gastos e ingresos de Caja que Tex no supo etiquetar solo, con la pregunta y las opciones para cada uno. Usala cuando preguntan qué falta ordenar, " +
    "o para hacerle esas preguntas a la persona de a una (con las opciones como respuestas) y después etiquetar_movimiento con lo que conteste.",
  input: z.object({}),
  resource: "administracion",
  action: "view",
  async run() {
    const m = await modCtx();
    if (!m.ok) return m;
    const { items, total } = await loadDoubts(m.ctx, 15);
    return {
      ok: true,
      data: {
        dudas: total,
        items: items.map((d) => ({ movimiento_id: d.movementId, fecha: d.ymd, importe: money(d.amount, d.currency), detalle: clip(d.description, 80), cuenta: d.accountName, pregunta: d.question, opciones: d.options.map((o) => o.name) })),
      },
      card: {
        kind: "list",
        title: total ? `Tengo ${total === 1 ? "una duda" : `${total} dudas`}` : "Sin dudas",
        icon: "list",
        rows: items.slice(0, 8).map((d) => ({ title: d.description?.trim() || "Sin detalle", subtitle: d.question, amount: { value: money(d.amount, d.currency) }, href: adminHref.labels() })),
        empty: "Todo etiquetado.",
        footer: { label: "Ir a Etiquetas", href: adminHref.labels() },
      },
      ...(items[0] && items[0].options.length ? { replies: items[0].options.map((o) => o.name).slice(0, 4) } : {}),
    };
  },
});

export const etiquetarMovimiento = defineWrite({
  name: "etiquetar_movimiento",
  label: "Preparando la etiqueta…",
  module: "admin",
  description:
    "Prepara el cambio de ETIQUETA de un gasto o ingreso de Caja (o la respuesta a una duda de Tex) para que la persona lo confirme. " +
    "Se busca el movimiento por su id (de dudas_de_etiquetas) o por su detalle. Lo que elige una persona, Tex lo aprende para la próxima.",
  input: z.object({
    movimiento: z.string().min(2).max(120).describe("El movimiento_id, o el detalle del gasto («Pago Lourdes»)."),
    etiqueta: z.string().min(2).max(60).describe("El nombre de la etiqueta."),
  }),
  payload: z.object({ movement_id: z.guid(), label_id: z.guid() }),
  resource: "administracion",
  action: "update",
  async propose(input, ctx) {
    const m = await modCtx("update");
    if (!m.ok) return m;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    type Mv = { id: string; direction: "in" | "out"; description: string | null; amount: number | string; currency: string; occurred_at: string };
    let mv: Mv | null = null;
    if (uuid.test(input.movimiento.trim())) {
      const { data } = await m.ctx.admin.from("cash_movements").select("id, direction, description, amount, currency, occurred_at").eq("id", input.movimiento.trim()).eq("organization_id", m.ctx.orgId).maybeSingle();
      mv = data as Mv | null;
    } else {
      const text = input.movimiento.replace(/[%,()]/g, " ").trim().slice(0, 60);
      const { data } = await m.ctx.admin
        .from("cash_movements")
        .select("id, direction, description, amount, currency, occurred_at")
        .eq("organization_id", m.ctx.orgId)
        .ilike("description", `%${text}%`)
        .gte("occurred_at", new Date(Date.now() - 120 * 86_400_000).toISOString())
        .order("occurred_at", { ascending: false })
        .limit(8);
      const hits = (data ?? []) as Mv[];
      if (hits.length === 0) return { ok: false, error: `No encontré un movimiento de los últimos meses que diga «${input.movimiento}».` };
      if (hits.length > 1) {
        return { ok: "choose", question: "¿Cuál de estos?", options: hits.map((h) => ({ id: h.id, label: `${clip(h.description, 50) ?? "Sin detalle"} · ${money(Number(h.amount), h.currency)}`, detail: shortDate(h.occurred_at.slice(0, 10), ctx.today) })) };
      }
      mv = hits[0];
    }
    if (!mv) return { ok: false, error: "No encontré ese movimiento." };
    const catalog = labelsFor(toCatalog(await loadLabels(m.ctx)), mv.direction);
    const label = findCategoryByName(input.etiqueta, catalog);
    if (!label) return { ok: "ask", question: `No tengo una etiqueta «${input.etiqueta}». ¿Cuál va?`, replies: catalog.slice(0, 4).map((c) => c.name) };
    return {
      ok: true,
      payload: { movement_id: mv.id, label_id: label.id },
      summary: {
        title: "Poner etiqueta",
        lines: [
          { label: mv.direction === "out" ? "Gasto" : "Ingreso", value: `${clip(mv.description, 60) ?? "Sin detalle"} · ${money(Number(mv.amount), mv.currency)}` },
          { label: "Etiqueta", value: label.name },
        ],
        confirmLabel: "Guardar etiqueta",
      },
    };
  },
  async execute(p) {
    const r = await attempt(() => setLabel({ movementId: p.movement_id, labelId: p.label_id }));
    if (!r.ok) return r;
    if (!r.value.ok) return { ok: false, error: r.value.error };
    return { ok: true, message: "Etiqueta guardada. La próxima vez la pongo sola.", href: adminHref.labels() };
  },
});

/** En orden fijo, al final de la lista general (ver ./index.ts). */
export const FINANCE_TOOLS = [finanzasDelMes, fijosYSueldos, dudasDeEtiquetas, pagarFijoOSueldo, etiquetarMovimiento] as const;
