import "server-only";
import { after } from "next/server";
import { ymdInTz } from "@/lib/dates";
import { createAdminClient } from "@/lib/supabase/server";
import { money } from "@/lib/tex/format";
import { EXPENSE_CASH_CATEGORIES, INCOME_CASH_CATEGORIES } from "../categories";
import { decideByRules, isLabelable, labelsFor, normalizeAiAnswer, type CatalogLabel, type LabelableMovement, type MemoryExample } from "../finance/labeling";
import type { AdminCategory } from "../types";
import { num } from "../types";
import { adminSystemContext, logAdminError, type ActionResult, type AdminCtx } from "./access";
import { aiBudgetLeft } from "./ai-budget";
import { labelingAvailable, labelWithTex, type AiItem } from "./label-ai";
import { loadLabels, toCatalog } from "./labels";

/**
 * El etiquetador (migración 088): le pone etiqueta a los gastos e ingresos de
 * Caja apenas se cargan, venga de donde venga (el botón «Registrar gasto», un
 * movimiento de Caja, un comprobante, Tex, un gasto fijo). Lo inequívoco lo
 * decide la regla; el resto, Tex en tandas; si Tex duda, queda la pregunta.
 *
 * Nunca pisa lo que eligió una persona: toda escritura automática es
 * condicional a que el movimiento siga sin etiqueta.
 */

const AI_BATCH = 20;
const MAX_ATTEMPTS = 3;

type MovementRow = {
  id: string;
  direction: "in" | "out";
  category: string;
  billable_to: "apartcba" | "owner" | "guest";
  description: string | null;
  amount: number | string;
  currency: string;
  occurred_at: string;
  admin_category_id: string | null;
  ref_type: string | null;
  created_by: string | null;
  supplier: { name: string } | null;
  unit: { code: string } | null;
  account: { name: string } | null;
};

const MOVEMENT_SELECT =
  "id, direction, category, billable_to, description, amount, currency, occurred_at, admin_category_id, ref_type, created_by, supplier:admin_suppliers(name), unit:units(code), account:cash_accounts(name)";

type LabelRow = { movement_id: string; status: "etiquetado" | "duda" | "error"; source: string | null; attempts: number; cost_usd: number | string; updated_at: string };

export type LabelRun = { labeled: number; doubts: number; errors: number; skipped: number; costUsd: number; remaining: number };

/** Lo que las personas ya etiquetaron a mano (los ejemplos de Tex y la regla de «igual que»). */
async function loadMemory(ctx: AdminCtx): Promise<MemoryExample[]> {
  const { data } = await ctx.admin
    .from("admin_movement_labels")
    .select("movement_id")
    .eq("organization_id", ctx.orgId)
    .eq("status", "etiquetado")
    .eq("source", "persona")
    .order("updated_at", { ascending: false })
    .limit(80);
  const ids = ((data ?? []) as Array<{ movement_id: string }>).map((r) => r.movement_id);
  if (!ids.length) return [];
  const { data: movs } = await ctx.admin.from("cash_movements").select("id, description, direction, admin_category_id").eq("organization_id", ctx.orgId).in("id", ids);
  return ((movs ?? []) as Array<{ description: string | null; direction: "in" | "out"; admin_category_id: string | null }>)
    .filter((m) => m.description && m.admin_category_id)
    .map((m) => ({ description: m.description!, label_id: m.admin_category_id!, direction: m.direction }));
}

/**
 * Los movimientos que esperan etiqueta: sin etiqueta y sin una duda abierta.
 * Un error se reintenta pasados 10 minutos; uno que ya falló 3 veces, recién a
 * la semana (o cuando una persona pide «Que Tex las etiquete ahora»: `force`).
 */
