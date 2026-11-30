import { FileStack } from "lucide-react";
import { AskTex } from "@/components/admin/ask-tex";
import { DocumentsInbox } from "@/components/admin/documents/documents-inbox";
import { AdminHeader } from "@/components/admin/ui";
import { listUnitRefs } from "@/lib/actions/units";
import { can } from "@/lib/permissions";
import { requireAdminPage, isUuid } from "@/lib/admin/server/access";
import { releaseStuckDocuments } from "@/lib/admin/server/documents";
import { extractionAvailable } from "@/lib/admin/server/extract";
import { loadAccounts, loadCategories, loadEntities } from "@/lib/admin/server/ledger";
import { documentCounts, listDocuments, type DocFilter } from "@/lib/admin/server/queries";

const VIEWS: ReadonlyArray<DocFilter["view"]> = ["bandeja", "por_pagar", "confirmados", "arca", "descartados"];

export default async function ComprobantesPage({ searchParams }: { searchParams: Promise<{ vista?: string; q?: string; doc?: string }> }) {
  const ctx = await requireAdminPage("view");
  const sp = await searchParams;
  const view = VIEWS.includes(sp.vista as DocFilter["view"]) ? (sp.vista as DocFilter["view"]) : "bandeja";
  const query = typeof sp.q === "string" ? sp.q.slice(0, 80) : "";
  await releaseStuckDocuments(ctx);
  const [{ rows }, counts, categories, entities, accounts, units, arca] = await Promise.all([
    listDocuments(ctx, { view, q: query }),
    documentCounts(ctx),
    loadCategories(ctx),
    loadEntities(ctx),
    loadAccounts(ctx),
    listUnitRefs(),
    ctx.admin.from("admin_arca_credentials").select("id", { count: "exact", head: true }).eq("organization_id", ctx.orgId).eq("status", "lista").eq("environment", "produccion"),
  ]);

  return (
    <div className="page-x page-y mx-auto max-w-[1600px] space-y-4 sm:space-y-5">
      <AdminHeader
        icon={FileStack}
        title="Comprobantes"
        subtitle="Facturas, tickets y boletas. Subilos como salgan; lo demás lo ordena Tex y vos confirmás."
        actions={ctx.organization.tex_enabled ? <AskTex prompt="¿Qué comprobantes tengo para revisar y cuáles están por vencer?">Preguntale a Tex</AskTex> : null}
      />
      <DocumentsInbox
        view={view}
        rows={rows}
        counts={counts}
        query={query}
        openDocId={isUuid(sp.doc) ? sp.doc : null}
        canWrite={can(ctx.role, "administracion", "create")}
        extraction={extractionAvailable()}
        lists={{
          categories: categories.map((c) => ({ id: c.id, name: c.name, group_key: c.group_key, active: c.active })),
          entities: entities.filter((e) => e.active).map((e) => ({ id: e.id, name: e.name })),
          accounts: accounts.map((a) => ({ id: a.id, name: a.name, currency: a.currency, is_expense_default: a.is_expense_default })),
          units: units.map((u) => ({ id: u.id, code: u.code, name: u.name })),
          today: ctx.today,
          arcaReady: (arca.count ?? 0) > 0,
        }}
      />
    </div>
  );
}
