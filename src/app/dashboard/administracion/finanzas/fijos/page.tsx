import { RecurringScreen } from "@/components/admin/screens/recurring-screen";
import { requireFinancePage } from "@/lib/admin/server/finance";

export default async function GastosFijosPage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const ctx = await requireFinancePage("view");
  return <RecurringScreen ctx={ctx} kind="fijo" sp={await searchParams} />;
}
