import { ExpensesScreen } from "@/components/admin/screens/expenses-screen";
import { requireAdminPage } from "@/lib/admin/server/access";

export default async function GastosPage({ searchParams }: { searchParams: Promise<{ mes?: string; ver?: string; grupo?: string }> }) {
  const ctx = await requireAdminPage("view");
  return <ExpensesScreen ctx={ctx} sp={await searchParams} />;
}
