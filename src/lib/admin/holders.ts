/**
 * ¿De quién es cada cuenta? Adivina los titulares mirando cómo se llaman las
 * cuentas de Caja («BRUBANK MAURI», «PERSONAL PAY MATI», «APARTCBA SAS»). Puro.
 *
 * Es sólo una propuesta para el primer paso del módulo: la persona la corrige
 * antes de guardar. Nunca asigna nada por su cuenta.
 */
import type { EntityKind } from "./types";

/** Bancos, billeteras y palabras que describen la cuenta, no a su dueño. */
const PROVIDER_WORDS = [
  "brubank", "bbva", "frances", "galicia", "santander", "macro", "nacion", "provincia", "bancor", "cordoba", "icbc", "hsbc",
  "patagonia", "supervielle", "credicoop", "comafi", "hipotecario", "itau", "ciudad",
  "naranja", "nx", "uala", "lemon", "belo", "prex", "wise", "payoneer", "paypal", "binance", "cocos", "ripio", "buenbit",
  "personal", "pay", "mercado", "pago", "mp", "modo", "cuenta", "dni", "dolar", "dolares", "dolarapp", "app", "usd", "ars", "usdt",
  "pesos", "peso", "efectivo", "caja", "chica", "fuerte", "banco", "cuentas", "otras", "otra", "externas", "externa", "varios",
  "test", "prueba", "ahorro", "corriente", "tarjeta", "credito", "debito", "virtual", "billetera", "gastos", "corrientes", "sueldo",
];

const SMALL_WORDS = new Set(["de", "del", "la", "el", "los", "las", "y", "en", "a", "the"]);
const COMPANY_MARK = /^(sas|srl|sa|sh|scs|sociedad)$/;

function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

function tokens(name: string): string[] {
  return fold(name)
    // «S.A.S.», «S. R. L.» y «S.A.» escritos con puntos son una sola palabra.
    .replace(/\bs\.\s*a\.\s*s\b\.?/g, " sas ")
    .replace(/\bs\.\s*r\.\s*l\b\.?/g, " srl ")
    .replace(/\bs\.\s*a\b\.?/g, " sa ")
    .split(/[^a-z0-9ñ]+/)
    .filter(Boolean);
}

/** Distancia de edición ≤ 1 (para «personay» ≈ «personal»). */
function nearlyEqual(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

function isProviderWord(word: string): boolean {
  if (SMALL_WORDS.has(word) || /^\d+$/.test(word)) return true;
  if (PROVIDER_WORDS.includes(word)) return true;
  // Un typo de una marca larga sigue siendo la marca.
  return word.length >= 6 && PROVIDER_WORDS.some((p) => p.length >= 6 && nearlyEqual(word, p));
}

const capitalize = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

export type HolderSuggestion = {
  /** Clave estable para la UI. */
  key: string;
  name: string;
  kind: EntityKind;
  accountIds: string[];
};

export type HoldersGuess = {
  holders: HolderSuggestion[];
  /** Cuentas cuyo nombre no dice de quién son («EFECTIVO»). */
  unassigned: string[];
};

/**
 * Propone titulares a partir de los nombres de las cuentas. Una cuenta con una
 * marca de sociedad («SAS», «SRL») propone la sociedad con el nombre entero;
 * el resto propone a la persona que queda después de sacar el banco.
 */
export function guessHolders(accounts: ReadonlyArray<{ id: string; name: string }>): HoldersGuess {
  const perAccount = accounts.map((a) => {
    const all = tokens(a.name);
    const isCompany = all.some((w) => COMPANY_MARK.test(w));
    const rest = all.filter((w) => !isProviderWord(w) && !COMPANY_MARK.test(w));
    return { id: a.id, all, rest, isCompany };
  });

  // Qué tan seguido aparece cada palabra candidata: el nombre de la persona se repite entre sus cuentas.
  const frequency = new Map<string, number>();
  for (const a of perAccount) for (const w of new Set(a.rest)) frequency.set(w, (frequency.get(w) ?? 0) + 1);

  const groups = new Map<string, HolderSuggestion>();
  const unassigned: string[] = [];

  for (const a of perAccount) {
    if (a.isCompany) {
      const words = a.all.filter((w) => !SMALL_WORDS.has(w));
      const base = words.filter((w) => !COMPANY_MARK.test(w));
      if (base.length === 0) {
        unassigned.push(a.id);
        continue;
      }
      const mark = words.find((w) => COMPANY_MARK.test(w)) ?? "";
      const key = `s:${base.join(" ")}`;
      const name = `${base.map(capitalize).join(" ")}${mark && mark !== "sociedad" ? ` ${mark.toUpperCase()}` : ""}`;
      const g = groups.get(key) ?? { key, name, kind: "sociedad" as const, accountIds: [] };
      g.accountIds.push(a.id);
      groups.set(key, g);
      continue;
    }
    if (a.rest.length === 0) {
      unassigned.push(a.id);
      continue;
    }
    // La palabra más repetida entre las cuentas; a igualdad, la última (el nombre va al final).
    let pick = a.rest[a.rest.length - 1];
    for (const w of a.rest) if ((frequency.get(w) ?? 0) > (frequency.get(pick) ?? 0)) pick = w;
    if (pick.length < 3) {
      unassigned.push(a.id);
      continue;
    }
    const key = `p:${pick}`;
    const g = groups.get(key) ?? { key, name: capitalize(pick), kind: "persona" as const, accountIds: [] };
    g.accountIds.push(a.id);
    groups.set(key, g);
  }

  const holders = [...groups.values()].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "sociedad" ? -1 : 1;
    return b.accountIds.length - a.accountIds.length || a.name.localeCompare(b.name, "es");
  });
  return { holders, unassigned };
}

/** Colores para distinguir titulares de un vistazo (la sociedad primero, sobria). */
export const HOLDER_COLORS = ["#0f766e", "#2563eb", "#9333ea", "#db2777", "#ea580c", "#ca8a04", "#059669", "#0891b2", "#4f46e5", "#be123c"];

export function holderColor(index: number): string {
  return HOLDER_COLORS[index % HOLDER_COLORS.length];
}
