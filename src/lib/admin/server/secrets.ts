import "server-only";
import { randomUUID } from "node:crypto";
import type { AdminClient } from "./access";

/**
 * Secretos del módulo (clave privada de ARCA, tokens de Mercado Pago, tickets
 * del WSAA) en Supabase Vault, con las mismas funciones `SECURITY DEFINER` que
 * usa el CRM (sólo service_role). En nuestras tablas vive el id, nunca el valor.
 */

/** Crea el secreto o, si ya hay uno, lo pisa. Devuelve el id. */
export async function putSecret(admin: AdminClient, label: string, value: string, existingId?: string | null): Promise<string> {
  if (existingId) {
    const { error } = await admin.rpc("crm_vault_update_secret", { p_secret_id: existingId, p_value: value });
    if (!error) return existingId;
    // El secreto pudo haberse borrado a mano: se crea uno nuevo.
  }
  // El nombre es único en Vault: lleva un sufijo al azar.
  const { data, error } = await admin.rpc("crm_vault_create_secret", { p_name: `admin_${label}_${randomUUID()}`, p_value: value });
  if (error || !data) throw new Error(`No se pudo guardar el secreto (${label}): ${error?.message ?? "sin id"}`);
  return data as string;
}

export async function readSecret(admin: AdminClient, secretId: string | null | undefined): Promise<string | null> {
  if (!secretId) return null;
  const { data, error } = await admin.rpc("crm_get_secret", { p_secret_id: secretId });
  if (error) throw new Error(`No se pudo leer el secreto: ${error.message}`);
  const value = (data as string | null) ?? null;
  return value && value !== REVOKED ? value : null;
}

const REVOKED = "revocado";

/** Vault no expone un borrado: se pisa el valor para que el token viejo no quede guardado. */
export async function wipeSecret(admin: AdminClient, secretId: string | null | undefined): Promise<void> {
  if (!secretId) return;
  await admin.rpc("crm_vault_update_secret", { p_secret_id: secretId, p_value: REVOKED });
}
