import { countFreshness, countTone, daysAgoLabel } from "@/lib/cash/control";
import { money } from "@/lib/tex/format";
import type { LastCount } from "@/lib/actions/cash-control";

export const ACCOUNT_TYPE_LABEL: Record<string, string> = {
  efectivo: "Efectivo",
  banco: "Banco",
  mp: "Billetera",
  crypto: "Cripto",
  tarjeta: "Tarjeta",
  otro: "Otra",
};

export type ControlTone = "ok" | "info" | "warn" | "bad" | "muted";

/**
 * Lo que dice la cuenta sobre su último control, en una frase y un color:
 * «Coincidía · hoy», «Ajustada −$ 2.000 · hace 3 días», «Arrancó ayer».
 */
export function controlStatus(
  account: { opening_balance_at: string | null; currency: string; lastCount: LastCount | null },
  nowMs: number,
): { label: string; tone: ControlTone; stale: boolean } {
  if (!account.opening_balance_at) return { label: "Sin saldo inicial", tone: "warn", stale: true };
  const last = account.lastCount;
  const at = last?.counted_at ?? account.opening_balance_at;
  const { freshness, days } = countFreshness(at, nowMs);
  const when = daysAgoLabel(days);
  const stale = freshness === "hace_tiempo";
  if (!last || last.kind === "inicio") {
    return { label: stale ? `Arrancó ${when} · falta arquear` : `Arrancó ${when}`, tone: stale ? "warn" : "info", stale };
  }
  const { tone } = countTone(last.counted_balance, last.system_balance);
  if (tone === "coincide") return { label: `Coincidía · ${when}`, tone: stale ? "warn" : "ok", stale };
  const diff = `${last.difference > 0 ? "+" : "−"}${money(Math.abs(last.difference), account.currency)}`;
  if (last.adjusted) return { label: `Ajustada ${diff} · ${when}`, tone: stale ? "warn" : "info", stale };
  return { label: `Diferencia ${diff} sin ajustar · ${when}`, tone: "bad", stale };
}

export const TONE_CLASS: Record<ControlTone, string> = {
  ok: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  info: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
  warn: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  bad: "bg-rose-500/12 text-rose-700 dark:text-rose-300",
  muted: "bg-muted text-muted-foreground",
};

export const TONE_DOT: Record<ControlTone, string> = {
  ok: "bg-emerald-500",
  info: "bg-sky-500",
  warn: "bg-amber-500",
  bad: "bg-rose-500",
  muted: "bg-muted-foreground/40",
};
