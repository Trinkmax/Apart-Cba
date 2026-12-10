/**
 * Tex en Administración (nov-2026): gastos por etiqueta, comprobantes, conciliación
 * y facturación. Sólo existen para las organizaciones con el módulo encendido
 * (`module: "admin"`, ver registry.ts).
 *
 * Mismas reglas que el resto: lo que lee devuelve datos + tarjeta; lo que
 * escribe PROPONE y la persona confirma. Los importes salen siempre del
 * sistema (del comprobante leído, de Caja, de ARCA), nunca del modelo.
 */
import { z } from "zod/v4";
import { createExpense } from "@/lib/actions/admin";
import { confirmAdminDocument, verifyAdminDocument } from "@/lib/actions/admin-documents";
import { runAutoMatch } from "@/lib/actions/admin-reconcile";
import { findCategoryByName, suggestCategory } from "@/lib/admin/categories";
import { docTitle } from "@/lib/admin/comprobantes";
import { ARCA_STATUS_META, MP_STATUS_META, agoLabel, plural } from "@/lib/admin/labels";
import { adminHref } from "@/lib/admin/nav";
import { addMonths, isMonthKey, monthLabel, monthRangeIso, percentChange } from "@/lib/admin/periods";
import { countsForReconcile, reconcileStartIso } from "@/lib/admin/reconcile-window";
import { summarizeExpenses } from "@/lib/admin/summary";
import type { AdminDocument } from "@/lib/admin/types";
import { adminContext } from "@/lib/admin/server/access";
import { docToFields, findMovementCandidates, getDocumentRow } from "@/lib/admin/server/documents";
import { loadInvoicing } from "@/lib/admin/server/invoicing";
import { loadAccounts, loadBalances, loadCategories, loadEntities, loadSuppliers } from "@/lib/admin/server/ledger";
import { suggestLabelFor } from "@/lib/admin/server/labeler";
import { documentCounts, listDocuments, loadExpenses } from "@/lib/admin/server/queries";
import { attempt, defineRead, defineWrite, hrefs } from "../tool";
import { clip, fold, isYmd, money, shortDate } from "../format";
import type { CardRow, TexCard } from "../types";
import { resolveAccount, resolveUnit } from "./_resolve";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** El contexto del módulo para una herramienta: devuelve el error tal cual si no hay acceso. */
async function moduleCtx(action: "view" | "create" | "update" = "view") {
  const r = await attempt(() => adminContext(action));
  if (!r.ok) return { ok: false as const, error: r.error };
  if (!r.value.ok) return { ok: false as const, error: r.value.error };
  return { ok: true as const, ctx: r.value.ctx };
}

// ── Gastos ───────────────────────────────────────────────────────────────────

export const gastosDelNegocio = defineRead({
  name: "gastos_del_negocio",
  label: "Sumando los gastos…",
  module: "admin",
  description:
    "Los gastos del negocio de un mes, por grupo y etiqueta (operación, servicios, equipo, impuestos, comercial…) y por proveedor, comparados con el mes anterior. " +
    "Separa el gasto propio de lo que se pagó por cuenta de propietarios (eso se recupera en la liquidación) y avisa cuántos están sin etiqueta o sin comprobante. " +
    "Usala para «¿en qué gastamos?», «¿cuánto se fue en sueldos?», «¿qué subió este mes?». Para ver movimientos sueltos de Caja usá movimientos o buscar_movimientos.",
  input: z.object({
    mes: z.string().describe("El mes, YYYY-MM. Si no se indica, el mes en curso.").optional(),
  }),
  resource: "administracion",
  action: "view",
  async run(input, ctx) {
    const m = await moduleCtx();
    if (!m.ok) return m;
    const month = input.mes ?? ctx.today.slice(0, 7);
    if (!isMonthKey(month)) return { ok: false, error: "El mes tiene que ser YYYY-MM." };
    const prev = addMonths(month, -1);
    const [categories, suppliers] = await Promise.all([loadCategories(m.ctx), loadSuppliers(m.ctx)]);
    const all = await loadExpenses(m.ctx, { fromIso: monthRangeIso(prev, m.ctx.tz).fromIso, toIso: monthRangeIso(month, m.ctx.tz).toIso }, { categories, suppliers });
    const cur = m.ctx.currency;
    const now = summarizeExpenses(all.filter((e) => e.ymd.startsWith(month)), cur);
    const before = summarizeExpenses(all.filter((e) => e.ymd.startsWith(prev)), cur);
    const change = percentChange(now.own, before.own);
    const beforeByGroup = new Map(before.groups.map((g) => [g.group, g.total]));
    const label = monthLabel(month);

    const cards: TexCard[] = [
      {
        kind: "stats",
        title: `Gastos de ${label}`,
        icon: "chart",
        tiles: [
          { label: "Gasto del negocio", value: money(now.own, cur), tone: "bad" },
          { label: monthLabel(prev), value: money(before.own, cur), hint: change === null ? undefined : `${change > 0 ? "+" : ""}${change.toLocaleString("es-AR")} %` },
          ...(now.recoverable > 0 ? [{ label: "Por cuenta de propietarios", value: money(now.recoverable, cur) }] : []),
          ...(now.withoutCategory > 0 ? [{ label: "Sin etiqueta", value: String(now.withoutCategory), tone: "warn" as const }] : []),
        ],
        footer: { label: "Ver los gastos", href: adminHref.expenses({ mes: month === ctx.today.slice(0, 7) ? undefined : month }) },
      },
    ];
    if (now.groups.length) {
      cards.push({
        kind: "list",
        title: "Por grupo",
        icon: "list",
        rows: now.groups.slice(0, 8).map((g) => ({
          title: g.label,
          subtitle: g.categories.slice(0, 3).map((c) => c.name).join(" · "),
          meta: `${Math.round(g.share)} %`,
          amount: { value: money(g.total, cur) },
          href: adminHref.expenses({ mes: month === ctx.today.slice(0, 7) ? undefined : month, grupo: g.group }),
        })),
      });
    }
    return {
      ok: true,
      data: {
        mes: month,
        moneda: cur,
        gasto_del_negocio: money(now.own, cur),
        mes_anterior: money(before.own, cur),
        variacion_pct: change,
        pagado_por_cuenta_de_propietarios: money(now.recoverable, cur),
        por_grupo: now.groups.map((g) => ({
          grupo: g.label,
          total: money(g.total, cur),
          porcentaje: g.share,
          mes_anterior: money(beforeByGroup.get(g.group) ?? 0, cur),
          etiquetas: g.categories.slice(0, 6).map((c) => ({ etiqueta: c.name, total: money(c.total, cur), gastos: c.count })),
        })),
        principales_proveedores: now.suppliers.slice(0, 8).map((s) => ({ proveedor: s.name, total: money(s.total, cur), gastos: s.count })),
        sin_etiqueta: now.withoutCategory,
        sin_comprobante: now.withoutDocument,
        cantidad: now.ownCount,
      },
      cards,
    };
  },
});

