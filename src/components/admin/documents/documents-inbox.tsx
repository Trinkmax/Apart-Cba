"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, BadgeCheck, Camera, CheckCircle2, FileText, ImageIcon, Loader2, PenLine, QrCode, Search, ShieldCheck, Smartphone, UploadCloud, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { TexAvatar } from "@/components/tex/tex-avatar";
import { EmptyNote, MetaBadge, money } from "@/components/admin/ui";
import { cn } from "@/lib/utils";
import { toastActionFailure } from "@/lib/action-failure";
import { createCaptureLink, createManualDocument, finishAdminDocUpload, listRecentUploads, pollAdminDocuments, prepareAdminDocUpload, type DocDetail } from "@/lib/actions/admin-documents";
import { docTitle } from "@/lib/admin/comprobantes";
import { ARCA_STATUS_META, DOC_STATUS_META, plural } from "@/lib/admin/labels";
import { shortDay } from "@/lib/admin/periods";
import type { DocListItem } from "@/lib/admin/server/queries";
import { DocumentReview, type ReviewLists } from "./document-review";
import { ACCEPTED_TYPES, uploadDocumentFile, type UploadStage } from "./upload";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type View = "bandeja" | "por_pagar" | "confirmados" | "arca" | "descartados";

const VIEWS: Array<{ key: View; label: string }> = [
  { key: "bandeja", label: "Para revisar" },
  { key: "por_pagar", label: "Por pagar" },
  { key: "confirmados", label: "Confirmados" },
  { key: "arca", label: "De ARCA" },
  { key: "descartados", label: "Descartados" },
];

type QueueItem = { key: string; name: string; stage: UploadStage | "listo" | "error"; error?: string; docId?: string; duplicate?: boolean };

const STAGE_LABEL: Record<QueueItem["stage"], string> = {
  preparando: "Preparando…",
  subiendo: "Subiendo…",
  registrando: "Registrando…",
  listo: "Listo",
  error: "No se pudo",
};

