/**
 * El cruce entre lo que dice la cuenta (extracto) y lo que dice el sistema
 * (Caja). Puro, con tests.
 *
 * Qué se concilia solo: mismo sentido, mismo importe al centavo (contra el
 * neto que entró a la cuenta o contra el bruto de la operación, porque en Caja
 * un cobro suele cargarse por lo que pagó el huésped y no por lo que quedó
 * después de la comisión) y hasta 3 días de diferencia. Lo demás se SUGIERE y
 * decide una persona: un cruce mal hecho esconde justo la diferencia que esto
 * existe para encontrar.
 */

export type MatchLine = {
  id: string;
  direction: "in" | "out";
  amount: number;
  /** Bruto de la operación si difiere del neto (cobro con comisión). */
  gross: number | null;
  occurredAt: string;
  description?: string | null;
  counterparty?: string | null;
};

export type MatchMovement = {
  id: string;
  direction: "in" | "out";
  amount: number;
  occurredAt: string;
  description?: string | null;
  party?: string | null;
};

export type MatchBasis = "neto" | "bruto";

export type MatchCandidate = {
  movementId: string;
  score: number;
  basis: MatchBasis;
  /** Días entre los dos (0 = el mismo día). */
  dayDiff: number;
  /** Diferencia de importe (0 en los exactos). */
  amountDiff: number;
  exact: boolean;
};

export type MatchOptions = {
  /** Días de margen para conciliar solo (default 3). */
  autoWindowDays?: number;
  /** Días de margen para sugerir (default 10). */
  suggestWindowDays?: number;
  /** Diferencia de importe tolerada para SUGERIR (fracción; default 0.5 %). */
  approxTolerance?: number;
};

const DAY = 86_400_000;
const CENT = 0.005;

function dayDiff(a: string, b: string): number {
  const d = Math.abs(Date.parse(a) - Date.parse(b));
  return Number.isFinite(d) ? d / DAY : Number.POSITIVE_INFINITY;
}

const STOP = new Set([
  "pago", "pagos", "cobro", "cobros", "transferencia", "transf", "reserva", "reservas", "gasto", "gastos", "para", "desde",
  "hacia", "cuenta", "mercado", "varios", "otro", "otros", "noche", "noches", "dinero", "recibida", "enviada", "ingreso", "egreso",
]);

/** Palabras con algo de identidad (≥ 4 letras, sin las genéricas), sin tildes. */
export function meaningfulTokens(...texts: Array<string | null | undefined>): Set<string> {
  const out = new Set<string>();
  for (const t of texts) {
    if (!t) continue;
    const folded = t
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase();
    for (const w of folded.split(/[^a-z0-9]+/)) {
      if (w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w)) out.add(w);
    }
  }
  return out;
}

function sharesToken(a: Set<string>, b: Set<string>): boolean {
  for (const w of a) if (b.has(w)) return true;
  return false;
}

/** Los movimientos del sistema que podrían ser este renglón, del mejor al peor. */
export function findCandidates(line: MatchLine, movements: readonly MatchMovement[], options: MatchOptions = {}): MatchCandidate[] {
  const suggestWindow = options.suggestWindowDays ?? 10;
  const tolerance = options.approxTolerance ?? 0.005;
  const lineTokens = meaningfulTokens(line.description, line.counterparty);
  const out: MatchCandidate[] = [];

  for (const m of movements) {
    if (m.direction !== line.direction) continue;
    const days = dayDiff(line.occurredAt, m.occurredAt);
    if (days > suggestWindow) continue;

    const netDiff = Math.abs(m.amount - line.amount);
    const grossDiff = line.gross !== null ? Math.abs(m.amount - line.gross) : Number.POSITIVE_INFINITY;
    const basis: MatchBasis = grossDiff < netDiff ? "bruto" : "neto";
    const diff = Math.min(netDiff, grossDiff);
    const reference = basis === "bruto" && line.gross !== null ? line.gross : line.amount;
    const exact = diff < CENT;
    if (!exact && diff > Math.max(reference * tolerance, 1)) continue;

    let score = exact ? 100 : 60;
    score -= Math.min(days, suggestWindow) * 6;
    if (basis === "bruto") score -= 2;
    if (lineTokens.size > 0 && sharesToken(lineTokens, meaningfulTokens(m.description, m.party))) score += 15;
    out.push({
      movementId: m.id,
      score: Math.round(score * 10) / 10,
      basis,
      dayDiff: Math.round(days * 10) / 10,
      amountDiff: Math.round(diff * 100) / 100,
      exact,
    });
  }
  return out.sort((a, b) => b.score - a.score || a.dayDiff - b.dayDiff);
}