// ── Comprobantes ─────────────────────────────────────────────────────────────

const VISTA = { para_revisar: "bandeja", por_pagar: "por_pagar", confirmados: "confirmados", de_arca: "arca" } as const;

function docRow(d: { id: string; issuer_name: string | null; description: string | null; total_amount: number | null; currency: string; issue_date: string | null; due_date: string | null; status: string; movement_id: string | null; arca_status: AdminDocument["arca_status"] } & Parameters<typeof docTitle>[0], today: string): CardRow {
  const overdue = Boolean(d.due_date && d.due_date < today && !d.movement_id);
  return {
    title: d.issuer_name ?? d.description ?? "Comprobante sin datos",
    subtitle: [docTitle(d), d.issue_date ? shortDate(d.issue_date, today) : null].filter(Boolean).join(" · "),
    badge: d.status === "procesando" ? { label: "Leyendo", tone: "info" } : overdue ? { label: "Vencido", tone: "bad" } : d.arca_status === "valido" ? { label: "Válido en ARCA", tone: "good" } : undefined,
    amount: d.total_amount ? { value: money(d.total_amount, d.currency) } : undefined,
    href: adminHref.document(d.id),
  };
}

export const comprobantes = defineRead({
  name: "comprobantes",
  label: "Mirando los comprobantes…",
  module: "admin",
  description:
    "Las facturas, tickets y boletas cargadas en Administración: las que están para revisar (subidas y sin confirmar), las que están por pagar (confirmadas sin pago, con su vencimiento), " +
    "las confirmadas, o las que vinieron de ARCA y todavía no son un gasto. Se puede buscar por proveedor, CUIT o número. " +
    "Usala para «¿qué me falta revisar?», «¿qué boletas vencen?», «¿cargamos la factura de EPEC?».",
  input: z.object({
    vista: z.enum(["para_revisar", "por_pagar", "confirmados", "de_arca"]).describe("Qué comprobantes. Por defecto, para_revisar.").optional(),
    texto: z.string().max(80).describe("Proveedor, CUIT o número, si buscan uno puntual.").optional(),
  }),
  resource: "administracion",
  action: "view",
  async run(input, ctx) {
    const m = await moduleCtx();
    if (!m.ok) return m;
    const vista = input.vista ?? "para_revisar";
    const [{ rows, total }, counts] = await Promise.all([listDocuments(m.ctx, { view: VISTA[vista], q: input.texto, limit: 40 }), documentCounts(m.ctx)]);
    const titles = { para_revisar: "Comprobantes para revisar", por_pagar: "Por pagar", confirmados: "Comprobantes confirmados", de_arca: "Facturas de ARCA sin gasto" };
    return {
      ok: true,
      data: {
        vista,
        encontrados: total,
        pendientes: { para_revisar: counts.bandeja, por_pagar: counts.por_pagar, de_arca: counts.arca },
        comprobantes: rows.slice(0, 30).map((d) => ({
          id: d.id,
          proveedor: d.issuer_name,
          comprobante: docTitle(d),
          fecha: d.issue_date,
          vence: d.due_date,
          total: d.total_amount ? money(d.total_amount, d.currency) : null,
          detalle: clip(d.description, 80),
          estado: d.status,
          ...(d.status === "confirmado" ? { pagado: Boolean(d.movement_id) } : {}),
          ...(d.warnings ? { avisos_de_lectura: d.warnings } : {}),
          ...(d.extraction_error ? { no_se_pudo_leer: true } : {}),
          arca: ARCA_STATUS_META[d.arca_status].label,
        })),
      },
      card: {
        kind: "list",
        title: `${titles[vista]}${total ? ` (${total})` : ""}`,
        icon: "file",
        rows: rows.slice(0, 10).map((d) => docRow(d, ctx.today)),
        more: Math.max(0, total - Math.min(10, rows.length)),
        empty: vista === "para_revisar" ? "La bandeja está al día." : "No hay comprobantes ahí.",
        footer: { label: "Ir a Comprobantes", href: adminHref.documents(vista === "para_revisar" ? undefined : { vista: VISTA[vista] }) },
      },
    };
  },
});

