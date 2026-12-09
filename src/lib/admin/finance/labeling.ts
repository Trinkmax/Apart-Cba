/**
 * Cómo se etiqueta un movimiento (migración 088). Puro, con tests.
 *
 * Primero lo que no necesita a Tex, en este orden:
 *   1. paga un gasto fijo o un sueldo → la etiqueta de ese fijo;
 *   2. viene de un comprobante con etiqueta → esa;
 *   3. una persona ya etiquetó un movimiento con la MISMA descripción → esa
 *      (Tex aprende de lo que le corrigen);
 *   4. las palabras de la descripción pegan con UNA sola etiqueta → esa.
 * Si pegan con varias («Pago sueldo Lourdes contenido»: Sueldos y
 * Publicidad) o con ninguna, decide Tex leyendo el texto; y si Tex no está
 * seguro, pregunta con dos o tres opciones en vez de inventar.
 */
import { EXPENSE_CASH_CATEGORIES, INCOME_CASH_CATEGORIES, findCategoryByName, foldText, labelHits } from "../categories";
import type { CategoryGroup, LabelKind, LabelNature } from "../types";

export type CatalogLabel = {
  id: string;
  name: string;
  kind: LabelKind;
  nature: LabelNature;
  group: CategoryGroup;
  keywords: string | null;
  hint: string | null;
  active: boolean;
  display_order: number;
};

export type LabelableMovement = {
  id: string;
  direction: "in" | "out";
  cash_category: string;
  billable_to: string;
  description: string | null;
  amount: number;
  currency: string;
  ymd: string;
  supplier_name: string | null;
  unit_code: string | null;
  account_name: string | null;
  created_by_name: string | null;
  /** La etiqueta del comprobante unido, si tiene. */
  doc_label_id?: string | null;
  /** La etiqueta del gasto fijo o sueldo que paga, si paga uno. */
  recurring_label_id?: string | null;
};

/** Lo que una persona ya decidió (para no volver a preguntar lo mismo). */
export type MemoryExample = { description: string; label_id: string; direction: "in" | "out" };

export type RuleDecision =
  | { kind: "label"; labelId: string; source: "regla" | "comprobante" | "fijo"; reason: string }
  | { kind: "ai"; hints: string[] };

/** ¿Este movimiento lleva etiqueta? Gastos (de quien sea) e ingresos de la empresa que no son cobros de reservas. */
export function isLabelable(m: Pick<LabelableMovement, "direction" | "cash_category" | "billable_to">): boolean {
  if (m.direction === "out") return (EXPENSE_CASH_CATEGORIES as readonly string[]).includes(m.cash_category);
  return m.billable_to === "apartcba" && INCOME_CASH_CATEGORIES.includes(m.cash_category);
}

