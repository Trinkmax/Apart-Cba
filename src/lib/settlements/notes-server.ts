import "server-only";

/**
 * Lectura de las notas de Liquidaciones (reglas en `notes.ts`). Módulo sólo de
 * servidor: la tabla está cerrada para el navegador. Quien llama ya comprobó
 * `settlementNotesOn` — acá no se vuelve a mirar el rol.
 */
import { createAdminClient } from "@/lib/supabase/server";
import { formatStampInTz } from "@/lib/channels/publication-copy";
import { DEFAULT_ORG_TIMEZONE } from "@/lib/dates";
import { firstNameOf } from "@/lib/tex/names";
import type { Organization } from "@/lib/types/database";
import type { SettlementNote, SettlementNotes } from "./notes";

export interface SettlementNoteRow {
  settlement_id: string;
  body: string;
  updated_by_name: string | null;
  updated_at: string;
}

export const SETTLEMENT_NOTE_COLUMNS = "settlement_id, body, updated_by_name, updated_at";

export function toSettlementNote(
  row: SettlementNoteRow,
  organization: Pick<Organization, "timezone">,
): SettlementNote {
  return {
    body: row.body,
    by: row.updated_by_name ? firstNameOf(row.updated_by_name) : null,
    at: formatStampInTz(row.updated_at, organization.timezone || DEFAULT_ORG_TIMEZONE),
  };
}

/**
 * Las notas de la organización (o de las liquidaciones pedidas). Nunca lanza:
 * las liquidaciones no pueden dejar de abrir porque no se leyó una nota. Si
 * falla, guardar sigue siendo seguro: compara contra lo que hay en la base.
 */
export async function loadSettlementNotes(
  organization: Pick<Organization, "id" | "timezone">,
  settlementId?: string,
): Promise<SettlementNotes> {
  let q = createAdminClient()
    .from("settlement_notes")
    .select(SETTLEMENT_NOTE_COLUMNS)
    .eq("organization_id", organization.id)
    // PostgREST corta en 1000: que entren las más nuevas.
    .order("updated_at", { ascending: false });
  if (settlementId) q = q.eq("settlement_id", settlementId);
  const { data, error } = await q;
  if (error) {
    console.error("[settlements/loadSettlementNotes]", error.message);
    return {};
  }
  return Object.fromEntries(
    ((data ?? []) as SettlementNoteRow[]).map((row) => [
      row.settlement_id,
      toSettlementNote(row, organization),
    ]),
  );
}