export type AutoPair = { lineId: string; movementId: string; basis: MatchBasis; dayDiff: number };

export type MatchResult = {
  /** Lo que se concilia solo. */
  pairs: AutoPair[];
  /** Para lo que quedó pendiente: hasta 5 candidatos por renglón. */
  suggestions: Record<string, MatchCandidate[]>;
};

/**
 * Cruza renglones pendientes contra movimientos libres. Empareja de mejor a
 * peor puntaje, cada movimiento una sola vez. Dos cobros iguales el mismo día
 * se cruzan entre sí en orden: son intercambiables para el saldo, y si una
 * persona necesita el otro orden lo deshace.
 */
export function matchStatement(lines: readonly MatchLine[], movements: readonly MatchMovement[], options: MatchOptions = {}): MatchResult {
  const autoWindow = options.autoWindowDays ?? 3;
  const all = new Map<string, MatchCandidate[]>();
  type Edge = { lineId: string; c: MatchCandidate; lineAt: number };
  const edges: Edge[] = [];

  for (const line of lines) {
    const cands = findCandidates(line, movements, options);
    all.set(line.id, cands);
    for (const c of cands) {
      if (c.exact && c.dayDiff <= autoWindow) edges.push({ lineId: line.id, c, lineAt: Date.parse(line.occurredAt) || 0 });
    }
  }
  edges.sort((a, b) => b.c.score - a.c.score || a.c.dayDiff - b.c.dayDiff || a.lineAt - b.lineAt);

  const usedLines = new Set<string>();
  const usedMovements = new Set<string>();
  const pairs: AutoPair[] = [];
  for (const e of edges) {
    if (usedLines.has(e.lineId) || usedMovements.has(e.c.movementId)) continue;
    usedLines.add(e.lineId);
    usedMovements.add(e.c.movementId);
    pairs.push({ lineId: e.lineId, movementId: e.c.movementId, basis: e.c.basis, dayDiff: e.c.dayDiff });
  }

  const suggestions: Record<string, MatchCandidate[]> = {};
  for (const line of lines) {
    if (usedLines.has(line.id)) continue;
    const free = (all.get(line.id) ?? []).filter((c) => !usedMovements.has(c.movementId)).slice(0, 5);
    if (free.length) suggestions[line.id] = free;
  }
  return { pairs, suggestions };
}

export type ReconciliationTotals = {
  lines: number;
  matched: number;
  pending: number;
  ignored: number;
  /** Plata del extracto que el sistema no tiene (por sentido). */
  pendingIn: number;
  pendingOut: number;
  /** Movimientos del sistema que el extracto no muestra. */
  orphanMovements: number;
  orphanIn: number;
  orphanOut: number;
  /** 0–100: cuánto del extracto ya está explicado. */
  progress: number;
};

export function reconciliationTotals(
  lines: ReadonlyArray<{ match_status: "pendiente" | "conciliado" | "ignorado"; direction: "in" | "out"; amount: number }>,
  orphans: ReadonlyArray<{ direction: "in" | "out"; amount: number }>,
): ReconciliationTotals {
  const t: ReconciliationTotals = {
    lines: lines.length,
    matched: 0,
    pending: 0,
    ignored: 0,
    pendingIn: 0,
    pendingOut: 0,
    orphanMovements: orphans.length,
    orphanIn: 0,
    orphanOut: 0,
    progress: 100,
  };
  for (const l of lines) {
    if (l.match_status === "conciliado") t.matched++;
    else if (l.match_status === "ignorado") t.ignored++;
    else {
      t.pending++;
      if (l.direction === "in") t.pendingIn += l.amount;
      else t.pendingOut += l.amount;
    }
  }
  for (const o of orphans) {
    if (o.direction === "in") t.orphanIn += o.amount;
    else t.orphanOut += o.amount;
  }
  const r2 = (n: number) => Math.round(n * 100) / 100;
  t.pendingIn = r2(t.pendingIn);
  t.pendingOut = r2(t.pendingOut);
  t.orphanIn = r2(t.orphanIn);
  t.orphanOut = r2(t.orphanOut);
  t.progress = t.lines === 0 ? 100 : Math.round(((t.matched + t.ignored) / t.lines) * 100);
  return t;
}