async function pendingIds(ctx: AdminCtx, limit: number, force = false): Promise<{ ids: string[]; remaining: number }> {
  const ids: string[] = [];
  const blocked = new Set<string>();
  const { data: rows } = await ctx.admin
    .from("admin_movement_labels")
    .select("movement_id, status, attempts, updated_at")
    .eq("organization_id", ctx.orgId)
    .in("status", ["duda", "error"])
    .limit(5000);
  const tenMinAgo = Date.now() - 10 * 60_000;
  const weekAgo = Date.now() - 7 * 86_400_000;
  for (const r of (rows ?? []) as Array<{ movement_id: string; status: string; attempts: number; updated_at: string }>) {
    const at = Date.parse(r.updated_at);
    if (r.status === "duda") blocked.add(r.movement_id);
    else if (!force && (at > tenMinAgo || (r.attempts >= MAX_ATTEMPTS && at > weekAgo))) blocked.add(r.movement_id);
  }
  let remaining = 0;
  for (let from = 0; from < 20_000; from += 1000) {
    const { data } = await ctx.admin
      .from("cash_movements")
      .select("id, direction, category, billable_to")
      .eq("organization_id", ctx.orgId)
      .is("admin_category_id", null)
      .in("category", [...new Set([...EXPENSE_CASH_CATEGORIES, ...INCOME_CASH_CATEGORIES])])
      .order("occurred_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + 999);
    const page = (data ?? []) as Array<{ id: string; direction: "in" | "out"; category: string; billable_to: string }>;
    for (const m of page) {
      if (blocked.has(m.id) || !isLabelable({ direction: m.direction, cash_category: m.category, billable_to: m.billable_to })) continue;
      remaining++;
      if (ids.length < limit) ids.push(m.id);
    }
    if (page.length < 1000) break;
  }
  return { ids, remaining: Math.max(0, remaining - ids.length) };
}

async function loadMovements(ctx: AdminCtx, ids: readonly string[]): Promise<MovementRow[]> {
  const out: MovementRow[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await ctx.admin.from("cash_movements").select(MOVEMENT_SELECT).eq("organization_id", ctx.orgId).in("id", ids.slice(i, i + 200));
    out.push(...((data ?? []) as unknown as MovementRow[]));
  }
  return out;
}

async function labelRowsFor(ctx: AdminCtx, ids: readonly string[]): Promise<Map<string, LabelRow>> {
  const map = new Map<string, LabelRow>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await ctx.admin.from("admin_movement_labels").select("movement_id, status, source, attempts, cost_usd, updated_at").eq("organization_id", ctx.orgId).in("movement_id", ids.slice(i, i + 200));
    for (const r of (data ?? []) as LabelRow[]) map.set(r.movement_id, r);
  }
  return map;
}

/** Las pistas que no necesitan a Tex: el comprobante unido y el gasto fijo que paga. */
async function linkedLabels(ctx: AdminCtx, ids: readonly string[]): Promise<{ doc: Map<string, string>; recurring: Map<string, string> }> {
  const doc = new Map<string, string>();
  const recurring = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const [docs, pays] = await Promise.all([
      ctx.admin.from("admin_documents").select("movement_id, category_id").eq("organization_id", ctx.orgId).neq("status", "descartado").in("movement_id", chunk),
      ctx.admin.from("admin_recurring_payments").select("movement_id, recurring:admin_recurring(category_id)").eq("organization_id", ctx.orgId).in("movement_id", chunk),
    ]);
    for (const d of (docs.data ?? []) as Array<{ movement_id: string | null; category_id: string | null }>) if (d.movement_id && d.category_id) doc.set(d.movement_id, d.category_id);
    for (const p of (pays.data ?? []) as unknown as Array<{ movement_id: string | null; recurring: { category_id: string | null } | null }>) {
      if (p.movement_id && p.recurring?.category_id) recurring.set(p.movement_id, p.recurring.category_id);
    }
  }
  return { doc, recurring };
}

async function creatorNames(ctx: AdminCtx, rows: readonly MovementRow[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.map((r) => r.created_by).filter((x): x is string => Boolean(x)))];
  if (!ids.length) return new Map();
  const { data } = await ctx.admin.from("user_profiles").select("user_id, full_name").in("user_id", ids);
  return new Map(((data ?? []) as Array<{ user_id: string; full_name: string | null }>).map((p) => [p.user_id, (p.full_name ?? "").split(" ")[0] || "Alguien"]));
}

