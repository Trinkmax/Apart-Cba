"use client";

import * as React from "react";
import { AlertTriangle, Camera, CheckCircle2, ImagePlus, Loader2 } from "lucide-react";
import { TexAvatar } from "@/components/tex/tex-avatar";
import { money } from "@/components/admin/ui";
import { cn } from "@/lib/utils";
import { ACCEPTED_TYPES, uploadDocumentFile, type UploadStage } from "./upload";

type Item = {
  key: string;
  name: string;
  stage: UploadStage | "leyendo" | "listo" | "error";
  error?: string;
  id?: string;
  duplicate?: boolean;
  issuer?: string | null;
  total?: number | null;
  currency?: string;
  detail?: string | null;
};

const STAGE: Record<Item["stage"], string> = {
  preparando: "Preparando…",
  subiendo: "Subiendo…",
  registrando: "Guardando…",
  leyendo: "Tex lo está leyendo…",
  listo: "Listo: quedó en la bandeja",
  error: "No se pudo subir",
};

/** La pantalla del celular: sacar fotos de comprobantes y verlas llegar. Un botón grande, nada más. */
export function CaptureClient({ token, orgName, expiresAt, reads }: { token: string; orgName: string; expiresAt: string; reads: boolean }) {
  const [items, setItems] = React.useState<Item[]>([]);
  const [expired, setExpired] = React.useState(() => Date.parse(expiresAt) <= Date.now());
  const cameraRef = React.useRef<HTMLInputElement>(null);
  const galleryRef = React.useRef<HTMLInputElement>(null);
  const endpoint = `/api/admin/capture/${token}`;

  const call = React.useCallback(
    async (body: unknown) => {
      const res = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
      const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (res.status === 401) setExpired(true);
      return json ?? { ok: false, error: "No se pudo conectar. Revisá la señal." };
    },
    [endpoint],
  );

  React.useEffect(() => {
    const t = setTimeout(() => setExpired(true), Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => clearTimeout(t);
  }, [expiresAt]);

  const patch = (key: string, p: Partial<Item>) => setItems((cur) => cur.map((it) => (it.key === key ? { ...it, ...p } : it)));

  const upload = async (files: File[]) => {
    const batch = files.slice(0, 15).map((f, i) => ({ file: f, item: { key: `${Date.now()}-${i}`, name: f.name || "Foto", stage: "preparando" as const } }));
    setItems((cur) => [...batch.map((b) => b.item), ...cur]);
    for (const { file, item } of batch) {
      try {
        const r = await uploadDocumentFile<{ id: string; duplicate: boolean }>(
          file,
          {
            prepare: (x) => call({ action: "prepare", ...x }) as Promise<{ ok: true; path: string; token: string } | { ok: false; error: string }>,
            finish: (x) => call({ action: "finish", ...x }) as Promise<{ ok: true; id: string; duplicate: boolean } | { ok: false; error: string }>,
          },
          (stage) => patch(item.key, { stage }),
        );
        if (!r.ok) patch(item.key, { stage: "error", error: r.error });
        else patch(item.key, { stage: r.duplicate || !reads ? "listo" : "leyendo", id: r.id, duplicate: r.duplicate });
      } catch {
        patch(item.key, { stage: "error", error: "Se cortó la conexión. Probá de nuevo." });
      }
    }
  };

  // Cómo quedó lo que Tex está leyendo.
  const readingKey = items.filter((i) => i.stage === "leyendo" && i.id).map((i) => i.id).join(",");
  React.useEffect(() => {
    if (!readingKey) return;
    const ids = readingKey.split(",");
    const t = setInterval(async () => {
      const r = (await call({ action: "status", ids })) as { ok?: boolean; documents?: Array<{ id: string; status: string; issuer_name: string | null; total_amount: number | null; currency: string; description: string | null }> };
      if (!r.ok || !r.documents) return;
      setItems((cur) =>
        cur.map((it) => {
          const d = r.documents!.find((x) => x.id === it.id);
          if (!d || d.status === "procesando") return it;
          return { ...it, stage: "listo", issuer: d.issuer_name, total: d.total_amount, currency: d.currency, detail: d.description };
        }),
      );
    }, 2500);
    return () => clearInterval(t);
  }, [readingKey, call]);

  const done = items.filter((i) => i.stage === "listo").length;
  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = [...(e.target.files ?? [])];
    e.target.value = "";
    if (f.length) void upload(f);
  };

  return (
    <div className="flex flex-1 flex-col">
      <header className="flex items-center gap-3">
        <TexAvatar mood="wave" className="size-14 shrink-0" float />
        <div className="min-w-0">
          <p className="text-[12px] font-medium uppercase tracking-wider text-muted-foreground">{orgName}</p>
          <h1 className="text-xl font-semibold tracking-tight">Cargar comprobantes</h1>
        </div>
      </header>

      <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={onPick} />
      <input ref={galleryRef} type="file" accept={ACCEPTED_TYPES} multiple hidden onChange={onPick} />

      {expired ? (
        <div className="mt-6 rounded-2xl bg-amber-500/10 p-4 text-[14px] leading-relaxed text-amber-900 dark:text-amber-200">
          <p className="font-semibold">Este código venció.</p>
          <p className="mt-1">Lo que ya subiste quedó guardado. Para seguir, generá un código nuevo desde la compu.</p>
        </div>
      ) : (
        <div className="mt-6 space-y-2.5">
          <button
            type="button"
            onClick={() => cameraRef.current?.click()}
            className="flex w-full flex-col items-center gap-2 rounded-3xl bg-indigo-600 px-6 py-8 text-white shadow-lg shadow-indigo-600/25 transition-transform active:scale-[0.98]"
          >
            <Camera size={34} />
            <span className="text-lg font-semibold">Sacar una foto</span>
            <span className="text-[13px] opacity-85">Que se vea entero y derecho</span>
          </button>
          <button type="button" onClick={() => galleryRef.current?.click()} className="flex w-full items-center justify-center gap-2 rounded-2xl border bg-card px-4 py-3.5 text-[15px] font-medium active:bg-muted">
            <ImagePlus size={18} /> Elegir de la galería o un PDF
          </button>
        </div>
      )}

      <section className="mt-6 flex-1">
        {items.length === 0 ? (
          <p className="px-2 text-center text-[13.5px] leading-relaxed text-muted-foreground">
            Sacale una foto a cada factura, ticket o boleta. Aparecen al instante en la compu{reads ? ", ya leídos," : ""} para confirmarlos.
          </p>
        ) : (
          <>
            <p className="mb-2 px-1 text-[12.5px] font-medium text-muted-foreground">
              {done} de {items.length} {items.length === 1 ? "subido" : "subidos"}
            </p>
            <ul className="space-y-2">
              {items.map((it) => (
                <li key={it.key} className={cn("flex items-center gap-3 rounded-2xl border bg-card px-3.5 py-3", it.stage === "error" && "border-rose-300")}>
                  {it.stage === "listo" ? (
                    <CheckCircle2 size={22} className="shrink-0 text-emerald-600" />
                  ) : it.stage === "error" ? (
                    <AlertTriangle size={22} className="shrink-0 text-rose-600" />
                  ) : (
                    <Loader2 size={22} className="shrink-0 animate-spin text-indigo-600" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14.5px] font-semibold">{it.stage === "listo" && it.issuer ? it.issuer : it.stage === "error" ? (it.error ?? STAGE.error) : it.duplicate ? "Ya estaba cargado" : STAGE[it.stage]}</p>
                    <p className="truncate text-[12.5px] text-muted-foreground">{it.stage === "listo" && it.detail ? it.detail : it.name}</p>
                  </div>
                  {it.stage === "listo" && it.total ? <span className="shrink-0 text-[14.5px] font-semibold tabular-nums">{money(it.total, it.currency)}</span> : null}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <p className="mt-6 text-center text-[11.5px] leading-relaxed text-muted-foreground">Este enlace sólo sirve para subir comprobantes y vence solo. No lo compartas.</p>
    </div>
  );
}
