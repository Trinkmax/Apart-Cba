import type { Metadata } from "next";
import { CaptureClient } from "@/components/admin/documents/capture-client";
import { adminSystemContext } from "@/lib/admin/server/access";
import { verifyCaptureToken } from "@/lib/admin/server/capture";
import { extractionAvailable } from "@/lib/admin/server/extract";

export const metadata: Metadata = {
  title: "Cargar comprobantes",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export const dynamic = "force-dynamic";

/**
 * La página a la que lleva el QR «cargar desde el celular». Sin sesión: lo que
 * autoriza es el token firmado del path (30 minutos, sólo para subir).
 */
export default async function CapturarPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const claims = verifyCaptureToken(token);
  const ctx = claims ? await adminSystemContext(claims.orgId, { userId: claims.userId }) : null;
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col bg-background px-4 pb-8 pt-6 text-foreground">
      {claims && ctx ? (
        <CaptureClient token={token} orgName={ctx.organization.name} expiresAt={new Date(claims.expiresAt).toISOString()} reads={extractionAvailable()} />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
          <p className="text-lg font-semibold">Este código ya venció</p>
          <p className="text-sm leading-relaxed text-muted-foreground">Los códigos duran 30 minutos. Generá uno nuevo desde la compu, en Administración → Comprobantes → «Desde el celular», y escanealo de nuevo.</p>
        </div>
      )}
    </main>
  );
}
