import { DocumentsScreen } from "@/components/admin/screens/documents-screen";
import { requireAdminPage } from "@/lib/admin/server/access";

export default async function ComprobantesPage({ searchParams }: { searchParams: Promise<{ vista?: string; q?: string; doc?: string }> }) {
  const ctx = await requireAdminPage("view");
  return <DocumentsScreen ctx={ctx} sp={await searchParams} />;
}