function toLabelable(ctx: AdminCtx, r: MovementRow, names: Map<string, string>, links: { doc: Map<string, string>; recurring: Map<string, string> }): LabelableMovement {
  return {
    id: r.id,
    direction: r.direction,
    cash_category: r.category,
    billable_to: r.billable_to,
    description: r.description,
    amount: num(r.amount),
    currency: r.currency,
    ymd: ymdInTz(new Date(r.occurred_at), ctx.tz),
    supplier_name: r.supplier?.name ?? null,
    unit_code: r.unit?.code ?? null,
    account_name: r.account?.name ?? null,
    created_by_name: r.created_by ? (names.get(r.created_by) ?? null) : null,
    doc_label_id: links.doc.get(r.id) ?? null,
    recurring_label_id: links.recurring.get(r.id) ?? null,
  };
}

/**
 * La categoría de Caja acompaña a la etiqueta en los gastos propios que no
 * maneja otro módulo (mismo criterio que `setExpenseMeta`): Caja y
 * Administración no pueden decir cosas distintas. Lo que paga un propietario
 * conserva su categoría (sale así en la liquidación) y un ingreso nunca cambia.
 */
function categoryPatch(r: Pick<MovementRow, "direction" | "ref_type" | "billable_to" | "category">, label: Pick<AdminCategory, "cash_category">): Record<string, unknown> {
  if (r.direction !== "out" || r.ref_type || r.billable_to !== "apartcba") return {};
  if (!(EXPENSE_CASH_CATEGORIES as readonly string[]).includes(r.category)) return {};
  return r.category === label.cash_category ? {} : { category: label.cash_category };
}

async function saveRow(ctx: AdminCtx, row: Record<string, unknown>): Promise<void> {
  const { error } = await ctx.admin.from("admin_movement_labels").upsert({ organization_id: ctx.orgId, ...row }, { onConflict: "movement_id" });
  if (error) logAdminError("labeler.saveRow", error);
}

/**
 * Un error o una duda se anotan sólo si el movimiento SIGUE sin etiqueta: una
 * persona pudo elegirla mientras Tex pensaba, y ese registro (del que Tex
 * aprende) no se pisa.
 */
async function saveIfStillUnlabeled(ctx: AdminCtx, movementId: string, row: Record<string, unknown>): Promise<boolean> {
  const { data } = await ctx.admin.from("cash_movements").select("admin_category_id").eq("id", movementId).eq("organization_id", ctx.orgId).maybeSingle();
  if (!data || (data as { admin_category_id: string | null }).admin_category_id) return false;
  await saveRow(ctx, { movement_id: movementId, ...row });
  return true;
}

/** Etiqueta automática: sólo si el movimiento sigue sin etiqueta. */
async function applyAuto(
  ctx: AdminCtx,
  r: MovementRow,
  label: AdminCategory,
  meta: { source: "tex" | "regla" | "comprobante" | "fijo"; confidence: "alta" | "media"; reason: string; cost: number; attempts: number },
): Promise<boolean> {
  const { data, error } = await ctx.admin
    .from("cash_movements")
    .update({ admin_category_id: label.id, ...categoryPatch(r, label) })
    .eq("id", r.id)
    .eq("organization_id", ctx.orgId)
    .is("admin_category_id", null)
    .select("id");
  if (error) {
    logAdminError("labeler.applyAuto", error);
    return false;
  }
  if (!data?.length) return false;
  await saveRow(ctx, { movement_id: r.id, status: "etiquetado", source: meta.source, confidence: meta.confidence, reason: meta.reason, question: null, options: [], attempts: meta.attempts, cost_usd: meta.cost, decided_by: null });
  return true;
}

/**
 * Etiqueta los movimientos pedidos (o, sin ids, los que esperan, de los más
 * nuevos a los más viejos). Nunca lanza.
 */
