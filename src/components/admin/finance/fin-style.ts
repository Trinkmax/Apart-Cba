/**
 * Los colores de Finanzas (validados con el script de dataviz, claro y
 * oscuro, todos los pares): entra = teal, fijo = violeta, variable = naranja,
 * sin etiqueta = gris, pérdida = rosa. La ganancia va en la tinta del texto.
 * Se declaran como variables CSS en el contenedor para que el modo oscuro
 * cambie en un solo lugar.
 */
export const FIN_VARS =
  "[--fin-in:#0d9488] [--fin-fixed:#7c3aed] [--fin-var:#ea580c] [--fin-none:#a1a1aa] [--fin-loss:#e11d48] [--fin-ink:#18181b] [--fin-grid:rgba(0,0,0,0.07)] dark:[--fin-fixed:#8b5cf6] dark:[--fin-none:#71717a] dark:[--fin-loss:#f43f5e] dark:[--fin-ink:#e4e4e7] dark:[--fin-grid:rgba(255,255,255,0.08)]";

const SYM: Record<string, string> = { ARS: "$", USD: "US$", EUR: "€" };

/** «$ 2,3 M», «$ 850 mil», «$ 12.500»: para ejes y etiquetas chicas. */
export function compactMoney(n: number, currency = "ARS"): string {
  const sign = n < 0 ? "−" : "";
  const a = Math.abs(n);
  const sym = SYM[currency] ?? currency;
  if (a >= 1e6) return `${sign}${sym} ${(a / 1e6).toLocaleString("es-AR", { maximumFractionDigits: a >= 1e8 ? 0 : 1 })} M`;
  if (a >= 1e4) return `${sign}${sym} ${Math.round(a / 1e3).toLocaleString("es-AR")} mil`;
  return `${sign}${sym} ${Math.round(a).toLocaleString("es-AR")}`;
}

/** Ticks redondos para un eje que va de `min` a `max` (incluye el 0). */
export function niceTicks(min: number, max: number, count = 4): number[] {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  const span = hi - lo || 1;
  const raw = span / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 0.001; v += step) out.push(Math.round(v * 100) / 100);
  if (out[out.length - 1] < hi) out.push(out[out.length - 1] + step);
  return out;
}
