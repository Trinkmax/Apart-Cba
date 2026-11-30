"use server";

/**
 * Conciliación: importar el extracto de una cuenta, cruzarlo con Caja y
 * resolver lo que no coincide. Errores DEVUELTOS, nunca lanzados.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { CashAccount } from "@/lib/types/database";
import { ADMIN_BASE } from "@/lib/admin/nav";
import { parseStatementRows } from "@/lib/admin/statements";
import type { MatchCandidate } from "@/lib/admin/matching";
import { adminContext, dbFailure, isUuid, type ActionResult } from "@/lib/admin/server/access";
import { readRowsFromFile } from "@/lib/admin/server/files";
import { expensePaths } from "@/lib/admin/server/ledger";
import {
  autoMatchAccount,
  createFromLine,
  matchLine,
  registerLineFees,
  searchMovementsForLine,
  setLineIgnored,
  unmatchLine,
  upsertLines,
  type CreateFromLine,
  type MovementLite,
} from "@/lib/admin/server/reconcile";

const revalidateModule = () => revalidatePath(ADMIN_BASE, "layout");

function revalidateCash(accountId: string, other?: string) {
  for (const path of expensePaths(accountId)) revalidatePath(path);
  if (other) revalidatePath(`/dashboard/caja/${other}`);
  revalidateModule();
}

export type StatementImportResult = ActionResult<{
  format: "mercadopago" | "generico";
  total: number;
  inserted: number;
  updated: number;
  skipped: number;
  matched: number;
  from: string | null;
  to: string | null;
  closingBalance: number | null;
}>;

/**
 * Importa el extracto de una cuenta (CSV o Excel del banco o la billetera, o
 * el reporte de Mercado Pago bajado a mano) y concilia solo lo que coincide.
 * Subir dos veces el mismo archivo no duplica nada.
 */
export async function importStatement(formData: FormData): Promise<StatementImportResult> {
  const r = await adminContext("create");
  if (!r.ok) return r;
  const { ctx } = r;
  if (!(formData instanceof FormData)) return { ok: false, error: "No llegó el archivo." };
  const accountId = String(formData.get("account_id") ?? "");
  if (!isUuid(accountId)) return { ok: false, error: "Elegí la cuenta." };
  const { data: acc } = await ctx.admin.from("cash_accounts").select("*").eq("id", accountId).eq("organization_id", ctx.orgId).maybeSingle();
  const account = acc as CashAccount | null;
  if (!account) return { ok: false, error: "No encontramos esa cuenta." };
  const file = formData.get("file");
  if (!file || typeof file === "string") return { ok: false, error: "Elegí el archivo del extracto.", field: "file" };

  const read = await readRowsFromFile(file as File);
  if (!read.ok) return { ok: false, error: read.error, field: "file" };
  const parsed = parseStatementRows(read.rows);
  if (!parsed.ok) return { ok: false, error: parsed.error, field: "file" };

  const up = await upsertLines(ctx, account, parsed.lines);
  const matched = await autoMatchAccount(ctx, account.id);
  await ctx.admin.from("admin_imports").insert({
    organization_id: ctx.orgId,
    kind: parsed.format === "mercadopago" ? "mp_liberaciones" : "extracto",
    entity_id: null,
    account_id: account.id,
    file_name: read.name.slice(0, 200),
    period_from: parsed.from,
    period_to: parsed.to,
    rows_total: up.total,
    rows_new: up.inserted,
    rows_existing: up.total - up.inserted - up.skipped,
    rows_skipped: up.skipped + parsed.skipped,
    summary: { format: parsed.format, columns: parsed.columns, closing_balance: parsed.closingBalance, matched },
    created_by: ctx.userId,
  });
  revalidateModule();
  return {
    ok: true,
    format: parsed.format,
    total: up.total,
    inserted: up.inserted,
    updated: up.updated,
    skipped: up.skipped + parsed.skipped,
    matched,
    from: parsed.from,
    to: parsed.to,
    closingBalance: parsed.closingBalance,
  };
}