/** Encuentra UN comprobante por id o por texto (entre los que están para revisar o por pagar). */
async function resolveDocument(ctx: Parameters<typeof listDocuments>[0], query: string): Promise<{ ok: true; doc: AdminDocument } | { ok: false; error: string } | { ok: "choose"; question: string; options: Array<{ id: string; label: string; detail?: string }> }> {
  const q = query.trim();
  if (UUID.test(q)) {
    const doc = await getDocumentRow(ctx, q);
    return doc ? { ok: true, doc } : { ok: false, error: "No encontré ese comprobante." };
  }
  const [inbox, payable] = await Promise.all([listDocuments(ctx, { view: "bandeja", q, limit: 12 }), listDocuments(ctx, { view: "por_pagar", q, limit: 12 })]);
  const hits = [...inbox.rows, ...payable.rows];
  if (hits.length === 0) return { ok: false, error: `No encontré un comprobante para revisar ni por pagar que coincida con «${query}».` };
  if (hits.length === 1) {
    const doc = await getDocumentRow(ctx, hits[0].id);
    return doc ? { ok: true, doc } : { ok: false, error: "No encontré ese comprobante." };
  }
  return {
    ok: "choose",
    question: `Hay ${hits.length} comprobantes que coinciden con «${query}». ¿Cuál?`,
    options: hits.slice(0, 8).map((d) => ({ id: d.id, label: `${d.issuer_name ?? "Sin proveedor"} · ${d.total_amount ? money(d.total_amount, d.currency) : "sin importe"}`, detail: [docTitle(d), d.issue_date].filter(Boolean).join(" · ") })),
  };
}

export const verComprobante = defineRead({
  name: "ver_comprobante",
  label: "Abriendo el comprobante…",
  module: "admin",
  description:
    "Todo lo que se sabe de UN comprobante: lo que se leyó (proveedor, CUIT, tipo y número, fecha, total, etiqueta sugerida), los avisos de la lectura, si ARCA lo verificó, y si en Caja ya hay un gasto que podría ser ese. " +
    "Si recién lo subieron y todavía se está leyendo, espera unos segundos. Usala antes de confirmar_comprobante, y cuando la persona manda un comprobante por el chat.",
  input: z.object({
    comprobante: z.string().min(2).max(120).describe("El id del comprobante, o el proveedor / número para encontrarlo."),
  }),
  resource: "administracion",
  action: "view",
  async run(input, ctx) {
    const m = await moduleCtx();
    if (!m.ok) return m;
    const found = await resolveDocument(m.ctx, input.comprobante);
    if (found.ok === false) return found;
    if (found.ok === "choose") return { ok: true, data: { necesito_elegir: found.question, opciones: found.options }, replies: [] };
    let doc = found.doc;
    // Recién subido: se espera a que termine la lectura (hasta ~14 s).
    for (let i = 0; i < 7 && doc.status === "procesando"; i++) {
      await sleep(2000);
      doc = (await getDocumentRow(m.ctx, doc.id)) ?? doc;
    }
    const [categories, candidates] = await Promise.all([loadCategories(m.ctx), doc.status === "revisar" ? findMovementCandidates(m.ctx, doc) : Promise.resolve([])]);
    const category = categories.find((c) => c.id === doc.category_id);
    const ex = doc.extraction;
    return {
      ok: true,
      data: {
        id: doc.id,
        estado: doc.status === "procesando" ? "todavia_leyendo" : doc.status,
        proveedor: doc.issuer_name,
        cuit: doc.issuer_cuit,
        comprobante: docTitle(doc),
        fecha: doc.issue_date,
        vence: doc.due_date,
        total: doc.total_amount ? money(Number(doc.total_amount), doc.currency) : null,
        detalle: doc.description,
        etiqueta_sugerida: category?.name ?? null,
        ...(ex ? { lectura: { confianza: ex.confianza, es_comprobante: ex.es_comprobante, avisos: ex.avisos, medio_de_pago: ex.medio_de_pago } } : {}),
        ...(doc.extraction_error ? { no_se_pudo_leer: doc.extraction_error } : {}),
        datos_exactos_del_qr_fiscal: Boolean(doc.qr_data),
        arca: { estado: ARCA_STATUS_META[doc.arca_status].label, detalle: doc.arca_message },
        ya_pagado: Boolean(doc.movement_id),
        gastos_de_caja_que_podrian_ser_este: candidates.map((c) => ({ fecha: c.occurred_at.slice(0, 10), importe: money(c.amount, c.currency), cuenta: c.account_name, detalle: clip(c.description, 60), mismo_importe: c.exact })),
        ...(doc.status === "procesando" ? { nota: "Todavía se está leyendo: volvé a consultar en unos segundos." } : {}),
      },
      card: {
        kind: "list",
        title: doc.status === "procesando" ? "Leyendo el comprobante…" : "Comprobante",
        icon: "file",
        rows: [docRow({ ...doc, total_amount: doc.total_amount === null ? null : Number(doc.total_amount) }, ctx.today)],
      },
    };
  },
});