/** El QR para seguir desde el celular: lo escaneás, sacás fotos, y van cayendo acá. */
function CaptureDialog({ open, onOpenChange, onArrived }: { open: boolean; onOpenChange: (o: boolean) => void; onArrived: (docs: DocListItem[]) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Smartphone size={18} className="text-indigo-600" /> Cargar desde el celular
          </DialogTitle>
          <DialogDescription>Escaneá el código con la cámara del celular, sacale una foto a cada comprobante y van apareciendo acá. No hace falta iniciar sesión en el celular.</DialogDescription>
        </DialogHeader>
        {/* Se monta al abrir: cada apertura genera un código nuevo y arranca de cero. */}
        {open ? <CaptureBody onArrived={onArrived} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function CaptureBody({ onArrived }: { onArrived: (docs: DocListItem[]) => void }) {
  const [link, setLink] = React.useState<{ url: string; expiresAt: string; minutes: number } | null>(null);
  const [qr, setQr] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [arrived, setArrived] = React.useState<DocListItem[]>([]);
  const [since] = React.useState(() => new Date().toISOString());

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await createCaptureLink();
        if (cancelled) return;
        if (!r.ok) return void setError(r.error);
        setLink(r);
        const QRCode = (await import("qrcode")).default;
        const dataUrl = await QRCode.toDataURL(r.url, { width: 520, margin: 1, errorCorrectionLevel: "M", color: { dark: "#111827", light: "#ffffff" } });
        if (!cancelled) setQr(dataUrl);
      } catch (e) {
        if (!cancelled) toastActionFailure(e, "No se pudo generar el código");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Mientras está abierto, se mira qué llegó desde el celular.
  React.useEffect(() => {
    if (!link) return;
    const tick = async () => {
      try {
        const r = await listRecentUploads(since);
        if (r.ok) {
          const fromPhone = r.documents.filter((d) => d.source === "camara" || d.source === "qr");
          setArrived(fromPhone);
          if (fromPhone.length) onArrived(fromPhone);
        }
      } catch {
        /* se reintenta en la próxima vuelta */
      }
    };
    const t = setInterval(tick, 3000);
    return () => clearInterval(t);
  }, [link, since, onArrived]);

  return (
    <>
        {error ? (
          <p className="rounded-xl bg-rose-500/10 px-3 py-2 text-[13px] text-rose-700 dark:text-rose-300">{error}</p>
        ) : (
          <div className="flex flex-col items-center gap-3">
            <div className="flex size-[232px] items-center justify-center rounded-2xl border bg-white p-2 shadow-sm">
              {qr ? (
                /* eslint-disable-next-line @next/next/no-img-element -- data URL generado acá */
                <img src={qr} alt="Código QR para cargar comprobantes desde el celular" className="size-full" />
              ) : (
                <Loader2 className="animate-spin text-muted-foreground" size={22} />
              )}
            </div>
            {link ? <p className="text-[12px] text-muted-foreground">Vale por {link.minutes} minutos y sólo sirve para subir comprobantes.</p> : null}
            <div className="w-full rounded-xl border bg-muted/40 px-3 py-2.5">
              {arrived.length === 0 ? (
                <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
                  <span className="relative flex size-2">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-indigo-400 opacity-60" />
                    <span className="relative inline-flex size-2 rounded-full bg-indigo-500" />
                  </span>
                  Esperando la primera foto…
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {arrived.slice(0, 5).map((d) => (
                    <li key={d.id} className="flex items-center justify-between gap-2 text-[13px]">
                      <span className="flex min-w-0 items-center gap-2">
                        {d.status === "procesando" ? <Loader2 size={14} className="shrink-0 animate-spin text-indigo-600" /> : <CheckCircle2 size={14} className="shrink-0 text-emerald-600" />}
                        <span className="truncate">{d.status === "procesando" ? "Tex lo está leyendo…" : (d.issuer_name ?? d.description ?? "Comprobante")}</span>
                      </span>
                      {d.total_amount ? <span className="shrink-0 tabular-nums">{money(d.total_amount, d.currency)}</span> : null}
                    </li>
                  ))}
                  {arrived.length > 5 ? <li className="text-[12px] text-muted-foreground">y {arrived.length - 5} más</li> : null}
                </ul>
              )}
            </div>
          </div>
        )}
    </>
  );
}

function DocRow({ d, today, onOpen }: { d: DocListItem; today: string; onOpen: () => void }) {
  const reading = d.status === "procesando";
  const Icon = d.file_mime?.startsWith("image/") ? ImageIcon : FileText;
  return (
    <li>
      <button type="button" onClick={onOpen} className="flex w-full items-center gap-3 px-3 py-3 text-left transition-colors hover:bg-muted/50 sm:px-4">
        <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-xl", reading ? "bg-[#eef6ff] dark:bg-[#123250]" : "bg-muted text-muted-foreground")}>
          {reading ? <TexAvatar mood="face" className="size-7" float /> : <Icon size={18} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-[14px] font-semibold">{reading ? "Tex lo está leyendo…" : (d.issuer_name ?? d.description ?? d.file_name ?? "Comprobante sin datos")}</span>
            {d.arca_status === "valido" ? <ShieldCheck size={14} className="shrink-0 text-emerald-600" aria-label="Válido en ARCA" /> : null}
          </span>
          {/* El punto va al final de cada dato: si el renglón se parte, ninguno arranca con un «·» suelto. */}
          <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] text-muted-foreground">
            <span>
              {reading ? (d.file_name ?? "Archivo") : docTitle(d)}
              {d.issue_date ? " ·" : ""}
            </span>
            {d.issue_date ? (
              <span>
                {shortDay(d.issue_date, today)}
                {d.description && d.issuer_name ? <span className="hidden sm:inline"> ·</span> : null}
              </span>
            ) : null}
            {d.description && d.issuer_name ? <span className="hidden truncate sm:inline">{d.description}</span> : null}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          {d.total_amount ? <span className="text-[14px] font-semibold tabular-nums">{money(d.total_amount, d.currency)}</span> : <span className="text-[12px] text-muted-foreground">{reading ? "" : "Sin importe"}</span>}
          <span className="flex items-center gap-1.5">
            {d.status === "revisar" && (d.warnings > 0 || d.confidence === "baja" || d.extraction_error) ? (
              <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-amber-700 dark:text-amber-300">
                <AlertTriangle size={12} /> {d.extraction_error ? "Cargar a mano" : "Mirar bien"}
              </span>
            ) : null}
            {d.status === "confirmado" && !d.movement_id && d.direction === "recibido" && d.doc_kind !== "nota_credito" ? (
              <MetaBadge meta={{ label: d.due_date ? (d.due_date < today ? `Venció el ${shortDay(d.due_date, today)}` : `Vence el ${shortDay(d.due_date, today)}`) : "Por pagar", color: d.due_date && d.due_date < today ? "#e11d48" : "#f59e0b" }} />
            ) : d.status !== "revisar" && d.status !== "procesando" ? (
              <MetaBadge meta={DOC_STATUS_META[d.status]} />
            ) : null}
          </span>
        </span>
      </button>
    </li>
  );
}

/**
 * La bandeja de comprobantes. Se sueltan archivos en cualquier lado de la
 * pantalla (o se sacan fotos con el celular), Tex los lee, y una persona los
 * confirma de a uno: confirmar pasa solo al siguiente.
 */
export function DocumentsInbox({
  view,
  rows,
  counts,
  query,
  preloadedDoc,
  lists,
  canWrite,
  extraction,
}: {
  view: View;
  rows: DocListItem[];
  counts: Record<View, number>;
  query: string;
  /** El comprobante de `?doc=`, ya leído por el servidor cuando se entra con el enlace directo. */
  preloadedDoc?: DocDetail | null;
  lists: ReviewLists;
  canWrite: boolean;
  /** ¿Está configurada la lectura automática? */
  extraction: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [docs, setDocs] = React.useState<DocListItem[]>(rows);
  const [queue, setQueue] = React.useState<QueueItem[]>([]);
  const [dragging, setDragging] = React.useState(false);
  const [captureOpen, setCaptureOpen] = React.useState(false);
  const [search, setSearch] = React.useState(query);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const cameraRef = React.useRef<HTMLInputElement>(null);
  const dragDepth = React.useRef(0);

  // Llegaron filas nuevas del servidor: mandan sobre lo que se había mezclado acá.
  const [seenRows, setSeenRows] = React.useState(rows);
  if (seenRows !== rows) {
    setSeenRows(rows);
    setDocs(rows);
  }

  const setParam = React.useCallback(
    (patch: Record<string, string | null>) => {
      const q = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === "") q.delete(k);
        else q.set(k, v);
      }
      const s = q.toString();
      router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
    },
    [params, pathname, router],
  );

  const mergeDocs = React.useCallback(
    (incoming: DocListItem[]) => {
      if (view !== "bandeja") return;
      setDocs((cur) => {
        const byId = new Map(cur.map((d) => [d.id, d]));
        let changed = false;
        for (const d of incoming) {
          const prev = byId.get(d.id);
          if (!prev) {
            if (d.status === "procesando" || d.status === "revisar") {
              byId.set(d.id, d);
              changed = true;
            }
          } else if (prev.status !== d.status || prev.issuer_name !== d.issuer_name || prev.total_amount !== d.total_amount) {
            byId.set(d.id, d);
            changed = true;
          }
        }
        if (!changed) return cur;
        return [...byId.values()].sort((a, b) => b.created_at.localeCompare(a.created_at));
      });
    },
    [view],
  );

  // Lo que Tex está leyendo se vuelve a mirar hasta que termina.
  const readingIds = docs.filter((d) => d.status === "procesando").map((d) => d.id);
  const readingKey = readingIds.join(",");
  React.useEffect(() => {
    if (!readingKey) return;
    const ids = readingKey.split(",");
    const t = setInterval(async () => {
      try {
        const r = await pollAdminDocuments(ids);
        if (r.ok) mergeDocs(r.documents);
      } catch {
        /* se reintenta */
      }
    }, 2500);
    return () => clearInterval(t);
  }, [readingKey, mergeDocs]);

  const upload = React.useCallback(
    async (files: File[], source: "archivo" | "camara") => {
      const list = files.slice(0, 30);
      if (files.length > 30) toast.message("Subo los primeros 30. El resto, en otra tanda.");
      const items = list.map((f, i) => ({ key: `${Date.now()}-${i}-${f.name}`, name: f.name || "foto.jpg", stage: "preparando" as const }));
      setQueue((q) => [...items, ...q].slice(0, 40));
      const patch = (key: string, p: Partial<QueueItem>) => setQueue((q) => q.map((it) => (it.key === key ? { ...it, ...p } : it)));
      // De a tres a la vez: rápido sin saturar la conexión.
      let cursor = 0;
      const worker = async () => {
        while (cursor < list.length) {
          const i = cursor++;
          const item = items[i];
          try {
            const r = await uploadDocumentFile(
              list[i],
              { prepare: prepareAdminDocUpload, finish: (x) => finishAdminDocUpload({ ...x, source }) },
              (stage) => patch(item.key, { stage }),
            );
            if (!r.ok) {
              patch(item.key, { stage: "error", error: r.error });
              continue;
            }
            patch(item.key, { stage: "listo", docId: r.document.id, duplicate: r.duplicate });
            if (r.duplicate) toast.message(`«${item.name}» ya estaba cargado.`);
            else mergeDocs([r.document]);
          } catch (e) {
            patch(item.key, { stage: "error", error: "Falló la subida" });
            toastActionFailure(e, "No se pudo subir");
          }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      router.refresh();
    },
    [mergeDocs, router],
  );

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (!canWrite) return;
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/") || f.type === "application/pdf" || /\.(pdf|jpe?g|png|webp|heic|heif)$/i.test(f.name));
    if (files.length === 0) return void toast.error("Soltá PDF o imágenes (JPG, PNG, HEIC).");
    void upload(files, "archivo");
  };

  // El comprobante abierto vive en la URL (`?doc=`, para poder compartir el enlace) pero se cambia SIN ir al
  // servidor: con `router.replace` cada apertura esperaba a que la página entera se volviera a armar antes de
  // mostrar nada. `history.replaceState` actualiza `useSearchParams` en el momento.
  const docParam = params.get("doc");
  const openDocId = docParam && UUID_RE.test(docParam) ? docParam : null;
  const openDoc = (id: string | null) => {
    const q = new URLSearchParams(window.location.search);
    if (id) q.set("doc", id);
    else q.delete("doc");
    const s = q.toString();
    window.history.replaceState(null, "", s ? `${window.location.pathname}?${s}` : window.location.pathname);
  };
  const inbox = docs.filter((d) => d.status === "revisar");
  const reviewIndex = openDocId ? inbox.findIndex((d) => d.id === openDocId) : -1;
  const remaining = inbox.filter((d) => d.id !== openDocId);
  /** El que sigue al confirmar o descartar éste. */
  const upNext = view === "bandeja" && reviewIndex >= 0 ? ((remaining[reviewIndex] ?? remaining[0])?.id ?? null) : null;
  const onChanged = (opts?: { next?: boolean }) => {
    if (opts?.next) {
      if (view === "bandeja") setDocs((cur) => cur.filter((d) => d.id !== openDocId));
      openDoc(upNext);
    }
    router.refresh();
  };

  const activeUploads = queue.filter((q) => q.stage !== "listo" && q.stage !== "error").length;

  return (
    <div
      className="space-y-4"
      onDragEnter={(e) => {
        if (!canWrite || !e.dataTransfer.types.includes("Files")) return;
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (canWrite && e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <input ref={fileRef} type="file" accept={ACCEPTED_TYPES} multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; if (f.length) void upload(f, "archivo"); }} />
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; if (f.length) void upload(f, "camara"); }} />

      {canWrite ? (
        <div
          className={cn(
            "relative overflow-hidden rounded-2xl border-2 border-dashed transition-colors",
            dragging ? "border-indigo-500 bg-indigo-500/10" : "border-border bg-card",
          )}
        >
          <div className="flex flex-col items-center gap-4 px-4 py-6 sm:flex-row sm:px-6">
            <TexAvatar mood={dragging ? "wave" : "face"} className="size-16 shrink-0" float />
            <div className="min-w-0 flex-1 text-center sm:text-left">
              <p className="text-[15px] font-semibold tracking-tight">
                {dragging ? (
                  "Soltalos acá"
                ) : (
                  <>
                    {/* En el celular nadie arrastra: se saca la foto. */}
                    <span className="md:hidden">Sacale una foto a la factura, el ticket o la boleta</span>
                    <span className="hidden md:inline">Arrastrá facturas, tickets y boletas acá</span>
                  </>
                )}
              </p>
              <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
                {extraction ? "Tex lee cada uno (proveedor, fecha, importe, rubro) y te lo deja listo para confirmar. PDF o foto; varios a la vez." : "Subilos y cargá los datos de cada uno. PDF o foto; varios a la vez."}
              </p>
            </div>
            <div className="flex w-full flex-wrap justify-center gap-2 sm:w-auto sm:flex-nowrap">
              {/* La acción principal es la de cada pantalla: la cámara en el celular, los archivos en la compu. */}
              <Button type="button" onClick={() => cameraRef.current?.click()} className="gap-1.5 bg-indigo-600 text-white hover:bg-indigo-700 md:hidden">
                <Camera size={16} /> Sacar foto
              </Button>
              <Button type="button" variant="outline" onClick={() => fileRef.current?.click()} className="gap-1.5 md:hidden">
                <UploadCloud size={16} /> Elegir archivos
              </Button>
              <Button type="button" onClick={() => fileRef.current?.click()} className="hidden gap-1.5 bg-indigo-600 text-white hover:bg-indigo-700 md:inline-flex">
                <UploadCloud size={16} /> Elegir archivos
              </Button>
              <Button type="button" variant="outline" onClick={() => setCaptureOpen(true)} className="hidden gap-1.5 md:inline-flex">
                <QrCode size={16} /> Desde el celular
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="gap-1.5 text-muted-foreground"
                onClick={async () => {
                  try {
                    const r = await createManualDocument();
                    if (!r.ok) return void toast.error(r.error);
                    openDoc(r.documentId);
                    router.refresh();
                  } catch (e) {
                    toastActionFailure(e, "No se pudo crear");
                  }
                }}
              >
                <PenLine size={15} /> A mano
              </Button>
            </div>
          </div>
          {queue.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5 border-t bg-muted/30 px-4 py-2.5 sm:px-6">
              {queue.slice(0, 12).map((q) => (
                <li
                  key={q.key}
                  title={q.error}
                  className={cn(
                    "inline-flex max-w-[15rem] items-center gap-1.5 rounded-full border bg-background px-2.5 py-1 text-[12px]",
                    q.stage === "error" && "border-rose-300 text-rose-700 dark:text-rose-300",
                  )}
                >
                  {q.stage === "listo" ? <CheckCircle2 size={13} className="shrink-0 text-emerald-600" /> : q.stage === "error" ? <AlertTriangle size={13} className="shrink-0" /> : <Loader2 size={13} className="shrink-0 animate-spin text-indigo-600" />}
                  <span className="truncate">{q.name}</span>
                  <span className="shrink-0 text-muted-foreground">{q.stage === "error" ? (q.error ?? STAGE_LABEL.error) : q.duplicate ? "Ya estaba" : STAGE_LABEL[q.stage]}</span>
                </li>
              ))}
              {activeUploads === 0 ? (
                <li>
                  <button type="button" onClick={() => setQueue([])} className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[12px] text-muted-foreground hover:text-foreground">
                    <X size={12} /> Limpiar
                  </button>
                </li>
              ) : null}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 overflow-x-auto rounded-full border bg-card p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label="Vistas de comprobantes">
          {VIEWS.filter((v) => v.key !== "arca" || counts.arca > 0 || view === "arca").map((v) => (
            <Link
              key={v.key}
              href={v.key === "bandeja" ? pathname : `${pathname}?vista=${v.key}`}
              role="tab"
              aria-selected={view === v.key}
              scroll={false}
              className={cn("flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors", view === v.key ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}
            >
              {v.label}
              {counts[v.key] > 0 && v.key !== "confirmados" && v.key !== "descartados" ? <span className={cn("tabular-nums", view === v.key ? "opacity-70" : "text-amber-700 dark:text-amber-300")}>{counts[v.key]}</span> : null}
            </Link>
          ))}
        </div>
        <form
          className="relative w-full sm:w-64"
          onSubmit={(e) => {
            e.preventDefault();
            setParam({ q: search.trim() || null });
          }}
        >
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Proveedor, CUIT o número" className="h-9 rounded-full pl-9" aria-label="Buscar comprobantes" />
        </form>
      </div>

      {docs.length === 0 ? (
        view === "bandeja" ? (
          <EmptyNote icon={BadgeCheck} title={query ? "Nada con esa búsqueda" : "Bandeja al día"}>
            {query ? "Probá con otro nombre o número." : "No hay comprobantes esperando revisión. Cuando subas uno, aparece acá."}
          </EmptyNote>
        ) : (
          <EmptyNote icon={FileText} title="No hay comprobantes acá">
            {view === "por_pagar" ? "Los comprobantes que confirmes como «todavía no se pagó» quedan en esta lista hasta que registres el pago." : query ? "Probá con otra búsqueda." : "Todavía no hay nada en esta vista."}
          </EmptyNote>
        )
      ) : (
        <div className="overflow-hidden rounded-2xl border bg-card">
          {view === "bandeja" && inbox.length > 1 ? (
            <div className="flex items-center justify-between gap-3 border-b bg-muted/30 px-4 py-2 text-[12.5px]">
              <span className="text-muted-foreground">{plural(inbox.length, "comprobante listo", "comprobantes listos")} para confirmar</span>
              <button type="button" onClick={() => openDoc(inbox[0].id)} className="font-semibold text-indigo-700 hover:underline dark:text-indigo-300">
                Revisar de corrido
              </button>
            </div>
          ) : null}
          <ul className="divide-y">
            {docs.map((d) => (
              <DocRow key={d.id} d={d} today={lists.today} onOpen={() => openDoc(d.id)} />
            ))}
          </ul>
        </div>
      )}
      {view === "arca" && docs.length > 0 ? (
        <p className="flex items-start gap-2 px-1 text-[12px] leading-relaxed text-muted-foreground">
          <ShieldCheck size={14} className="mt-0.5 shrink-0" style={{ color: ARCA_STATUS_META.valido.color }} /> Estas facturas figuran a tu nombre en ARCA. Abrí cada una para cargarla como gasto, unirla a uno que ya está en Caja o descartarla si no es del negocio.
        </p>
      ) : null}

      <CaptureDialog
        open={captureOpen}
        onOpenChange={(o) => {
          setCaptureOpen(o);
          if (!o) router.refresh();
        }}
        onArrived={mergeDocs}
      />
      <DocumentReview
        docId={openDocId}
        lists={lists}
        onClose={() => openDoc(null)}
        onChanged={onChanged}
        position={view === "bandeja" && reviewIndex >= 0 ? { index: reviewIndex, total: inbox.length } : null}
        preloaded={preloadedDoc ?? null}
        upNext={upNext}
      />
    </div>
  );
}
