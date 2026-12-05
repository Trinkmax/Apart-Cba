/**
 * La nota de una liquidación (migración 087): lo que el equipo se deja escrito
 * al lado del propietario para no tener que abrirla a ver qué le falta. Una por
 * liquidación. El propietario no la ve nunca: no está en el documento, ni en el
 * PDF, ni en el link que se le manda, ni cuando entra con su usuario.
 */
import { can } from "@/lib/permissions";
import { fold } from "@/lib/tex/format";
import type { Organization, UserRole } from "@/lib/types/database";

/** Espejo del CHECK de `settlement_notes.body`. */
export const SETTLEMENT_NOTE_MAX = 500;

export interface SettlementNote {
  body: string;
  /** Quién la escribió. `null` mientras se está guardando. */
  by: string | null;
  /** «04/12 14:10», en la hora de la organización. */
  at: string | null;
}

/** Por id de liquidación; la que no está, no tiene nota. */
export type SettlementNotes = Record<string, SettlementNote>;

/**
 * Va con el módulo Administración (`admin_enabled`, hoy sólo Apart CBA), igual
 * que Arqueo y Deudas. La ve y la escribe quien edita liquidaciones: el
 * propietario con usuario sólo las mira.
 */
export function settlementNotesOn(
  organization: Pick<Organization, "admin_enabled">,
  role: UserRole,
): boolean {
  return Boolean(organization.admin_enabled) && can(role, "settlements", "update");
}

/**
 * Lo que más se anota, con las palabras de quien lo pidió. Los que terminan en
 * dos puntos invitan a decir cuál: «Falta un gasto: la luz».
 */
export const SETTLEMENT_NOTE_SUGGESTIONS = [
  "No corresponde pagar",
  "Falta un gasto:",
  "Falta un servicio:",
] as const;

export const suggestionLabel = (suggestion: string) => suggestion.replace(/:$/, "");

/** Suma una sugerencia a lo escrito, sin pisar nada. */
export function withSuggestion(text: string, suggestion: string): string {
  const added = suggestion.endsWith(":") ? `${suggestion} ` : suggestion;
  return text.trim() ? `${text.trimEnd()}\n${added}` : added;
}

/** ¿Lo escrito ya dice esa sugerencia? (entonces no hace falta ofrecerla) */
export function hasSuggestion(text: string, suggestion: string): boolean {
  return fold(text).includes(fold(suggestionLabel(suggestion)));
}

/** Como se guarda. `""` = sin nota. La misma cuenta en el navegador y en el servidor. */
export function cleanSettlementNote(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      const trimmed = line.trimEnd();
      // «Falta un gasto:» sin decir cuál: sin los dos puntos colgando.
      return (SETTLEMENT_NOTE_SUGGESTIONS as readonly string[]).includes(trimmed)
        ? suggestionLabel(trimmed)
        : trimmed;
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** `stop`: dice que no se paga. `todo`: le falta algo. Sólo decide el color. */
export type SettlementNoteTone = "stop" | "todo";

const DONT_PAY =
  /\bno (?:corresponde|(?:hay que )?(?:pagar|abonar|transferir|liquidar)(?:le|les|lo)?|se (?:les? )?(?:paga|abona|transfiere|liquida))\b/;

export function settlementNoteTone(body: string): SettlementNoteTone {
  return DONT_PAY.test(fold(body)) ? "stop" : "todo";
}

/** Para el buscador de la lista: «falta luz» encuentra «Falta un gasto: la luz». */
export function noteMatches(note: SettlementNote | undefined, query: string): boolean {
  if (!note) return false;
  const body = fold(note.body);
  return fold(query).split(" ").every((word) => body.includes(word));
}

const byName = new Intl.Collator("es", { sensitivity: "base", numeric: true });

/**
 * Del mes más nuevo al más viejo y, adentro del mes, por propietario. La base no
 * promete un orden entre filas del mismo mes: salen como quedaron guardadas, y
 * cada edición las mueve de lugar. Para ir anotando fila por fila, la fila se
 * tiene que quedar donde está.
 */
export function sortByMonthAndOwner<
  T extends { period_year: number; period_month: number; owner: { full_name: string } },
>(rows: readonly T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      b.period_year - a.period_year ||
      b.period_month - a.period_month ||
      byName.compare(a.owner.full_name.trim(), b.owner.full_name.trim()),
  );
}
