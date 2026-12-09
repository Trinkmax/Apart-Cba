// Pantalla de Administración. Recibe el contexto ya autorizado: el control de acceso vive en la página que la usa.
import Link from "next/link";
import { redirect } from "next/navigation";
import { Settings2 } from "lucide-react";
import { ArcaPanel, MercadoPagoPanel, type MpConnectionView } from "@/components/admin/settings/integrations";
import { CategoriesPanel, EntitiesPanel, SuppliersPanel } from "@/components/admin/settings/master-data";
import { AdminHeader } from "@/components/admin/ui";
import { can } from "@/lib/permissions";
import { adminHref } from "@/lib/admin/nav";
import type { AdminMpConnection } from "@/lib/admin/types";
import type { AdminCtx } from "@/lib/admin/server/access";
import { loadArca } from "@/lib/admin/server/arca";
import { loadAccounts, loadCategories, loadEntities, loadSuppliers } from "@/lib/admin/server/ledger";
import { mpConfigured, mpRedirectUri } from "@/lib/admin/server/mp";
import { cn } from "@/lib/utils";

const TABS = [
  { key: "titulares", label: "Titulares" },
  // Las etiquetas (antes «rubros») tienen su pantalla en Gastos → Etiquetas (088).
  { key: "rubros", label: "Etiquetas" },
  { key: "proveedores", label: "Proveedores" },
  { key: "arca", label: "ARCA" },
  { key: "mercadopago", label: "Mercado Pago" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

export async function SettingsScreen({ ctx, sp }: { ctx: AdminCtx; sp: { tab?: string } }) {
  if (sp.tab === "rubros") redirect(adminHref.labels());
  const tab: TabKey = TABS.some((t) => t.key === sp.tab) ? (sp.tab as TabKey) : "titulares";
  const canEdit = can(ctx.role, "administracion", "update");
  const [entities, accounts] = await Promise.all([loadEntities(ctx), loadAccounts(ctx)]);

  let body: React.ReactNode = null;
  if (tab === "titulares") {
    const byEntity: Record<string, number> = {};
    for (const a of accounts) if (a.entity_id) byEntity[a.entity_id] = (byEntity[a.entity_id] ?? 0) + 1;
    body = <EntitiesPanel entities={entities} accountsByEntity={byEntity} canEdit={ctx.isOwner} />;
  } else if (tab === "rubros") {
    body = <CategoriesPanel categories={await loadCategories(ctx)} canEdit={canEdit} />;
  } else if (tab === "proveedores") {
    const [suppliers, categories] = await Promise.all([loadSuppliers(ctx), loadCategories(ctx)]);
    body = <SuppliersPanel suppliers={suppliers} categories={categories} canEdit={canEdit} />;
  } else if (tab === "arca") {
    const arca = await loadArca(ctx);
    body = (
      <ArcaPanel
        entities={entities.filter((e) => e.active).map((e) => ({ id: e.id, name: e.name, cuit: e.cuit }))}
        credentials={arca.credentials}
        pointsOfSale={arca.pointsOfSale}
        slug={ctx.organization.slug ?? "org"}
        isOwner={ctx.isOwner}
      />
    );
  } else {
    const { data } = await ctx.admin
      .from("admin_mp_connections")
      .select("id, account_id, nickname, email, status, last_sync_at, last_sync_error, sync_from, token_expires_at")
      .eq("organization_id", ctx.orgId)
      .order("created_at");
    const accountName = new Map(accounts.map((a) => [a.id, a.name.trim()]));
    const connections: MpConnectionView[] = ((data ?? []) as Array<Pick<AdminMpConnection, "id" | "account_id" | "nickname" | "email" | "status" | "last_sync_at" | "last_sync_error" | "sync_from" | "token_expires_at">>).map((c) => ({
      id: c.id,
      nickname: c.nickname,
      email: c.email,
      status: c.status,
      account_name: c.account_id ? (accountName.get(c.account_id) ?? null) : null,
      last_sync_at: c.last_sync_at,
      last_sync_error: c.last_sync_error,
      sync_from: c.sync_from,
      token_expires_at: c.token_expires_at,
    }));
    body = <MercadoPagoPanel configured={mpConfigured()} redirectUri={mpRedirectUri()} connections={connections} isOwner={ctx.isOwner} platformAdmin={Boolean(ctx.session?.profile?.is_superadmin)} today={ctx.today} />;
  }

  return (
    <div className="page-x page-y mx-auto max-w-[1400px] space-y-4 sm:space-y-5">
      <AdminHeader icon={Settings2} title="Ajustes" subtitle="Quiénes manejan la plata, cómo se ordenan los gastos y las conexiones con ARCA y Mercado Pago." />
      <div className="flex gap-1 overflow-x-auto rounded-full border bg-card p-1 [scrollbar-width:none] sm:w-fit [&::-webkit-scrollbar]:hidden" role="tablist" aria-label="Secciones de ajustes">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={t.key === "titulares" ? adminHref.settings() : t.key === "rubros" ? adminHref.labels() : adminHref.settings(t.key)}
            role="tab"
            aria-selected={tab === t.key}
            scroll={false}
            className={cn("shrink-0 rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors", tab === t.key ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}
          >
            {t.label}
          </Link>
        ))}
      </div>
      {body}
    </div>
  );
}
