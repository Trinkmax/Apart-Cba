import { StaffOnly } from "@/components/auth/staff-only";
import { AdminNav } from "@/components/admin/admin-nav";
import { requireAdminPage } from "@/lib/admin/server/access";
import { hasFinanceAccess } from "@/lib/admin/server/finance";
import { loadNavCounts } from "@/lib/admin/server/queries";

// Administración (gastos, comprobantes, ARCA, Mercado Pago, conciliación y,
// desde la 088, Finanzas): sólo quien administra, y sólo si la organización
// tiene el módulo encendido (organizations.admin_enabled, migración 084).
// Finanzas además pide estar anotado (admin_finance_members): por persona.
export default async function Layout({ children }: { children: React.ReactNode }) {
  const ctx = await requireAdminPage("view");
  const finance = await hasFinanceAccess(ctx);
  // Sin await: la barra se pinta ya y los contadores llegan por streaming.
  const counts = loadNavCounts(ctx, { finance }).catch(() => ({ comprobantes: 0, conciliacion: 0, gastos: 0 }));
  return (
    <StaffOnly>
      <div style={{ "--live-pill-top": "10.5rem" } as React.CSSProperties}>
        <AdminNav counts={counts} finance={finance} />
        {children}
      </div>
    </StaffOnly>
  );
}
