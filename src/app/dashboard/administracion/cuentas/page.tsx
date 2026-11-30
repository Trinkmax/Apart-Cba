import { AccountsScreen } from "@/components/admin/screens/accounts-screen";
import { requireAdminPage } from "@/lib/admin/server/access";

export default async function CuentasPage({ searchParams }: { searchParams: Promise<{ mp?: string; mp_error?: string; nueva?: string }> }) {
  const ctx = await requireAdminPage("view");
  return <AccountsScreen ctx={ctx} sp={await searchParams} />;
}
