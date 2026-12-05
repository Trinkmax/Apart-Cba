"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { getCurrentOrg } from "./org";
import { requireSession } from "./auth";
import {
  SETTLEMENT_NOTE_MAX,
  cleanSettlementNote,
  settlementNotesOn,
  type SettlementNote,
} from "@/lib/settlements/notes";
import {
  SETTLEMENT_NOTE_COLUMNS,
  toSettlementNote,
  type SettlementNoteRow,
} from "@/lib/settlements/notes-server";

const inputSchema = z.object({
  settlementId: z.string().uuid(),
  /** Vacía = borrar la nota. */
  body: z.string().max(SETTLEMENT_NOTE_MAX * 4),
  /** Lo que decía cuando la persona la abrió (`null` = no había nota). */
  seen: z.string().max(SETTLEMENT_NOTE_MAX * 4).nullable(),
});

const RETRY = "No se pudo guardar la nota. Probá de nuevo.";

/**
 * Escribe, cambia o borra la nota de una liquidación. Si mientras la persona
 * escribía alguien la cambió, no la pisa: devuelve `current` para que decida.
 */
export async function saveSettlementNote(
  input: z.input<typeof inputSchema>,
): Promise<{ ok: true } | { ok: false; error: string; current?: SettlementNote | null }> {
  const session = await requireSession();
  const { organization, role } = await getCurrentOrg();
  if (!settlementNotesOn(organization, role)) {
    return { ok: false, error: "No tenés permiso para escribir notas en las liquidaciones." };
  }
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: RETRY };
  const { settlementId, seen } = parsed.data;
  const body = cleanSettlementNote(parsed.data.body);
  if (body.length > SETTLEMENT_NOTE_MAX) {
    return { ok: false, error: `La nota puede tener hasta ${SETTLEMENT_NOTE_MAX} letras.` };
  }

  const admin = createAdminClient();
  const readNote = () =>
    admin
      .from("settlement_notes")
      .select(SETTLEMENT_NOTE_COLUMNS)
      .eq("settlement_id", settlementId)
      .eq("organization_id", organization.id)
      .maybeSingle();

  const [settlementRes, noteRes] = await Promise.all([
    admin
      .from("owner_settlements")
      .select("id, status")
      .eq("id", settlementId)
      .eq("organization_id", organization.id)
      .maybeSingle(),
    readNote(),
  ]);
  const readError = settlementRes.error ?? noteRes.error;
  if (readError) {
    console.error("[settlement-notes/save] leer", readError.message);
    return { ok: false, error: RETRY };
  }
  if (!settlementRes.data) {
    return { ok: false, error: "Esta liquidación ya no existe: la eliminaron mientras la mirabas." };
  }
  if (settlementRes.data.status === "anulada") {
    return { ok: false, error: "La liquidación está anulada: no lleva notas." };
  }

  const previous = noteRes.data as SettlementNoteRow | null;
  const changedByOther = (row: SettlementNoteRow | null) => {
    // Que la lista también muestre lo que escribió la otra persona.
    revalidateNotes(settlementId);
    return {
      ok: false as const,
      error: row
        ? "Otra persona escribió en esta nota mientras tanto."
        : "Otra persona borró esta nota mientras tanto.",
      current: row ? toSettlementNote(row, organization) : null,
    };
  };

  // Ya dice eso (la misma persona guardó dos veces, o dos escribieron lo mismo).
  if ((previous?.body ?? "") === body) {
    revalidateNotes(settlementId);
    return { ok: true };
  }
  if ((previous?.body ?? null) !== seen) return changedByOther(previous);

  const actorName = session.profile.full_name?.trim() || session.email || "Usuario";
  const table = admin.from("settlement_notes");
  // Condicionado a la versión leída: si alguien guardó en el medio, no se pisa.
  const { data: written, error } = previous
    ? await (body
        ? table.update({
            body,
            updated_by: session.userId,
            updated_by_name: actorName,
            updated_at: new Date().toISOString(),
          })
        : table.delete()
      )
        .eq("settlement_id", settlementId)
        .eq("organization_id", organization.id)
        .eq("updated_at", previous.updated_at)
        .select("settlement_id")
    : await table
        .insert({
          settlement_id: settlementId,
          organization_id: organization.id,
          body,
          updated_by: session.userId,
          updated_by_name: actorName,
        })
        .select("settlement_id");

  if (error && error.code !== "23505") {
    console.error("[settlement-notes/save] escribir", error.message);
    return { ok: false, error: RETRY };
  }
  if (error || !written || written.length === 0) {
    const { data: now } = await readNote();
    return changedByOther(now as SettlementNoteRow | null);
  }

  // Sin `snapshot`: la nota no es parte del documento, «Deshacer» no la recorre.
  const { error: auditError } = await admin.from("settlement_audit").insert({
    organization_id: organization.id,
    settlement_id: settlementId,
    action: "note",
    actor_user_id: session.userId,
    actor_name: actorName,
    changes: { nota: { from: previous?.body ?? null, to: body || null } },
    side_effects: [],
  });
  if (auditError) console.error("[settlement-notes/save] historial", auditError.message);

  revalidateNotes(settlementId);
  return { ok: true };
}

/** Dónde se ve la nota. */
function revalidateNotes(settlementId: string) {
  revalidatePath("/dashboard/liquidaciones");
  revalidatePath(`/dashboard/liquidaciones/${settlementId}`);
  revalidatePath("/dashboard/caja/deudas");
}
