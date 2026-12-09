// Gastos → Etiquetas (migración 088). Recibe el contexto ya autorizado: el control de acceso vive en la página.
import { Tags } from "lucide-react";
import { AskTex } from "@/components/admin/ask-tex";
import { AdminHeader } from "@/components/admin/ui";
import { LabelsManager, type LabelStat } from "@/components/admin/labels/labels-manager";
import { LiveRefresh } from "@/components/realtime/live-refresh";
import { can } from "@/lib/permissions";
import { EXPENSE_CASH_CATEGORIES, INCOME_CASH_CATEGORIES, kindOf, natureOf } from "@/lib/admin/categories";
import { monthName, monthRangeIso } from "@/lib/admin/periods";
import { num } from "@/lib/admin/types";
import type { AdminCtx } from "@/lib/admin/server/access";
import { loadLabels, toPicker } from "@/lib/admin/server/labels";
import { loadDoubts } from "@/lib/admin/server/pnl-loader";
import { hasFinanceAccess } from "@/lib/admin/server/finance";

async function loadStats(ctx: AdminCtx) {
  const month = ctx.today.slice(0, 7);
  const { fromIso, toIso } = monthRangeIso(month, ctx.tz);
  const usage = new Map<string, { count: number; total: number }>();
  for (let from = 0; from < 10_000; from += 1000) {
    const { data } = await ctx.admin
      .from("cash_movements")
      .select("admin_category_id, amount")
      .eq("organization_id", ctx.orgId)
      .not("admin_category_id", "is", null)
      .gte("occurred_at", fromIso)
      .lt("occurred_at", toIso)
      .range(from, from + 999);
    const rows = (data ?? []) as Array<{ admin_category_id: string; amount: number | string }>;
    for (const r of rows) {
      const u = usage.get(r.admin_category_id) ?? { count: 0, total: 0 };
      u.count++;
      u.total += num(r.amount);
      usage.set(r.admin_category_id, u);
    }
    if (rows.length < 1000) break;
  }
  const [bySource, unlabeledOut, unlabeledIn] = await Promise.all([
    ctx.admin.from("admin_movement_labels").select("status, source").eq("organization_id", ctx.orgId).limit(20_000),
    ctx.admin.from("cash_movements").select("id", { count: "exact", head: true }).eq("organization_id", ctx.orgId).eq("direction", "out").is("admin_category_id", null).in("category", [...EXPENSE_CASH_CATEGORIES]),
    ctx.admin.from("cash_movements").select("id", { count: "exact", head: true }).eq("organization_id", ctx.orgId).eq("direction", "in").eq("billable_to", "apartcba").is("admin_category_id", null).in("category", INCOME_CASH_CATEGORIES as string[]),
  ]);
  let auto = 0;
  let person = 0;
  let doubts = 0;
  for (const r of (bySource.data ?? []) as Array<{ status: string; source: string | null }>) {
    if (r.status === "duda") doubts++;
    else if (r.status === "etiquetado") {
      if (r.source === "persona") person++;
      else auto++;
    }
  }
  const unlabeled = (unlabeledOut.count ?? 0) + (unlabeledIn.count ?? 0);
  return { usage, auto, person, doubts, pending: Math.max(0, unlabeled - doubts) };
}

export async function LabelsScreen({ ctx }: { ctx: AdminCtx; sp: { mes?: string } }) {
  const [labels, stats, doubts, finance] = await Promise.all([loadLabels(ctx), loadStats(ctx), loadDoubts(ctx, 30), hasFinanceAccess(ctx)]);
  const rows: LabelStat[] = labels.map((l) => ({
    id: l.id,
    name: l.name,
    kind: kindOf(l),
    nature: natureOf(l),
    group: l.group_key,
    hint: l.hint ?? null,
    keywords: l.keywords,
    cash_category: l.cash_category,
    active: l.active,
    count: stats.usage.get(l.id)?.count ?? 0,
    total: stats.usage.get(l.id)?.total ?? 0,
  }));
  const done = stats.auto + stats.person;
  const share = done + stats.pending + stats.doubts > 0 ? Math.round((stats.auto / (done + stats.pending + stats.doubts)) * 100) : null;
  return (
    <div className="page-x page-y mx-auto max-w-[1400px] space-y-4 sm:space-y-5">
      <LiveRefresh tables={["cash_movements"]} label="movimiento" labelPlural="movimientos" throttleMs={8_000} />
      <AdminHeader
        icon={Tags}
        title="Etiquetas"
        subtitle="Cada gasto y cada ingreso lleva una. Las pone Tex solo cuando se cargan, en Caja o donde sea; si duda, pregunta."
        actions={ctx.organization.tex_enabled ? <AskTex prompt="¿Qué gastos no supiste etiquetar? Preguntame de a uno.">Que Tex me pregunte</AskTex> : null}
      />
      <LabelsManager
        labels={rows}
        stats={{ auto: stats.auto, person: stats.person, doubts: stats.doubts, pending: stats.pending, autoShare: share }}
        monthName={monthName(ctx.today.slice(0, 7))}
        currency={ctx.currency}
        canEdit={can(ctx.role, "administracion", "update")}
        canEditNature={finance}
        doubts={doubts.items.length ? { items: doubts.items, total: doubts.total, labels: toPicker(labels), today: ctx.today } : null}
      />
    </div>
  );
}
