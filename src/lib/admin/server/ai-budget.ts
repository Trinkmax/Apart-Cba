import "server-only";
import { dayRangeInTz } from "@/lib/dates";
import { orgSpendSince } from "@/lib/tex/store";
import { num } from "../types";
import type { AdminCtx } from "./access";

/**
 * Lo que queda del presupuesto mensual de IA de la organización (el de Tex),
 * en US$: el chat, la lectura de comprobantes y el etiquetado (migración 088)
 * salen de la misma bolsa.
 */
export async function aiBudgetLeft(ctx: AdminCtx): Promise<number> {
  const monthStart = dayRangeInTz(`${ctx.today.slice(0, 7)}-01`, ctx.tz).startIso;
  const budget = Number(ctx.organization.tex_monthly_budget_usd ?? 25);
  const [chat, docs, labels] = await Promise.all([
    orgSpendSince(ctx.admin, ctx.orgId, monthStart),
    ctx.admin.from("admin_documents").select("ai_cost_usd").eq("organization_id", ctx.orgId).gte("created_at", monthStart).gt("ai_cost_usd", 0).limit(1000),
    ctx.admin.from("admin_movement_labels").select("cost_usd").eq("organization_id", ctx.orgId).gte("updated_at", monthStart).gt("cost_usd", 0).limit(5000),
  ]);
  const docsSpend = ((docs.data ?? []) as Array<{ ai_cost_usd: number | string }>).reduce((s, r) => s + num(r.ai_cost_usd), 0);
  const labelSpend = ((labels.data ?? []) as Array<{ cost_usd: number | string }>).reduce((s, r) => s + num(r.cost_usd), 0);
  return budget - chat - docsSpend - labelSpend;
}