/** Vuelve a intentar el cruce automático de una cuenta (después de cargar gastos o cobros). */
export async function runAutoMatch(accountId: string): Promise<ActionResult<{ matched: number }>> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  if (!isUuid(accountId)) return { ok: false, error: "Cuenta inválida." };
  const { data } = await r.ctx.admin.from("cash_accounts").select("id").eq("id", accountId).eq("organization_id", r.ctx.orgId).maybeSingle();
  if (!data) return { ok: false, error: "No encontramos esa cuenta." };
  const matched = await autoMatchAccount(r.ctx, accountId);
  revalidateModule();
  return { ok: true, matched };
}

export async function matchStatementLine(lineId: string, movementId: string): Promise<ActionResult> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  const result = await matchLine(r.ctx, lineId, movementId);
  if (!result.ok) return result;
  revalidateModule();
  return { ok: true };
}

export async function unmatchStatementLine(lineId: string): Promise<ActionResult<{ keptMovement: boolean }>> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  const result = await unmatchLine(r.ctx, lineId);
  if (!result.ok) return result;
  revalidateModule();
  return { ok: true, keptMovement: result.keptMovement };
}

export async function ignoreStatementLine(lineId: string, ignored: boolean, note?: string | null): Promise<ActionResult> {
  const r = await adminContext("update");
  if (!r.ok) return r;
  const result = await setLineIgnored(r.ctx, lineId, ignored, note);
  if (!result.ok) return result;
  revalidateModule();
  return { ok: true };
}

const createSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("gasto"),
    category_id: z.string().uuid().nullable(),
    supplier_name: z.string().trim().max(160).nullish(),
    description: z.string().trim().max(300).nullish(),
    unit_id: z.string().uuid().nullish(),
    billable_to: z.enum(["apartcba", "owner"]).default("apartcba"),
  }),
  z.object({ kind: z.literal("ingreso"), description: z.string().trim().max(300).nullish() }),
  z.object({ kind: z.literal("transferencia"), other_account_id: z.string().uuid("Elegí la otra cuenta."), description: z.string().trim().max(300).nullish() }),
]);

export type CreateFromLineInput = z.input<typeof createSchema>;

/** «Falta en el sistema»: crea en Caja el movimiento que explica el renglón y lo deja conciliado. */
export async function createMovementFromLine(lineId: string, input: CreateFromLineInput): Promise<ActionResult<{ movementId: string }>> {
  const r = await adminContext("create");
  if (!r.ok) return r;
  const p = createSchema.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Revisá los datos.", field: String(p.error.issues[0]?.path[0] ?? "") };
  const result = await createFromLine(r.ctx, lineId, p.data as CreateFromLine);
  if (!result.ok) return result;
  revalidateCash(result.accountId, result.otherAccountId);
  return { ok: true, movementId: result.movementId };
}

/** Carga como gasto la comisión de los cobros que se conciliaron por lo que pagó el huésped. */
export async function registerFees(accountId: string, lineIds: string[]): Promise<ActionResult<{ created: number; total: number }>> {
  const r = await adminContext("create");
  if (!r.ok) return r;
  const result = await registerLineFees(r.ctx, accountId, Array.isArray(lineIds) ? lineIds : []);
  if (!result.ok) return result;
  revalidateCash(accountId);
  return result;
}

export type LineSearchResult = ActionResult<{ candidates: Array<MatchCandidate & { movement: MovementLite }>; others: MovementLite[] }>;

/** Movimientos de Caja con los que se podría cruzar un renglón (para elegir a mano). */
export async function searchLineMovements(lineId: string, text: string): Promise<LineSearchResult> {
  const r = await adminContext("view");
  if (!r.ok) return r;
  return searchMovementsForLine(r.ctx, lineId, String(text ?? "").slice(0, 80));
}

/** Borra los renglones SIN conciliar de un archivo mal importado (lo conciliado no se toca). */
export async function clearPendingLines(accountId: string): Promise<ActionResult<{ deleted: number }>> {
  const r = await adminContext("delete", { owner: true });
  if (!r.ok) return r;
  const { ctx } = r;
  if (!isUuid(accountId)) return { ok: false, error: "Cuenta inválida." };
  const { data, error } = await ctx.admin
    .from("admin_statement_lines")
    .delete()
    .eq("organization_id", ctx.orgId)
    .eq("account_id", accountId)
    .eq("source", "archivo")
    .eq("match_status", "pendiente")
    .select("id");
  if (error) return dbFailure("clearPendingLines", error, "No se pudieron borrar.");
  revalidateModule();
  return { ok: true, deleted: (data ?? []).length };
}