export async function labelMovements(ctx: AdminCtx, ids?: readonly string[], opts: { limit?: number; force?: boolean } = {}): Promise<LabelRun> {
  const run: LabelRun = { labeled: 0, doubts: 0, errors: 0, skipped: 0, costUsd: 0, remaining: 0 };
  try {
    const aiLimit = Math.min(opts.limit ?? 60, 200);
    let target: string[];
    if (ids) target = [...new Set(ids)].slice(0, 200);
    else {
      // Las reglas no cuestan IA: miran lo pendiente de a 200 (lo más nuevo primero); a Tex van, como mucho, `limit`.
      const p = await pendingIds(ctx, 200, opts.force);
      target = p.ids;
      run.remaining = p.remaining;
    }
    if (!target.length) return run;

    const [labels, rows, existing, memory, links] = await Promise.all([loadLabels(ctx), loadMovements(ctx, target), labelRowsFor(ctx, target), loadMemory(ctx), linkedLabels(ctx, target)]);
    const catalog: CatalogLabel[] = toCatalog(labels);
    const byId = new Map(labels.map((l) => [l.id, l]));
    const names = await creatorNames(ctx, rows);

    const forAi: Array<{ row: MovementRow; item: AiItem; attempts: number; cost: number }> = [];
    for (const r of rows) {
      const prev = existing.get(r.id);
      if (r.admin_category_id || prev?.status === "duda" || (prev?.source === "persona" && prev.status === "etiquetado")) {
        run.skipped++;
        continue;
      }
      if (!isLabelable({ direction: r.direction, cash_category: r.category, billable_to: r.billable_to })) {
        run.skipped++;
        continue;
      }
      const m = toLabelable(ctx, r, names, links);
      const decision = decideByRules(m, catalog, memory);
      if (decision.kind === "label") {
        const label = byId.get(decision.labelId);
        if (label && (await applyAuto(ctx, r, label, { source: decision.source, confidence: "alta", reason: decision.reason, cost: num(prev?.cost_usd), attempts: prev?.attempts ?? 0 }))) run.labeled++;
        else run.skipped++;
        continue;
      }
      if (labelsFor(catalog, r.direction).length === 0) {
        run.skipped++;
        continue;
      }
      // Pasada la semana, un movimiento que agotó los intentos vuelve a empezar.
      const tries = prev && prev.attempts >= MAX_ATTEMPTS ? 1 : (prev?.attempts ?? 0) + 1;
      forAi.push({ row: r, item: { n: forAi.length + 1, movement: m, hints: decision.hints }, attempts: tries, cost: num(prev?.cost_usd) });
    }

    const queued = forAi.slice(0, aiLimit);
    run.remaining += forAi.length - queued.length;
    if (!queued.length) return run;
    // Sin Tex en la organización, sin clave o sin presupuesto: quedan pendientes (no cuenta como intento) y se
    // reintentan solos cuando vuelva a haber. Mientras tanto, la regla siguió etiquetando lo demás.
    if (!labelingAvailable() || ctx.organization.tex_enabled === false || (await aiBudgetLeft(ctx)) <= 0) {
      run.skipped += queued.length;
      return run;
    }

    for (let i = 0; i < queued.length; i += AI_BATCH) {
      const batch = queued.slice(i, i + AI_BATCH).map((x, j) => ({ ...x, item: { ...x.item, n: j + 1 } }));
      const res = await labelWithTex({ items: batch.map((b) => b.item), catalog, memory, money });
      run.costUsd += res.costUsd;
      const share = batch.length ? Math.round((res.costUsd / batch.length) * 1_000_000) / 1_000_000 : 0;
      const total = (b: (typeof batch)[number]) => Math.round((b.cost + share) * 1_000_000) / 1_000_000;
      if (!res.ok) {
        // Un problema de configuración (la clave) no es culpa del movimiento: no gasta intentos.
        for (const b of batch) {
          const saved = await saveIfStillUnlabeled(ctx, b.row.id, { status: "error", reason: res.error.slice(0, 240), attempts: res.scope === "config" ? Math.max(0, b.attempts - 1) : b.attempts, cost_usd: total(b) });
          if (saved) run.errors++;
          else run.skipped++;
        }
        if (res.scope === "config") break;
        continue;
      }
      for (const b of batch) {
        const answer = res.answers.get(b.item.n);
        if (!answer) {
          if (await saveIfStillUnlabeled(ctx, b.row.id, { status: "error", reason: "Tex no contestó por este movimiento.", attempts: b.attempts, cost_usd: total(b) })) run.errors++;
          else run.skipped++;
          continue;
        }
        const d = normalizeAiAnswer(answer, b.item.movement, catalog, b.item.hints, (n) => money(n, b.item.movement.currency));
        if (d.kind === "label") {
          const label = byId.get(d.labelId);
          if (label && (await applyAuto(ctx, b.row, label, { source: "tex", confidence: d.confidence, reason: d.reason, cost: total(b), attempts: b.attempts }))) run.labeled++;
          else run.skipped++;
        } else if (await saveIfStillUnlabeled(ctx, b.row.id, { status: "duda", source: null, confidence: "baja", reason: d.reason, question: d.question, options: d.options, attempts: b.attempts, cost_usd: total(b), decided_by: null })) {
          run.doubts++;
        } else {
          run.skipped++;
        }
      }
    }
  } catch (e) {
    logAdminError("labelMovements", e);
  }
  run.costUsd = Math.round(run.costUsd * 1_000_000) / 1_000_000;
  return run;
}