/** Las etiquetas que puede llevar un movimiento: de gasto si sale, de ingreso si entra. */
export function labelsFor<T extends Pick<CatalogLabel, "kind" | "active">>(catalog: readonly T[], direction: "in" | "out"): T[] {
  const kind: LabelKind = direction === "out" ? "gasto" : "ingreso";
  return catalog.filter((l) => l.active && l.kind === kind);
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Lo que se puede decidir sin Tex. */
export function decideByRules(m: LabelableMovement, catalog: readonly CatalogLabel[], memory: readonly MemoryExample[]): RuleDecision {
  const pool = labelsFor(catalog, m.direction);
  const ids = new Set(pool.map((l) => l.id));
  if (m.recurring_label_id && ids.has(m.recurring_label_id)) {
    return { kind: "label", labelId: m.recurring_label_id, source: "fijo", reason: "Es el pago de un gasto fijo o un sueldo." };
  }
  if (m.doc_label_id && ids.has(m.doc_label_id)) {
    return { kind: "label", labelId: m.doc_label_id, source: "comprobante", reason: "Lo dice el comprobante." };
  }
  const key = foldText(m.description);
  if (key.length >= 3) {
    const same = memory.filter((e) => e.direction === m.direction && foldText(e.description) === key && ids.has(e.label_id));
    const labels = new Set(same.map((e) => e.label_id));
    if (labels.size === 1) {
      return { kind: "label", labelId: same[0].label_id, source: "regla", reason: clip(`Igual que «${m.description?.trim()}», que ya se etiquetó a mano.`, 240) };
    }
  }
  if (m.direction === "in" && m.cash_category === "agency_fee") {
    const fee = findCategoryByName("Honorarios de alquileres", pool);
    if (fee) return { kind: "label", labelId: fee.id, source: "regla", reason: "Son los honorarios de un alquiler tradicional." };
  }
  const hits = distinctHits([m.description, m.supplier_name].filter(Boolean).join(" "), pool);
  if (hits.length === 1) {
    return { kind: "label", labelId: hits[0].categoryId, source: "regla", reason: clip(`Por «${hits[0].keyword}» en la descripción.`, 240) };
  }
  return { kind: "ai", hints: hits.map((h) => h.categoryId) };
}

/**
 * Las etiquetas que pegan con el texto, sin las pistas repetidas: una palabra
 * suelta que ya está adentro de la frase de otra etiqueta no cuenta como otra
 * pista («insumos de limpieza» no es también «Limpieza»).
 */
export function distinctHits(text: string, pool: ReadonlyArray<Pick<CatalogLabel, "id" | "name" | "keywords" | "active" | "display_order">>) {
  const all = labelHits(text, pool);
  return all.filter((h) => !all.some((o) => o !== h && o.phrase && ` ${o.keyword} `.includes(` ${h.keyword} `) && o.keyword !== h.keyword));
}

/**
 * Lo que se ve mientras alguien escribe el concepto en Caja: la etiqueta que
 * va a poner Tex si las palabras no dejan dudas, o las candidatas si dejan.
 */
export function quickSuggest(
  text: string,
  pool: ReadonlyArray<Pick<CatalogLabel, "id" | "name" | "keywords" | "active" | "display_order">>,
): { labelId: string; keyword: string } | { candidates: string[] } | null {
  if (foldText(text).length < 3) return null;
  const hits = distinctHits(text, pool);
  if (hits.length === 1) return { labelId: hits[0].categoryId, keyword: hits[0].keyword };
  if (hits.length > 1) return { candidates: hits.map((h) => h.categoryId) };
  return null;
}

// ── Lo que contesta Tex ──────────────────────────────────────────────────────

export type AiAnswer = {
  etiqueta: string | null;
  confianza: "alta" | "media" | "baja";
  motivo: string;
  pregunta: string | null;
  opciones: string[];
};

export type AiDecision =
  | { kind: "label"; labelId: string; confidence: "alta" | "media"; reason: string }
  | { kind: "doubt"; question: string; options: string[]; reason: string; guess: string | null };

/**
 * Lo que dijo Tex, en algo que se puede guardar: una etiqueta que EXISTE (si
 * nombra una que no existe, es una duda) o una pregunta con 2 a 4 opciones
 * reales. Con confianza baja siempre pregunta.
 */
export function normalizeAiAnswer(a: AiAnswer, m: Pick<LabelableMovement, "direction" | "description" | "amount">, catalog: readonly CatalogLabel[], hints: readonly string[] = [], money: (n: number) => string = String): AiDecision {
  const pool = labelsFor(catalog, m.direction);
  const byName = (name: string | null | undefined) => (name ? findCategoryByName(name, pool) : null);
  const picked = byName(a.etiqueta);
  const reason = clip((a.motivo ?? "").replace(/\s+/g, " ").trim() || "Lo eligió Tex por la descripción.", 240);
  if (picked && a.confianza !== "baja") return { kind: "label", labelId: picked.id, confidence: a.confianza, reason };

  const options: string[] = [];
  const push = (id: string | null | undefined) => {
    if (id && pool.some((l) => l.id === id) && !options.includes(id)) options.push(id);
  };
  push(picked?.id);
  for (const o of a.opciones ?? []) push(byName(o)?.id);
  for (const h of hints) push(h);
  if (options.length < 2) push(findCategoryByName(m.direction === "out" ? "Varios" : "Otros ingresos", pool)?.id);
  const desc = (m.description ?? "").replace(/\s+/g, " ").trim();
  const fallbackQ = desc ? `¿Qué etiqueta lleva «${clip(desc, 80)}» (${money(m.amount)})?` : `¿Qué fue este ${m.direction === "out" ? "gasto" : "ingreso"} de ${money(m.amount)}?`;
  const question = clip((a.pregunta ?? "").replace(/\s+/g, " ").trim() || fallbackQ, 240);
  return { kind: "doubt", question, options: options.slice(0, 4), reason, guess: picked?.id ?? null };
}
