/**
 * Leer planillas que exporta cualquiera (un banco, Mercado Pago, ARCA): CSV
 * con el separador que sea, números a la argentina o a la yanqui, fechas en
 * cualquier orden razonable. Puro.
 */

/** Sin tildes, minúsculas, sin signos: para comparar encabezados. */
export function foldKey(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, " ")
    .trim();
}

const DELIMITERS = [";", ",", "\t", "|"] as const;

/** El separador que más aparece fuera de comillas en las primeras líneas. */
export function sniffDelimiter(text: string): string {
  const sample = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 12);
  let best = ",";
  let bestScore = -1;
  for (const d of DELIMITERS) {
    let total = 0;
    let lines = 0;
    for (const line of sample) {
      let count = 0;
      let quoted = false;
      for (const ch of line) {
        if (ch === '"') quoted = !quoted;
        else if (ch === d && !quoted) count++;
      }
      if (count > 0) {
        total += count;
        lines++;
      }
    }
    // Gana el que aparece en más líneas; a igualdad, el que más veces.
    const score = lines * 1000 + total;
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

/** CSV → filas de celdas (comillas dobles, saltos de línea adentro, BOM). */
export function parseDelimited(text: string, delimiter?: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const d = delimiter ?? sniffDelimiter(src);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === d) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows.map((r) => r.map((c) => c.trim()));
}

/**
 * Un importe escrito como sea: "1.234,56", "1,234.56", "$ 1.234", "(500,00)",
 * "500-", "-1234.5". null si no es un número.
 */
export function parseAmountLoose(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  let s = value.trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (/-\s*$/.test(s)) {
    negative = true;
    s = s.replace(/-\s*$/, "");
  }
  s = s.replace(/[^\d.,+\-]/g, "");
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith("+")) s = s.slice(1);
  if (!/\d/.test(s)) return null;

  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  let normalized: string;
  if (lastDot >= 0 && lastComma >= 0) {
    // Los dos: el último es el decimal.
    const decimal = lastDot > lastComma ? "." : ",";
    const thousands = decimal === "." ? "," : ".";
    normalized = s.split(thousands).join("").replace(decimal, ".");
  } else {
    const sep = lastDot >= 0 ? "." : lastComma >= 0 ? "," : null;
    if (!sep) normalized = s;
    else {
      const parts = s.split(sep);
      const decimals = parts[parts.length - 1].length;
      // Varios separadores, o uno seguido de exactamente 3 dígitos: son miles
      // ("1.234", "12.345.678"). La plata no se escribe con 3 decimales.
      if (parts.length > 2 || decimals === 3) normalized = parts.join("");
      else normalized = `${parts[0]}.${parts[1]}`;
    }
  }
  const n = Number(normalized);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

export type LooseDate = { ymd: string; time: string | null };

const pad = (n: number) => String(n).padStart(2, "0");

function validYmd(y: number, m: number, d: number): string | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * Una fecha escrita como sea: "31/12/2026", "31-12-26 14:30", "2026-12-31",
 * "2026-12-31T10:00:00.000-03:00", "20261231", o el número de serie de Excel.
 * Entre día/mes y mes/día gana día/mes (Argentina) salvo que no pueda ser.
 */
export function parseDateLoose(value: string | number | Date | null | undefined): LooseDate | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const ymd = validYmd(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
    return ymd ? { ymd, time: null } : null;
  }
  if (typeof value === "number") {
    // Serie de Excel: días desde el 30/12/1899.
    if (!Number.isFinite(value) || value < 20000 || value > 80000) return null;
    const ms = Math.round((value - 25569) * 86_400_000);
    const dt = new Date(ms);
    const ymd = validYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    if (!ymd) return null;
    const hasTime = Math.abs(value - Math.trunc(value)) > 1e-6;
    return { ymd, time: hasTime ? `${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())}` : null };
  }
  const s = value.trim();
  if (!s) return null;

  const timeMatch = /(?:[T\s])(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s);
  const time = timeMatch ? `${pad(Number(timeMatch[1]))}:${timeMatch[2]}:${timeMatch[3] ?? "00"}` : null;

  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  if (m) {
    const ymd = validYmd(Number(m[1]), Number(m[2]), Number(m[3]));
    return ymd ? { ymd, time } : null;
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/.exec(s);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    let y = Number(m[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;
    const ymd = validYmd(y, b, a) ?? validYmd(y, a, b);
    return ymd ? { ymd, time } : null;
  }
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) {
    const ymd = validYmd(Number(m[1]), Number(m[2]), Number(m[3]));
    return ymd ? { ymd, time: null } : null;
  }
  return null;
}

export type Table = { headers: string[]; records: string[][]; headerIndex: number };

/**
 * Encuentra la fila de encabezados (la que más nombres conocidos tiene entre
 * las primeras) y devuelve lo que sigue. Los reportes suelen traer un bloque
 * de resumen antes de la tabla de verdad.
 */
export function findTable(rows: string[][], knownHeaders: readonly string[]): Table | null {
  const known = new Set(knownHeaders.map(foldKey));
  let bestIndex = -1;
  let bestHits = 0;
  const limit = Math.min(rows.length, 40);
  for (let i = 0; i < limit; i++) {
    const hits = rows[i].reduce((n, cell) => n + (known.has(foldKey(cell)) ? 1 : 0), 0);
    if (hits > bestHits) {
      bestHits = hits;
      bestIndex = i;
    }
  }
  if (bestIndex < 0 || bestHits < 2) return null;
  const headers = rows[bestIndex];
  const records = rows.slice(bestIndex + 1).filter((r) => r.some((c) => c !== ""));
  return { headers, records, headerIndex: bestIndex };
}

/** Índice de la primera columna cuyo encabezado es alguno de estos nombres (-1 si ninguna). */
export function columnIndex(headers: string[], names: readonly string[]): number {
  const folded = headers.map(foldKey);
  for (const name of names) {
    const i = folded.indexOf(foldKey(name));
    if (i >= 0) return i;
  }
  return -1;
}

/** Un hash corto y estable (FNV-1a, 64 bits en dos mitades) para identificar un renglón. */
export function stableHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((c << 5) | (c >>> 3)), 0x811c9dc5) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}