export const verificarEnArca = defineRead({
  name: "verificar_en_arca",
  label: "Consultando a ARCA…",
  module: "admin",
  description:
    "Le pregunta a ARCA si un comprobante de un proveedor existe con ese CAE, número, fecha e importe, y guarda la respuesta en el comprobante. " +
    "Necesita que el comprobante tenga CAE y que la organización tenga ARCA conectado. Usala cuando piden «verificá esta factura» o hay dudas de si una factura es real.",
  input: z.object({
    comprobante: z.string().min(2).max(120).describe("El id del comprobante, o el proveedor / número para encontrarlo."),
  }),
  resource: "administracion",
  action: "update",
  async run(input) {
    const m = await moduleCtx("update");
    if (!m.ok) return m;
    const found = await resolveDocument(m.ctx, input.comprobante);
    if (found.ok === false) return found;
    if (found.ok === "choose") return { ok: true, data: { necesito_elegir: found.question, opciones: found.options } };
    const r = await attempt(() => verifyAdminDocument(found.doc.id));
    if (!r.ok) return r;
    if (!r.value.ok) return { ok: false, error: r.value.error };
    const status = r.value.status;
    return {
      ok: true,
      data: { comprobante: docTitle(found.doc), proveedor: found.doc.issuer_name, resultado: ARCA_STATUS_META[status].label, detalle: r.value.message },
      card: {
        kind: "list",
        title: "Verificación en ARCA",
        icon: "file",
        rows: [
          {
            title: found.doc.issuer_name ?? "Comprobante",
            subtitle: r.value.message,
            badge: { label: ARCA_STATUS_META[status].label, tone: status === "valido" ? "good" : status === "observado" ? "warn" : "bad" },
            href: adminHref.document(found.doc.id),
          },
        ],
      },
    };
  },
});

// ── Conciliación ─────────────────────────────────────────────────────────────

export const conciliacion = defineRead({
  name: "conciliacion",
  label: "Comparando cuentas…",
  module: "admin",
  description:
    "Cómo viene la conciliación: por cada cuenta de Caja, cuántos movimientos del extracto real (Mercado Pago o un extracto importado) todavía no tienen su par en el sistema, " +
    "cuánta plata representan, y si la cuenta de Mercado Pago está conectada y sincronizando. " +
    "Usala para «¿coinciden las cuentas?», «¿qué falta conciliar?», «¿está al día Mercado Pago?».",
  input: z.object({
    cuenta: z.string().max(80).describe("Nombre de la cuenta, si preguntan por una sola.").optional(),
  }),
  resource: "administracion",
  action: "view",
  async run(input) {
    const m = await moduleCtx();
    if (!m.ok) return m;
    let only: string | null = null;
    if (input.cuenta?.trim()) {
      const a = await resolveAccount(input.cuenta);
      if (a.ok === false) return a;
      if (a.ok === "choose") return { ok: true, data: { necesito_elegir: a.question, opciones: a.options } };
      only = a.value.id;
    }
    const [accounts, balances, conns, pending, done] = await Promise.all([
      loadAccounts(m.ctx),
      loadBalances(m.ctx),
      m.ctx.admin.from("admin_mp_connections").select("account_id, nickname, status, last_sync_at, last_sync_error, reported_balance").eq("organization_id", m.ctx.orgId).neq("status", "desconectada"),
      m.ctx.admin.from("admin_statement_lines").select("account_id, direction, amount, occurred_at, description, counterparty").eq("organization_id", m.ctx.orgId).eq("match_status", "pendiente").order("occurred_at", { ascending: false }).limit(2000),
      m.ctx.admin.from("admin_statement_lines").select("account_id").eq("organization_id", m.ctx.orgId).neq("match_status", "pendiente").limit(5000),
    ]);
    type Line = { account_id: string; direction: "in" | "out"; amount: number | string; occurred_at: string; description: string | null; counterparty: string | null };
    // Lo mismo que la pestaña: desde el mes del saldo inicial de cada cuenta (lo anterior ya está en ese saldo).
    const startBy = new Map(accounts.map((a) => [a.id, reconcileStartIso(a.opening_balance_at, m.ctx.tz)]));
    const lines = ((pending.data ?? []) as Line[]).filter((l) => countsForReconcile(l.occurred_at, startBy.get(l.account_id) ?? null));
    const started = new Set([...((done.data ?? []) as Array<{ account_id: string }>).map((d) => d.account_id), ...lines.map((l) => l.account_id)]);
    const connBy = new Map(((conns.data ?? []) as Array<{ account_id: string | null; nickname: string | null; status: keyof typeof MP_STATUS_META; last_sync_at: string | null; last_sync_error: string | null; reported_balance: number | string | null }>).filter((c) => c.account_id).map((c) => [c.account_id!, c]));
    const rows = accounts
      .filter((a) => (only ? a.id === only : started.has(a.id) || connBy.has(a.id)))
      .map((a) => {
        const mine = lines.filter((l) => l.account_id === a.id);
        const sum = (dir: "in" | "out") => mine.filter((l) => l.direction === dir).reduce((s, l) => s + Number(l.amount), 0);
        return { a, mine, entro: sum("in"), salio: sum("out"), conn: connBy.get(a.id) ?? null };
      })
      .sort((x, y) => y.mine.length - x.mine.length);
    const totalPending = rows.reduce((s, r) => s + r.mine.length, 0);

    return {
      ok: true,
      data: {
        sin_conciliar: totalPending,
        cuentas_con_extracto: rows.length,
        cuentas_sin_extracto: only ? undefined : accounts.length - rows.length,
        cuentas: rows.slice(0, 20).map((r) => ({
          cuenta: r.a.name.trim(),
          saldo_en_el_sistema: money(balances[r.a.id] ?? 0, r.a.currency),
          sin_conciliar: r.mine.length,
          ...(r.mine.length ? { falta_cargar_entradas: money(r.entro, r.a.currency), falta_cargar_salidas: money(r.salio, r.a.currency) } : {}),
          ...(r.conn
            ? {
                mercado_pago: MP_STATUS_META[r.conn.status].label,
                ultima_sincronizacion: agoLabel(r.conn.last_sync_at),
                ...(r.conn.last_sync_error ? { problema: r.conn.last_sync_error } : {}),
                ...(r.conn.reported_balance !== null ? { saldo_segun_mercado_pago: money(Number(r.conn.reported_balance), r.a.currency) } : {}),
              }
            : {}),
          ...(only ? { pendientes: r.mine.slice(0, 15).map((l) => ({ fecha: l.occurred_at.slice(0, 10), tipo: l.direction === "in" ? "entró" : "salió", importe: money(Number(l.amount), r.a.currency), quien: l.counterparty, detalle: clip(l.description, 60) })) } : {}),
        })),
        ...(rows.length === 0 ? { nota: "Todavía no se cargó el extracto de ninguna cuenta: se importa en Conciliación, o se conecta Mercado Pago en Cuentas." } : {}),
      },
      card: {
        kind: "list",
        title: totalPending ? `${plural(totalPending, "movimiento sin conciliar", "movimientos sin conciliar")}` : "Conciliación",
        icon: "wallet",
        rows: rows.slice(0, 10).map((r) => ({
          title: r.a.name.trim(),
          subtitle: r.conn ? `Mercado Pago · ${agoLabel(r.conn.last_sync_at)}` : "Extracto importado",
          badge: r.mine.length ? { label: `${r.mine.length} sin conciliar`, tone: "warn" } : { label: "Al día", tone: "good" },
          amount: { value: money(balances[r.a.id] ?? 0, r.a.currency) },
          href: adminHref.reconcile(r.a.id),
        })),
        empty: "Todavía no se cargó el extracto de ninguna cuenta.",
        footer: { label: "Ir a Conciliación", href: adminHref.reconcile() },
      },
    };
  },
});

