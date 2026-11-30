"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { FileUp, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toastActionFailure } from "@/lib/action-failure";
import { importMisComprobantes, syncArca } from "@/lib/actions/admin-integrations";
import { plural } from "@/lib/admin/labels";

type Entity = { id: string; name: string; hasCuit: boolean };

/** Traer de ARCA lo facturado (por web service) o importar «Mis Comprobantes». */
export function InvoicingActions({ entities, credentialId, defaultEntityId }: { entities: Entity[]; credentialId: string | null; defaultEntityId: string | null }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [entityId, setEntityId] = React.useState(defaultEntityId ?? entities.find((e) => e.hasCuit)?.id ?? "");
  const [file, setFile] = React.useState<File | null>(null);
  const [busy, setBusy] = React.useState<null | "sync" | "import">(null);

  const sync = async () => {
    if (!credentialId) return;
    setBusy("sync");
    try {
      const r = await syncArca(credentialId);
      if (!r.ok) return void toast.error(r.error);
      const s = r.summary;
      if (s.pointsOfSale === 0) {
        toast.message("ARCA no tiene puntos de venta de web services para este CUIT.", { description: "Lo que se factura con «Comprobantes en línea» o el Facturador no se puede leer por acá: importá «Mis Comprobantes»." });
      } else {
        toast.success(s.inserted ? `${plural(s.inserted, "comprobante nuevo", "comprobantes nuevos")} de ARCA.` : "ARCA no tiene comprobantes nuevos.", {
          description: s.errors[0] ?? (s.pending ? "Quedan más para atrás: tocá de nuevo para seguir, o se completa solo a la noche." : undefined),
        });
      }
      router.refresh();
    } catch (e) {
      toastActionFailure(e, "No se pudo consultar ARCA");
    } finally {
      setBusy(null);
    }
  };

  const importFile = async () => {
    if (!file) return void toast.error("Elegí el archivo que bajaste de ARCA.");
    if (!entityId) return void toast.error("Elegí de qué titular son.");
    setBusy("import");
    try {
      const fd = new FormData();
      fd.set("entity_id", entityId);
      fd.set("file", file);
      const r = await importMisComprobantes(fd);
      if (!r.ok) return void toast.error(r.error);
      const s = r.summary;
      toast.success(`${plural(s.inserted, "comprobante", "comprobantes")} ${s.direction === "emitido" ? "emitidos" : "recibidos"} ${s.inserted === 1 ? "cargado" : "cargados"}.`, {
        description: [s.existing ? `${s.existing} ya estaban` : null, s.skipped ? `${s.skipped} no se pudieron leer` : null, s.direction === "recibido" && s.inserted ? "Los recibidos quedaron en Comprobantes → De ARCA para decidir cuáles son gastos." : null].filter(Boolean).join(" · ") || undefined,
      });
      setOpen(false);
      setFile(null);
      router.refresh();
    } catch (e) {
      toastActionFailure(e, "No se pudo importar");
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {credentialId ? (
        <Button type="button" variant="outline" className="gap-1.5" onClick={sync} disabled={busy !== null}>
          {busy === "sync" ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />} Traer de ARCA
        </Button>
      ) : null}
      <Button type="button" className="gap-1.5 bg-indigo-600 text-white hover:bg-indigo-700" onClick={() => setOpen(true)}>
        <FileUp size={15} /> Importar «Mis Comprobantes»
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>Importar «Mis Comprobantes» de ARCA</DialogTitle>
            <DialogDescription>Es la única forma de traer todo lo que se emitió o recibió, sin importar con qué se facturó. Subirlo dos veces no duplica nada.</DialogDescription>
          </DialogHeader>
          <ol className="list-decimal space-y-1.5 pl-5 text-[13px] leading-relaxed text-muted-foreground">
            <li>
              Entrá a ARCA con clave fiscal → <strong className="text-foreground">Mis Comprobantes</strong>.
            </li>
            <li>
              Elegí <strong className="text-foreground">Emitidos</strong> (tu facturación) o <strong className="text-foreground">Recibidos</strong> (tus compras), poné el período y tocá <strong className="text-foreground">Buscar</strong>.
            </li>
            <li>
              Tocá el botón <strong className="text-foreground">CSV</strong> (baja un .zip) o <strong className="text-foreground">Excel</strong>, y subilo acá tal cual: no hace falta descomprimirlo.
            </li>
          </ol>
          <div className="grid gap-3">
            <div className="space-y-1.5">
              <Label>¿De qué titular son?</Label>
              <Select value={entityId} onValueChange={setEntityId}>
                <SelectTrigger>
                  <SelectValue placeholder="Elegí el titular" />
                </SelectTrigger>
                <SelectContent>
                  {entities.map((e) => (
                    <SelectItem key={e.id} value={e.id} disabled={!e.hasCuit}>
                      {e.name}
                      {e.hasCuit ? "" : " (falta el CUIT)"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="arca-file">Archivo</Label>
              <input
                id="arca-file"
                type="file"
                accept=".zip,.csv,.xlsx,.txt"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="block w-full cursor-pointer rounded-lg border bg-background text-[13px] file:mr-3 file:cursor-pointer file:border-0 file:bg-muted file:px-3 file:py-2 file:text-[13px] file:font-medium"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button type="button" onClick={importFile} disabled={busy !== null || !file} className="bg-indigo-600 text-white hover:bg-indigo-700">
              {busy === "import" ? "Importando…" : "Importar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
