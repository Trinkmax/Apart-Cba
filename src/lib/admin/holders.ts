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
  // Para qué es la cuenta, no de quién.
  "nueva", "nuevo", "vieja", "viejo", "corporativa", "corporativo", "principal", "secundaria", "operativa", "operativo", "general",
  "reserva", "reservas", "alquiler", "alquileres", "propietario", "propietarios", "huesped", "huespedes", "empresa", "negocio",
  "sucursal", "local", "oficina", "fondo", "fondos", "fijo", "plazo", "inversion", "inversiones", "ahorros", "cta", "cte",
  "transferencia", "transferencias", "cobro", "cobros", "pagos", "sena", "senas", "garantia", "garantias", "deposito", "depositos",
  "comun", "unica", "extra", "rio", "norte", "sur", "centro", "digital", "online", "internacional", "exterior", "cambio", "blue",
  "oficial", "cripto", "crypto", "wallet", "tarjetas", "visa", "master", "mastercard", "amex", "cabal", "naranjax",
  "mensual", "mensuales", "temporario", "temporarios", "limpieza", "mantenimiento", "sueldos", "impuestos", "proveedores", "socios",
];

/**
 * Nombres de pila y apodos frecuentes (sin tildes). Lo que sobra del nombre de
 * una cuenta tiene que parecerse a una persona: «Caja chica Nueva Córdoba» no
 * es de «Nueva» ni «Tarjeta corporativa» de «Corporativa». Quedan afuera a
 * propósito los que también son un lugar o una cosa (Rosario, Mercedes, Pilar,
 * Luz, Victoria): proponer de menos se corrige con un toque; proponer una
 * persona que no existe hace dudar de todo lo demás.
 */
const FIRST_NAMES = new Set(
  `
  abel adrian agustin alan alberto aldo alejandro alex alexis alfredo andres angel antonio ariel armando arturo axel
  bautista benicio benjamin braian brian bruno bryan camilo carlos cesar christian ciro claudio cristian damian daniel
  dante dario david diego dylan eduardo elias emanuel emiliano emmanuel enzo ernesto esteban ezequiel fabian fabricio
  facundo federico felipe fernando francisco franco gabriel gael gaston genaro gerardo german gino gonzalo gregorio
  guillermo gustavo hector hernan horacio hugo ian ignacio isaac ismael ivan javier joaquin joel jonatan jonathan jorge
  jose juan julian julio kevin lautaro leandro leonardo leonel lionel lisandro lorenzo luca lucas luciano luis manuel
  marcelo marcos mariano mario martin mateo matias matteo mauricio mauro maximiliano miguel nahuel nestor nicolas
  norberto octavio omar oscar osvaldo pablo pascual patricio pedro rafael ramiro ramon raul renzo ricardo roberto rodrigo
  rogelio rolando ruben salvador samuel santiago santino saul sebastian sergio simon thiago tiago tomas ulises uriel
  valentin vicente victor walter
  abril adriana agustina ailen alejandra aldana alicia analia ana andrea angela antonella ayelen barbara beatriz belen
  betina bianca brenda camila candela carina carla carolina catalina cecilia celeste cintia claudia constanza cristina
  cynthia daniela debora delfina diana eliana elena elsa emilia erica erika estefania eugenia evelyn fabiana fernanda
  florencia gabriela gisela giselle gloria graciela guadalupe ines irene isabel ivana jesica jessica jimena josefina
  juana julia julieta karina lara laura lidia liliana lorena lourdes lucia luciana luisa macarena magdalena maite malena
  marcela maria mariana marina marta martina melina melisa micaela milagros miriam mirta monica morena nadia nancy
  natalia nelida nicole noelia norma olga oriana paola patricia paula priscila ramona renata rocio romina rosa roxana
  sabrina sandra sara silvana silvia sofia soledad sonia stella susana tamara tatiana teresa valentina valeria vanesa
  vanessa veronica violeta virginia viviana ximena yamila yanina yesica zoe zulema
  agus ale andy anto bauti belu benja beto cami cande caro cata ceci cele charly clau coni cris dani delfi edu emi euge
  eze facu fede feli fer flor fran gabi gaby gonza guada guille gus javi jime joaco juampi juanchi juani juanma juli
  lau lauti leo lili lore lucho luli maca majo male manu marce mari marian marti mati mauri maxi meli mica mili moni
  nacho nando nati nico noe pancho pao pato pau pepe pili pipo quique rami rochi rodri romi sabri santi seba sil sofi
  sole tami tere tincho tito tomi toto vale valen vane vero vicky xime yami yani
  `
    .split(/\s+/)
    .filter(Boolean),
);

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
 * una que nombra a la sociedad o a la organización («Mercado Pago apartcba») va
 * a la sociedad; el resto propone a la persona que queda después de sacar el
 * banco, si lo que queda es un nombre de pila conocido o se repite entre
 * cuentas («MATI» en cuatro). Con una sola palabra rara no se inventa a nadie.
 */