export const facturacion = defineRead({
  name: "facturacion",
  label: "Sumando lo facturado…",
  module: "admin",
  description:
    "Lo facturado según ARCA en un mes: total (facturas menos notas de crédito), cantidad de comprobantes, el detalle por punto de venta, el acumulado de los últimos 12 meses y la comparación con lo cobrado en Caja. " +
    "Usala para «¿cuánto facturamos?», «¿cuánto llevamos en el año?», «¿facturamos todo lo que cobramos?». Los datos vienen de ARCA (web service o «Mis Comprobantes» importado): si no hay, lo dice.",
  input: z.object({
    mes: z.string().describe("El mes, YYYY-MM. Si no se indica, el mes en curso.").optional(),
    titular: z.string().max(80).describe("Nombre del titular (la sociedad o una persona), si preguntan por uno.").optional(),
  }),
  resource: "administracion",
  action: "view",
  async run(input, ctx) {
    const m = await moduleCtx();
    if (!m.ok) return m;
    const month = input.mes ?? ctx.today.slice(0, 7);
    if (!isMonthKey(month)) return { ok: false, error: "El mes tiene que ser YYYY-MM." };
    let entityId: string | null = null;
    let entityName: string | null = null;
    if (input.titular?.trim()) {
      const q = fold(input.titular);
      const hits = (await loadEntities(m.ctx)).filter((e) => fold(e.name).includes(q) || fold(e.legal_name).includes(q));
      if (hits.length === 0) return { ok: false, error: `No hay un titular «${input.titular}».` };
      if (hits.length > 1) return { ok: true, data: { necesito_elegir: "¿De qué titular?", opciones: hits.map((e) => e.name) } };
      entityId = hits[0].id;
      entityName = hits[0].name;
    }
    const v = await loadInvoicing(m.ctx, month, entityId);
    const cur = v.currency;
    const label = monthLabel(month);
    if (!v.hasAny) {
      return {
        ok: true,
        data: { mes: month, sin_datos: "Todavía no hay comprobantes emitidos cargados. Se traen conectando ARCA (Ajustes) o importando «Mis Comprobantes» (Facturación)." },
        card: { kind: "link", title: "Facturación", description: "Todavía no hay comprobantes emitidos cargados.", href: adminHref.invoicing(), cta: "Abrir" },
      };
    }
    return {
      ok: true,
      data: {
        mes: month,
        ...(entityName ? { titular: entityName } : {}),
        facturado: money(v.total, cur),
        comprobantes: v.count,
        notas_de_credito: v.creditNotes,
        por_punto_de_venta: v.byPointOfSale.map((p) => ({ punto_de_venta: p.pointOfSale, total: money(p.total, cur), comprobantes: p.count })),
        ultimos_12_meses: money(v.last12, cur),
        cobrado_en_caja_ese_mes: money(v.collected, cur),
        ...(v.collected > 0 ? { facturado_sobre_cobrado_pct: Math.round((v.total / v.collected) * 100) } : {}),
        por_mes: v.trend.slice(-6).map((t) => ({ mes: t.month, facturado: money(t.total, cur) })),
      },
      card: {
        kind: "stats",
        title: `Facturado en ${label}${entityName ? ` · ${entityName}` : ""}`,
        icon: "chart",
        tiles: [
          { label: "Facturado", value: money(v.total, cur), hint: plural(v.count, "comprobante", "comprobantes") },
          { label: "Cobrado en Caja", value: money(v.collected, cur) },
          { label: "Últimos 12 meses", value: money(v.last12, cur) },
        ],
        footer: { label: "Ir a Facturación", href: adminHref.invoicing({ mes: month === ctx.today.slice(0, 7) ? undefined : month }) },
      },
    };
  },
});

