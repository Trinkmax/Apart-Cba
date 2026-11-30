import { ReconcileAccountScreen } from "@/components/admin/screens/reconcile-account-screen";
import { requireAdminPage } from "@/lib/admin/server/access";

export default async function ConciliarCuentaPage({ params, searchParams }: { params: Promise<{ accountId: string }>; searchParams: Promise<{ mes?: string }> }) {
  const ctx = await requireAdminPage("view");
  const [{ accountId }, sp] = await Promise.all([params, searchParams]);
  return <ReconcileAccountScreen ctx={ctx} accountId={accountId} sp={sp} />;
}
