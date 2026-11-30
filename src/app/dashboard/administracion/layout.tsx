import { StaffOnly } from "@/components/auth/staff-only";
import { AdminNav } from "@/components/admin/admin-nav";
import { requireAdminPage } from "@/lib/admin/server/access";
import { loadNavCounts } from "@/lib/admin/server/queries";

// Administración (gastos, comprobantes, ARCA, Mercado Pago, conciliación): sólo
// quien administra, y sólo si la organización tiene el módulo encendido
// (organizations.admin_enabled, migración 084).
export default async function Layout({ children }: { children: React.ReactNode }) {
  const ctx = await requireAdminPage("view");
  // Sin await: la barra se pinta ya y los contadores llegan por streaming.
  const counts = loadNavCounts(ctx).catch(() => ({ comprobantes: 0, conciliacion: 0, gastos: 0 }));
  return (
    <StaffOnly>
      <div style={{ "--live-pill-top": "7.75rem" } as React.CSSProperties}>
        <AdminNav counts={counts} />
        {children}
      </div>
    </StaffOnly>
  );
}