export function guessHolders(accounts: ReadonlyArray<{ id: string; name: string }>, opts: { orgName?: string | null } = {}): HoldersGuess {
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
  /** Palabra del nombre de una sociedad → la clave de su grupo. */
  const companyWord = new Map<string, string>();
  const unassigned: string[] = [];

  // Primero las sociedades: después una cuenta sin la marca puede nombrarlas.
  for (const a of perAccount) {
    if (!a.isCompany) continue;
    const words = a.all.filter((w) => !SMALL_WORDS.has(w));
    const base = words.filter((w) => !COMPANY_MARK.test(w));
    if (base.length === 0) continue;
    const mark = words.find((w) => COMPANY_MARK.test(w)) ?? "";
    const key = `s:${base.join(" ")}`;
    const name = `${base.map(capitalize).join(" ")}${mark && mark !== "sociedad" ? ` ${mark.toUpperCase()}` : ""}`;
    const g = groups.get(key) ?? { key, name, kind: "sociedad" as const, accountIds: [] };
    g.accountIds.push(a.id);
    groups.set(key, g);
    for (const w of a.rest) if (w.length >= 4 && !companyWord.has(w)) companyWord.set(w, key);
  }

  // El nombre de la organización también es la sociedad, aunque ninguna cuenta diga «SAS».
  const orgName = (opts.orgName ?? "").replace(/\s+/g, " ").trim();
  const orgTokens = tokens(orgName).filter((w) => !COMPANY_MARK.test(w) && !SMALL_WORDS.has(w));
  const orgWords = [...orgTokens.filter((w) => !isProviderWord(w)), orgTokens.join("")].filter((w) => w.length >= 4);
  const ORG_KEY = "s:org";

  for (const a of perAccount) {
    if (a.isCompany) {
      if (!a.all.some((w) => !SMALL_WORDS.has(w) && !COMPANY_MARK.test(w))) unassigned.push(a.id);
      continue;
    }
    const named = a.rest.find((w) => companyWord.has(w));
    if (named) {
      groups.get(companyWord.get(named)!)!.accountIds.push(a.id);
      continue;
    }
    if (orgWords.length > 0 && a.rest.some((w) => orgWords.includes(w))) {
      // Si alguna cuenta ya trajo una sociedad, la organización es esa; si no, se propone con su nombre.
      const existing = [...groups.values()].find((g) => g.kind === "sociedad");
      const g = existing ?? { key: ORG_KEY, name: orgName, kind: "sociedad" as const, accountIds: [] };
      g.accountIds.push(a.id);
      groups.set(g.key, g);
      continue;
    }
    const known = (w: string) => FIRST_NAMES.has(w);
    const eligible = a.rest.filter((w) => w.length >= 3 && (known(w) || (frequency.get(w) ?? 0) >= 2));
    if (eligible.length === 0) {
      unassigned.push(a.id);
      continue;
    }
    // Un nombre de pila conocido le gana a una palabra que sólo se repite; después, la más repetida; a igualdad, la última (el nombre va al final).
    let pick = eligible[eligible.length - 1];
    for (const w of eligible) {
      const better = Number(known(w)) - Number(known(pick)) || (frequency.get(w) ?? 0) - (frequency.get(pick) ?? 0);
      if (better > 0) pick = w;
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
