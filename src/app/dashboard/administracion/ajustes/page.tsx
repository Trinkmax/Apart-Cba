import { SettingsScreen } from "@/components/admin/screens/settings-screen";
import { requireAdminPage } from "@/lib/admin/server/access";

export default async function AjustesPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const ctx = await requireAdminPage("view");
  return <SettingsScreen ctx={ctx} sp={await searchParams} />;
}