// ── Acciones ─────────────────────────────────────────────────────────────────

export const cargarGasto = defineWrite({
  name: "cargar_gasto",
  label: "Preparando el gasto…",
  module: "admin",
  description:
    "Prepara un GASTO del negocio para que la persona lo confirme: un egreso de Caja con su etiqueta y su proveedor. No se carga hasta que confirma. " +
    "La etiqueta la pongo yo por el detalle y el proveedor (no hace falta preguntarla); si no estoy seguro, la herramienta devuelve la pregunta con opciones para hacérsela a la persona. " +
    "La cuenta, por defecto, es la de gastos corrientes. Si se imputa a una unidad y es a cargo del propietario, se le descuenta en su liquidación. Para cobros de reservas usá registrar_cobro.",
  input: z.object({
    monto: z.number().positive().describe("Importe positivo."),
    moneda: z.enum(["ARS", "USD", "EUR"]).describe("Sólo si la persona la dijo. Si no, sale de la cuenta.").optional(),
    etiqueta: z.string().max(60).describe("La etiqueta, sólo si la persona la dijo o contestó la pregunta («luz», «lavandería», «sueldos»). Si no, omitir: la pongo yo.").optional(),
    proveedor: z.string().max(160).describe("A quién se le pagó, si lo dijo.").optional(),
    detalle: z.string().max(300).describe("Qué fue, en pocas palabras, como lo dijo la persona.").optional(),
    cuenta: z.string().describe("Nombre de la cuenta de Caja, si la dijo.").optional(),
    fecha: z.string().describe("Día del pago, YYYY-MM-DD. Si no lo dijo, hoy.").optional(),
    unidad: z.string().describe("Código o nombre de la unidad, si el gasto es de un depto puntual.").optional(),
    a_cargo_del_propietario: z.boolean().describe("true si se le descuenta al propietario (requiere unidad).").optional(),
  }),
  payload: z.object({
    amount: z.number().positive(),
    account_id: z.guid(),
    paid_on: z.string(),
    category_id: z.guid().nullable(),
    supplier_name: z.string().max(160).nullable(),
    description: z.string().max(300).nullable(),
    unit_id: z.guid().nullable(),
    billable_to: z.enum(["apartcba", "owner"]),
  }),
  resource: "administracion",
  action: "create",
  async propose(input, ctx) {
    const m = await moduleCtx("create");
    if (!m.ok) return m;
    const paidOn = input.fecha ?? ctx.today;
    if (!isYmd(paidOn)) return { ok: false, error: "La fecha tiene que ser un día real en formato YYYY-MM-DD." };
    if (paidOn > ctx.today) return { ok: false, error: "La fecha del gasto no puede ser futura." };
    const account = await resolveAccount(input.cuenta, { currency: input.moneda, preferExpenseDefault: true });
    if (account.ok !== true) return account;
    let unit: { id: string; code: string; name: string } | null = null;
    if (input.unidad) {
      const u = await resolveUnit(input.unidad);
      if (u.ok !== true) return u;
      unit = u.value;
    }
    const ownerPays = Boolean(input.a_cargo_del_propietario);
    if (ownerPays && !unit) return { ok: false, error: "Para cargárselo al propietario necesito saber de qué unidad es el gasto." };

    // Sólo etiquetas de gasto (las de ingreso son para lo que entra).
    const categories = (await loadCategories(m.ctx)).filter((c) => c.active && (c.kind ?? "gasto") === "gasto");
    let category = input.etiqueta ? findCategoryByName(input.etiqueta, categories) : null;
    let guessed: string | null = null;
    if (input.etiqueta && !category) {
      // Lo dijo con una palabra que no es el nombre de una etiqueta («la luz» → Luz).
      const byKeyword = suggestCategory(input.etiqueta, categories);
      category = byKeyword ? (categories.find((c) => c.id === byKeyword.categoryId) ?? null) : null;
      if (!category) {
        return { ok: "ask", question: `No tengo una etiqueta «${input.etiqueta}». ¿En cuál va?`, replies: categories.slice(0, 4).map((c) => c.name) };
      }
    }
    const a = account.value;
    if (!category) {
      // La pone Tex: por las palabras o leyendo el detalle; si duda, pregunta con opciones.
      const s = await suggestLabelFor(m.ctx, {
        direction: "out",
        description: input.detalle ?? null,
        supplier: input.proveedor ?? null,
        amount: input.monto,
        currency: a.currency,
        cashCategory: "other",
        unitCode: unit?.code ?? null,
        accountName: a.name,
      });
      if (s.kind === "label") {
        category = categories.find((c) => c.id === s.labelId) ?? null;
        guessed = category ? s.reason : null;
      } else if (s.kind === "doubt" && s.options.length >= 2) {
        return { ok: "ask", question: s.question, replies: s.options.map((o) => o.name).slice(0, 4) };
      }
    }
    const description = clip(input.detalle, 300) ?? null;
    return {
      ok: true,
      payload: {
        amount: Math.round(input.monto * 100) / 100,
        account_id: a.id,
        paid_on: paidOn,
        category_id: category?.id ?? null,
        supplier_name: clip(input.proveedor, 160) ?? null,
        description,
        unit_id: unit?.id ?? null,
        billable_to: ownerPays ? ("owner" as const) : ("apartcba" as const),
      },
      summary: {
        title: "Cargar un gasto",
        lines: [
          { label: "Importe", value: money(input.monto, a.currency) },
          { label: "Etiqueta", value: category ? category.name : "La pongo apenas se carga" },
          ...(input.proveedor ? [{ label: "Proveedor", value: input.proveedor }] : []),
          { label: "Sale de", value: `${a.name} (${a.currency})` },
          { label: "Fecha", value: shortDate(paidOn, ctx.today) },
          ...(unit ? [{ label: "Unidad", value: `${unit.code} · ${unit.name}` }] : []),
          ...(unit ? [{ label: "A cargo de", value: ownerPays ? "El propietario (va a su liquidación)" : "El negocio" }] : []),
          ...(description ? [{ label: "Detalle", value: description }] : []),
        ],
        note: guessed ? `La etiqueta la elegí yo: ${guessed.replace(/\.$/, "")}. Si no es, decime cuál.` : undefined,
        confirmLabel: "Cargar gasto",
      },
    };
  },
  async execute(p) {
    const r = await attempt(() => createExpense(p));
    if (!r.ok) return r;
    if (!r.value.ok) return { ok: false, error: r.value.error };
    return { ok: true, message: "Gasto cargado en Caja.", href: adminHref.expenses(), data: { movimiento_id: r.value.movementId } };
  },
});

