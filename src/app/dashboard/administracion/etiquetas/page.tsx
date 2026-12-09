import { LabelsScreen } from "@/components/admin/screens/labels-screen";
import { requireAdminPage } from "@/lib/admin/server/access";

export default async function EtiquetasPage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const ctx = await requireAdminPage("view");
  return <LabelsScreen ctx={ctx} sp={await searchParams} />;
}