/**
 * Etiqueta elegida por una persona (o confirmada al contestar una duda). Pisa
 * lo que hubiera: la persona manda. `labelId` null saca la etiqueta.
 */
export async function setMovementLabel(ctx: AdminCtx, movementId: string, labelId: string | null): Promise<ActionResult<{ accountId: string; billableTo: string }>> {
  const { data: mv } = await ctx.admin.from("cash_movements").select("id, direction, category, billable_to, ref_type, account_id").eq("id", movementId).eq("organization_id", ctx.orgId).maybeSingle();
  const row = mv as (Pick<MovementRow, "id" | "direction" | "category" | "billable_to" | "ref_type"> & { account_id: string }) | null;
  if (!row) return { ok: false, error: "No encontramos ese movimiento." };
  if (!isLabelable({ direction: row.direction, cash_category: row.category, billable_to: row.billable_to })) {
    return { ok: false, error: "Ese movimiento no lleva etiqueta (es un cobro de reserva, una transferencia o un ajuste)." };
  }
  let label: AdminCategory | null = null;
  if (labelId) {
    label = (await loadLabels(ctx)).find((l) => l.id === labelId) ?? null;
    if (!label) return { ok: false, error: "Esa etiqueta ya no existe." };
    const wanted = row.direction === "out" ? "gasto" : "ingreso";
    if ((label.kind ?? (label.group_key === "ingresos" ? "ingreso" : "gasto")) !== wanted) {
      return { ok: false, error: row.direction === "out" ? "Ésa es una etiqueta de ingreso: elegí una de gasto." : "Ésa es una etiqueta de gasto: elegí una de ingreso." };
    }
  }
  const patch = { admin_category_id: label?.id ?? null, ...(label ? categoryPatch(row, label) : {}) };
  const { error } = await ctx.admin.from("cash_movements").update(patch).eq("id", row.id).eq("organization_id", ctx.orgId);
  if (error) return { ok: false, error: "No se pudo guardar la etiqueta." };
  if (label) {
    await saveRow(ctx, { movement_id: row.id, status: "etiquetado", source: "persona", confidence: null, reason: null, question: null, options: [], decided_by: ctx.userId });
  } else {
    await ctx.admin.from("admin_movement_labels").delete().eq("movement_id", row.id).eq("organization_id", ctx.orgId);
  }
  return { ok: true, accountId: row.account_id, billableTo: row.billable_to };
}

/** Deja el rastro de que una persona eligió la etiqueta al cargar el movimiento. */
export async function recordChosenLabel(ctx: Pick<AdminCtx, "admin" | "orgId" | "userId">, movementId: string): Promise<void> {
  const { error } = await ctx.admin
    .from("admin_movement_labels")
    .upsert({ movement_id: movementId, organization_id: ctx.orgId, status: "etiquetado", source: "persona", decided_by: ctx.userId, options: [] }, { onConflict: "movement_id" });
  if (error) logAdminError("recordChosenLabel", error);
}

/**
 * Después de responder (no hace esperar a nadie): etiqueta lo que se acaba de
 * cargar. Para cualquier action de la organización, tenga o no el contexto del
 * módulo. Si la función muere antes, lo levanta el barrido del cron.
 */