export const confirmarComprobante = defineWrite({
  name: "confirmar_comprobante",
  label: "Preparando la confirmación…",
  module: "admin",
  description:
    "Prepara la confirmación de un comprobante que está para revisar, con los datos tal como se leyeron: lo deja como gasto en Caja (si ya se pagó), o «por pagar» (si todavía no). " +
    "También sirve para registrar el pago de uno que estaba por pagar. La persona lo confirma con un botón. " +
    "Usá ver_comprobante antes para saber qué dice; si la lectura tiene avisos o le falta el total o la fecha, no lo confirmes: decile que lo revise en la pantalla.",
  input: z.object({
    comprobante: z.string().min(2).max(120).describe("El id del comprobante, o el proveedor / número para encontrarlo."),
    pagado: z.boolean().describe("true si ya se pagó (entra a Caja como gasto); false si queda por pagar."),
    cuenta: z.string().describe("De qué cuenta de Caja salió, si ya se pagó y la persona la dijo.").optional(),
    fecha_pago: z.string().describe("Día del pago, YYYY-MM-DD. Si no lo dijo, la fecha del comprobante.").optional(),
    rubro: z.string().max(60).describe("La etiqueta, sólo si la persona quiere cambiar la sugerida.").optional(),
  }),
  payload: z.object({
    doc_id: z.guid(),
    pagado: z.boolean(),
    account_id: z.guid().nullable(),
    paid_on: z.string().nullable(),
    category_id: z.guid().nullable(),
    was_confirmed: z.boolean(),
  }),
  resource: "administracion",
  action: "create",
  async propose(input, ctx) {
    const m = await moduleCtx("create");
    if (!m.ok) return m;
    const found = await resolveDocument(m.ctx, input.comprobante);
    if (found.ok !== true) return found;
    const doc = found.doc;
    if (doc.status === "procesando") return { ok: false, error: "Ese comprobante todavía se está leyendo. Esperá unos segundos y probá de nuevo." };
    if (doc.status === "descartado") return { ok: false, error: "Ese comprobante está descartado." };
    if (doc.movement_id) return { ok: false, error: "Ese comprobante ya tiene su gasto en Caja." };
    if (doc.status === "confirmado" && !input.pagado) return { ok: false, error: "Ese comprobante ya está confirmado y por pagar." };
    const total = Number(doc.total_amount ?? 0);
    if (!(total > 0) || !doc.issue_date) {
      return { ok: false, error: "A ese comprobante le falta el importe o la fecha: hay que completarlo en la pantalla de Comprobantes antes de confirmarlo." };
    }
    const categories = (await loadCategories(m.ctx)).filter((c) => c.active);
    let category = categories.find((c) => c.id === doc.category_id) ?? null;
    if (input.rubro) {
      const picked = findCategoryByName(input.rubro, categories);
      if (!picked) return { ok: "ask", question: `No tengo una etiqueta «${input.rubro}». ¿En cuál va?`, replies: categories.slice(0, 4).map((c) => c.name) };
      category = picked;
    }
    let accountId: string | null = null;
    let accountLabel: string | null = null;
    let paidOn: string | null = null;
    if (input.pagado) {
      const account = await resolveAccount(input.cuenta, { currency: doc.currency, preferExpenseDefault: true });
      if (account.ok !== true) return account;
      if (account.value.currency !== doc.currency) return { ok: false, error: `El comprobante está en ${doc.currency} y esa cuenta en ${account.value.currency}. Elegí una cuenta en ${doc.currency}.` };
      accountId = account.value.id;
      accountLabel = `${account.value.name} (${account.value.currency})`;
      paidOn = input.fecha_pago ?? (doc.issue_date <= ctx.today ? doc.issue_date : ctx.today);
      if (!isYmd(paidOn) || paidOn > ctx.today) return { ok: false, error: "La fecha de pago tiene que ser un día real, no futuro (YYYY-MM-DD)." };
    }
    const warnings = doc.extraction?.avisos ?? [];
    return {
      ok: true,
      payload: { doc_id: doc.id, pagado: input.pagado, account_id: accountId, paid_on: paidOn, category_id: category?.id ?? null, was_confirmed: doc.status === "confirmado" },
      summary: {
        title: input.pagado ? (doc.status === "confirmado" ? "Registrar el pago de un comprobante" : "Confirmar un comprobante como gasto") : "Confirmar un comprobante (queda por pagar)",
        lines: [
          { label: "Proveedor", value: doc.issuer_name ?? "Sin nombre" },
          { label: "Comprobante", value: `${docTitle(doc)} · ${shortDate(doc.issue_date, ctx.today)}` },
          { label: "Importe", value: money(total, doc.currency) },
          { label: "Etiqueta", value: category?.name ?? "La pongo apenas se confirma" },
          ...(accountLabel ? [{ label: "Sale de", value: accountLabel }] : []),
          ...(paidOn ? [{ label: "Pagado el", value: shortDate(paidOn, ctx.today) }] : []),
          ...(!input.pagado && doc.due_date ? [{ label: "Vence", value: shortDate(doc.due_date, ctx.today) }] : []),
        ],
        note: warnings.length ? `Ojo, al leerlo quedó esta duda: ${warnings[0]}` : undefined,
        confirmLabel: input.pagado ? "Confirmar gasto" : "Confirmar",
      },
    };
  },
  async execute(p) {
    const m = await moduleCtx("create");
    if (!m.ok) return m;
    const doc = await getDocumentRow(m.ctx, p.doc_id);
    if (!doc) return { ok: false, error: "Ese comprobante ya no existe." };
    const base = docToFields(doc);
    const currency: "ARS" | "USD" | "EUR" = base.currency === "USD" ? "USD" : base.currency === "EUR" ? "EUR" : "ARS";
    const fields = { ...base, currency, category_id: p.category_id };
    const payment = p.pagado && p.account_id && p.paid_on ? ({ mode: "pagado", account_id: p.account_id, paid_on: p.paid_on } as const) : ({ mode: "pendiente" } as const);
    if (doc.status === "confirmado") {
      if (payment.mode !== "pagado") return { ok: false, error: "Ese comprobante ya estaba confirmado." };
      const { payAdminDocument } = await import("@/lib/actions/admin-documents");
      const r = await attempt(() => payAdminDocument(doc.id, payment));
      if (!r.ok) return r;
      if (!r.value.ok) return { ok: false, error: r.value.error };
      return { ok: true, message: "Pago registrado: el gasto ya está en Caja.", href: adminHref.document(doc.id) };
    }
    const r = await attempt(() => confirmAdminDocument(doc.id, fields, payment));
    if (!r.ok) return r;
    if (!r.value.ok) return { ok: false, error: r.value.error };
    return {
      ok: true,
      message: r.value.movementId ? "Comprobante confirmado: el gasto ya está en Caja." : "Comprobante confirmado: queda por pagar.",
      href: r.value.movementId ? hrefs.cash() : adminHref.documents({ vista: "por_pagar" }),
      data: { movimiento_id: r.value.movementId },
    };
  },
});

