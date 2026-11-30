import { ReconcileIndexScreen } from "@/components/admin/screens/reconcile-index-screen";
import { requireAdminPage } from "@/lib/admin/server/access";

export default async function ConciliacionPage() {
  const ctx = await requireAdminPage("view");
  return <ReconcileIndexScreen ctx={ctx} />;
}
