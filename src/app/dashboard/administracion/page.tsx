import { OverviewScreen } from "@/components/admin/screens/overview-screen";
import { requireAdminPage } from "@/lib/admin/server/access";

export default async function AdministracionPage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const ctx = await requireAdminPage("view");
  return <OverviewScreen ctx={ctx} sp={await searchParams} />;
}
