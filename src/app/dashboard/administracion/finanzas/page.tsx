import { FinanceResultsScreen } from "@/components/admin/screens/finance-results-screen";
import { requireFinancePage } from "@/lib/admin/server/finance";

// Finanzas: sólo las personas con acceso (admin_finance_members, migración 088).
export default async function FinanzasPage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const ctx = await requireFinancePage("view");
  return <FinanceResultsScreen ctx={ctx} sp={await searchParams} />;
}