export function labelSoon(orgId: string, movementIds: readonly string[], actor: { userId: string; name?: string | null }): void {
  const ids = movementIds.filter(Boolean);
  if (!ids.length) return;
  const work = async () => {
    const ctx = await adminSystemContext(orgId, actor);
    if (!ctx) return;
    await labelMovements(ctx, ids);
  };
  try {
    after(() => work().catch((e) => logAdminError("labelSoon", e)));
  } catch {
    // Fuera de un request (script, test): se corre en el momento.
    void work().catch((e) => logAdminError("labelSoon", e));
  }
}

/** El barrido del cron (cada 5 min): unas decenas por organización, lo más nuevo primero. */
export async function runLabelSweep(): Promise<{ orgs: number; labeled: number; doubts: number }> {
  const admin = createAdminClient();
  const { data } = await admin.from("organizations").select("id").eq("admin_enabled", true).neq("active", false);
  let labeled = 0;
  let doubts = 0;
  const orgs = (data ?? []) as Array<{ id: string }>;
  for (const o of orgs) {
    const ctx = await adminSystemContext(o.id, { userId: "00000000-0000-0000-0000-000000000000", name: "Tex" });
    if (!ctx) continue;
    const r = await labelMovements(ctx, undefined, { limit: 40 });
    labeled += r.labeled;
    doubts += r.doubts;
  }
  return { orgs: orgs.length, labeled, doubts };
}

export type LabelSuggestion =
  | { kind: "label"; labelId: string; name: string; reason: string; byTex: boolean }
  | { kind: "doubt"; question: string; options: Array<{ id: string; name: string }> }
  | { kind: "none" };

/**
 * La etiqueta de un gasto que TODAVÍA no se cargó (Tex en el chat, antes de
 * proponer): primero las reglas, después Tex. Si Tex duda, devuelve la
 * pregunta con sus opciones para hacérsela a la persona ahí mismo.
 */
export async function suggestLabelFor(
  ctx: AdminCtx,
  m: { direction: "in" | "out"; description: string | null; supplier: string | null; amount: number; currency: string; cashCategory: string; unitCode?: string | null; accountName?: string | null },
): Promise<LabelSuggestion> {
  try {
    const labels = await loadLabels(ctx);
    const catalog = toCatalog(labels);
    const memory = await loadMemory(ctx);
    const movement: LabelableMovement = {
      id: "nuevo",
      direction: m.direction,
      cash_category: m.cashCategory,
      billable_to: "apartcba",
      description: m.description,
      amount: m.amount,
      currency: m.currency,
      ymd: ctx.today,
      supplier_name: m.supplier,
      unit_code: m.unitCode ?? null,
      account_name: m.accountName ?? null,
      created_by_name: ctx.actorName.split(" ")[0] ?? null,
    };
    const name = (id: string) => labels.find((l) => l.id === id)?.name ?? "";
    const rule = decideByRules(movement, catalog, memory);
    if (rule.kind === "label") return { kind: "label", labelId: rule.labelId, name: name(rule.labelId), reason: rule.reason, byTex: false };
    if (!labelingAvailable() || ctx.organization.tex_enabled === false || (await aiBudgetLeft(ctx)) <= 0 || !(m.description || m.supplier)) {
      return rule.hints.length ? { kind: "doubt", question: "¿Qué etiqueta lleva?", options: rule.hints.map((id) => ({ id, name: name(id) })) } : { kind: "none" };
    }
    const res = await labelWithTex({ items: [{ n: 1, movement, hints: rule.hints }], catalog, memory, money });
    if (!res.ok) return { kind: "none" };
    const answer = res.answers.get(1);
    if (!answer) return { kind: "none" };
    const d = normalizeAiAnswer(answer, movement, catalog, rule.hints, (n) => money(n, m.currency));
    if (d.kind === "label") return { kind: "label", labelId: d.labelId, name: name(d.labelId), reason: d.reason, byTex: true };
    return { kind: "doubt", question: d.question, options: d.options.map((id) => ({ id, name: name(id) })).filter((o) => o.name) };
  } catch (e) {
    logAdminError("suggestLabelFor", e);
    return { kind: "none" };
  }
}
