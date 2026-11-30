import { InvoicingScreen } from "@/components/admin/screens/invoicing-screen";
import { requireAdminPage } from "@/lib/admin/server/access";

export default async function FacturacionPage({ searchParams }: { searchParams: Promise<{ mes?: string; titular?: string }> }) {
  const ctx = await requireAdminPage("view");
  return <InvoicingScreen ctx={ctx} sp={await searchParams} />;
}