export const conciliarCuenta = defineWrite({
  name: "conciliar_cuenta",
  label: "Preparando la conciliación…",
  module: "admin",
  description:
    "Prepara el cruce automático de una cuenta: une cada movimiento del extracto con el movimiento de Caja que coincide al centavo y en fecha (hasta 3 días). " +
    "No inventa ni crea movimientos: lo que no coincide queda para resolver a mano en la pantalla. La persona lo confirma con un botón.",
  input: z.object({
    cuenta: z.string().min(1).max(80).describe("Nombre de la cuenta de Caja."),
  }),
  payload: z.object({ account_id: z.guid(), account_name: z.string() }),
  resource: "administracion",
  action: "update",
  async propose(input) {
    const m = await moduleCtx("update");
    if (!m.ok) return m;
    const a = await resolveAccount(input.cuenta);
    if (a.ok !== true) return a;
    // Desde el mes de su saldo inicial, igual que la pestaña (lo anterior ya está en ese saldo).
    const start = reconcileStartIso(a.value.opening_balance_at, m.ctx.tz);
    let q = m.ctx.admin.from("admin_statement_lines").select("id", { count: "exact", head: true }).eq("organization_id", m.ctx.orgId).eq("account_id", a.value.id).eq("match_status", "pendiente");
    if (start) q = q.gte("occurred_at", start);
    const { count } = await q;
    if (!count) return { ok: false, error: `${a.value.name} no tiene movimientos del extracto sin conciliar.` };
    return {
      ok: true,
      payload: { account_id: a.value.id, account_name: a.value.name.trim() },
      summary: {
        title: "Conciliar una cuenta",
        lines: [
          { label: "Cuenta", value: a.value.name.trim() },
          { label: "Sin conciliar", value: plural(count, "movimiento", "movimientos") },
        ],
        note: "Sólo se unen los que coinciden al centavo y en fecha. Lo demás queda para resolver a mano.",
        confirmLabel: "Conciliar",
      },
    };
  },
  async execute(p) {
    const r = await attempt(() => runAutoMatch(p.account_id));
    if (!r.ok) return r;
    if (!r.value.ok) return { ok: false, error: r.value.error };
    const n = r.value.matched;
    return { ok: true, message: n ? `${plural(n, "movimiento conciliado", "movimientos conciliados")} en ${p.account_name}.` : `No había coincidencias exactas en ${p.account_name}: lo que queda se resuelve a mano.`, href: adminHref.reconcile(p.account_id), data: { conciliados: n } };
  },
});

/** En orden fijo (van al final de la lista general: ver ../tools/index.ts). */
export const ADMIN_TOOLS = [gastosDelNegocio, comprobantes, verComprobante, conciliacion, facturacion, verificarEnArca, cargarGasto, confirmarComprobante, conciliarCuenta] as const;
