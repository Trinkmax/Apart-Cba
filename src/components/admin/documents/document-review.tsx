"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, BadgeCheck, ChevronDown, ExternalLink, FileText, Loader2, RefreshCw, ShieldCheck, Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { UnitCombobox } from "@/components/ui/unit-combobox";
import { TexAvatar } from "@/components/tex/tex-avatar";
import { MetaBadge, money } from "@/components/admin/ui";
import { cn } from "@/lib/utils";
import { parseAmountInput } from "@/lib/format";
import { toastActionFailure } from "@/lib/action-failure";
import {
  confirmAdminDocument,
  getAdminDocument,
  payAdminDocument,
  retryExtraction,
  saveAdminDocument,
  setAdminDocumentDiscarded,
  unlinkAdminDocument,
  verifyAdminDocument,
  type DocDetail,
  type DocFieldsInput,
  type DocPaymentInput,
} from "@/lib/actions/admin-documents";
import { CATEGORY_GROUPS, GROUP_META } from "@/lib/admin/categories";
import { DOC_KIND_LABEL, docTitle, isCreditNote } from "@/lib/admin/comprobantes";
import { formatCuit, isValidCuit } from "@/lib/admin/cuit";
import { ARCA_STATUS_META, DOC_SOURCE_LABEL, DOC_STATUS_META } from "@/lib/admin/labels";
import { shortDay } from "@/lib/admin/periods";
import type { AdminDocument, DocKind, DocLetter } from "@/lib/admin/types";

export type ReviewLists = {
  categories: Array<{ id: string; name: string; group_key: string; active: boolean }>;
  entities: Array<{ id: string; name: string }>;
  accounts: Array<{ id: string; name: string; currency: string; is_expense_default: boolean }>;
  units: Array<{ id: string; code: string; name: string }>;
  today: string;
  arcaReady: boolean;
};

type Form = {
  doc_kind: DocKind;
  letter: DocLetter | "";
  point_of_sale: string;
  number: string;
  issue_date: string;
  due_date: string;
  issuer_name: string;
  issuer_cuit: string;
  currency: string;
  total: string;
  net: string;
  vat: string;
  other: string;
  cae: string;
  description: string;
  notes: string;
  category_id: string;
  entity_id: string;
  unit_id: string | null;
  owner_pays: boolean;
};

/** Un importe como se escribe acá («96.420», «79.685,95»): lo mismo que después lee `parseAmountInput`. */
const amountText = (n: number | null) => (n === null || n === undefined ? "" : n.toLocaleString("es-AR", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }));

function toForm(d: AdminDocument): Form {
  return {
    doc_kind: d.doc_kind ?? "ticket",
    letter: d.letter ?? "",
    point_of_sale: d.point_of_sale === null ? "" : String(d.point_of_sale),
    number: d.number === null ? "" : String(d.number),
    issue_date: d.issue_date ?? "",
    due_date: d.due_date ?? "",
    issuer_name: d.issuer_name ?? "",
    issuer_cuit: d.issuer_cuit ?? "",
    currency: d.currency ?? "ARS",
    total: amountText(d.total_amount === null ? null : Number(d.total_amount)),
    net: amountText(d.net_amount === null ? null : Number(d.net_amount)),
    vat: amountText(d.vat_amount === null ? null : Number(d.vat_amount)),
    other: amountText(d.other_taxes_amount === null ? null : Number(d.other_taxes_amount)),
    cae: d.cae ?? "",
    description: d.description ?? "",
    notes: d.notes ?? "",
    category_id: d.category_id ?? "",
    entity_id: d.entity_id ?? "",
    unit_id: d.unit_id,
    owner_pays: d.billable_to === "owner",
  };
}

const intOrNull = (s: string) => (s.trim() && /^\d+$/.test(s.trim()) ? Number(s.trim()) : null);

function toInput(f: Form): DocFieldsInput {
  return {
    doc_kind: f.doc_kind,
    letter: f.letter || null,
    point_of_sale: intOrNull(f.point_of_sale),
    number: intOrNull(f.number),
    issue_date: f.issue_date || null,
    due_date: f.due_date || null,
    issuer_name: f.issuer_name.trim() || null,
    issuer_cuit: f.issuer_cuit.replace(/\D/g, "") || null,
    currency: f.currency as "ARS" | "USD" | "EUR",
    total_amount: parseAmountInput(f.total),
    net_amount: parseAmountInput(f.net),
    vat_amount: parseAmountInput(f.vat),
    other_taxes_amount: parseAmountInput(f.other),
    cae: f.cae.replace(/\D/g, "") || null,
    description: f.description.trim() || null,
    notes: f.notes.trim() || null,
    category_id: f.category_id || null,
    entity_id: f.entity_id || null,
    unit_id: f.unit_id,
    billable_to: f.owner_pays ? "owner" : "apartcba",
  };
}

const NONE = "__none__";
const KINDS: DocKind[] = ["factura", "ticket", "boleta_servicio", "recibo", "nota_credito", "nota_debito", "otro"];
const LETTERS: DocLetter[] = ["A", "B", "C", "E", "M"];

function Field({ label, children, className, hint }: { label: string; children: React.ReactNode; className?: string; hint?: React.ReactNode }) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label className="text-[12px] font-medium text-muted-foreground">{label}</Label>
      {children}
      {hint ? <p className="text-[11.5px] leading-snug text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

type DetailResult = Awaited<ReturnType<typeof getAdminDocument>>;
type PayMode = "pagado" | "vincular" | "pendiente";

/** Con qué arranca la pantalla para un comprobante recién leído del servidor. Puro. */
function seedFrom(d: DocDetail, lists: Pick<ReviewLists, "accounts" | "today">): { form: Form; candidateId: string; payMode: PayMode; accountId: string; paidOn: string } {
  const exact = d.candidates.find((c) => c.exact);
  const inCurrency = lists.accounts.filter((a) => a.currency === d.document.currency);
  return {
    form: toForm(d.document),
    candidateId: exact?.id ?? "",
    payMode: exact ? "vincular" : "pagado",
    accountId: (inCurrency.find((a) => a.is_expense_default) ?? inCurrency[0] ?? lists.accounts[0])?.id ?? "",
    paidOn: d.document.issue_date && d.document.issue_date <= lists.today ? d.document.issue_date : lists.today,
  };
}

/**
 * El que sigue en la bandeja se va pidiendo mientras se revisa el actual, y su
 * foto queda en la caché del navegador: al confirmar, el próximo aparece sin
 * esperar. Se usa una sola vez y vence al minuto (antes que el enlace firmado).
 */
const READY_TTL_MS = 60_000;
const ready = new Map<string, { at: number; result: Promise<DetailResult> }>();

function warmDocument(id: string): void {
  const hit = ready.get(id);
  if (hit && Date.now() - hit.at < READY_TTL_MS) return;
  const result = getAdminDocument(id);
  ready.set(id, { at: Date.now(), result });
  result
    .then((r) => {
      if (r.ok && r.fileUrl && r.document.file_mime?.startsWith("image/")) new Image().src = r.fileUrl;
    })
    .catch(() => ready.delete(id));
}

function takeReady(id: string): Promise<DetailResult> | null {
  const hit = ready.get(id);
  ready.delete(id);
  return hit && Date.now() - hit.at < READY_TTL_MS ? hit.result : null;
}

/**
 * La revisión de un comprobante: el archivo a la izquierda y, a la derecha,
 * lo que Tex leyó, listo para corregir. Un solo botón importante: confirmar.
 */
export function DocumentReview({
  docId,
  lists,
  onClose,
  onChanged,
  position,
  preloaded,
  upNext,
}: {
  docId: string | null;
  lists: ReviewLists;
  onClose: () => void;
  /** Algo cambió: la lista se refresca. `next` = pasar al siguiente de la bandeja. */
  onChanged: (opts?: { next?: boolean }) => void;
  position?: { index: number; total: number } | null;
  /** Lo que el servidor ya leyó de este comprobante (se entró con el enlace directo): no se vuelve a pedir. */
  preloaded?: DocDetail | null;
  /** El que sigue en la bandeja: se va leyendo mientras se revisa éste. */
  upNext?: string | null;
}) {
  return (
    <Sheet open={Boolean(docId)} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      {/* Al abrir, el foco va al panel y no al primer campo: en el celular no salta el teclado y una tecla suelta no pisa al proveedor. */}
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 p-0 sm:max-w-[1120px]"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus();
        }}
      >
        {/* Se monta por comprobante: al pasar al siguiente, el formulario nace con sus datos. */}
        {docId ? (
          <ReviewBody key={docId} docId={docId} lists={lists} onChanged={onChanged} position={position ?? null} preloaded={preloaded?.document.id === docId ? preloaded : null} upNext={upNext ?? null} />
        ) : (
          <SheetHeader className="sr-only">
            <SheetTitle>Comprobante</SheetTitle>
            <SheetDescription>Revisión de un comprobante</SheetDescription>
          </SheetHeader>
        )}
      </SheetContent>
    </Sheet>
  );
}

function ReviewBody({
  docId,
  lists,
  onChanged,
  position,
  preloaded,
  upNext,
}: {
  docId: string;
  lists: ReviewLists;
  onChanged: (opts?: { next?: boolean }) => void;
  position: { index: number; total: number } | null;
  preloaded: DocDetail | null;
  upNext: string | null;
}) {
  // Lo que vino con la página decide el arranque UNA vez: después manda lo que la persona edita.
  const [seed] = React.useState(() => (preloaded ? seedFrom(preloaded, lists) : null));
  const [detail, setDetail] = React.useState<DocDetail | null>(() => preloaded);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [form, setForm] = React.useState<Form | null>(seed?.form ?? null);
  const [more, setMore] = React.useState(false);
  const [payMode, setPayMode] = React.useState<PayMode>(seed?.payMode ?? "pagado");
  const [accountId, setAccountId] = React.useState(seed?.accountId ?? "");
  const [paidOn, setPaidOn] = React.useState(seed?.paidOn ?? lists.today);
  const [candidateId, setCandidateId] = React.useState(seed?.candidateId ?? "");
  const [busy, setBusy] = React.useState<null | "save" | "confirm" | "discard" | "verify" | "retry" | "pay" | "unlink">(null);

  // Las listas cambian de identidad con cada refresco de la página (termina una subida, llega una foto del
  // celular). Si el pedido dependiera de ellas, cada refresco volvería a traer el comprobante y pisaría lo que se
  // está corrigiendo: se leen de una referencia.
  const listsRef = React.useRef(lists);
  React.useEffect(() => {
    listsRef.current = lists;
  }, [lists]);
  /** Lo que la persona tocó: cuando Tex termina de leer, su lectura no se lo pisa. */
  const touched = React.useRef(new Set<keyof Form>());
  const payTouched = React.useRef(false);

  /**
   * Pone en pantalla lo que devolvió el servidor. `keepTyped`: es una relectura
   * (Tex terminó de leer mientras la persona completaba), así que lo tipeado queda.
   */
  const applyDetail = React.useCallback((r: DetailResult, opts: { keepTyped?: boolean } = {}) => {
    if (!r.ok) {
      setLoadError(r.error);
      return;
    }
    const s = seedFrom(r, listsRef.current);
    const typed = opts.keepTyped ? [...touched.current] : [];
    if (!opts.keepTyped) touched.current.clear();
    setLoadError(null);
    setDetail(r);
    setForm((cur) => (cur && typed.length ? ({ ...s.form, ...Object.fromEntries(typed.map((k) => [k, cur[k]])) } as Form) : s.form));
    if (!payTouched.current) {
      setCandidateId(s.candidateId);
      setPayMode(s.payMode);
      setAccountId(s.accountId);
      setPaidOn(s.paidOn);
    } else {
      // Lo que la persona eligió queda; sólo se suelta un gasto de Caja que ya no es candidato.
      setCandidateId((cur) => (r.candidates.some((c) => c.id === cur) ? cur : s.candidateId));
    }
  }, []);

  const load = React.useCallback(
    (id: string) =>
      getAdminDocument(id)
        .then((r) => {
          // Con el comprobante ya en pantalla, un error de relectura se avisa sin taparlo (el cartel sólo se ve si no hay nada cargado).
          if (!r.ok) toast.error(r.error);
          applyDetail(r);
        })
        .catch((e) => {
          setLoadError("No se pudo abrir el comprobante. Revisá la conexión y probá de nuevo.");
          toastActionFailure(e, "No se pudo abrir el comprobante");
        }),
    [applyDetail],
  );

  // El primer pedido (salvo que el comprobante ya haya venido con la página, o que se haya ido leyendo antes).
  const [needsFetch] = React.useState(() => !preloaded);
  React.useEffect(() => {
    if (!needsFetch) return;
    let cancelled = false;
    (takeReady(docId) ?? getAdminDocument(docId))
      .then((r) => {
        if (!cancelled) applyDetail(r);
      })
      .catch((e) => {
        if (cancelled) return;
        setLoadError("No se pudo abrir el comprobante. Revisá la conexión y probá de nuevo.");
        toastActionFailure(e, "No se pudo abrir el comprobante");
      });
    return () => {
      cancelled = true;
    };
  }, [docId, needsFetch, applyDetail]);

  // Mientras Tex lo lee, se vuelve a mirar cada 2,5 s. Hasta que termina no se toca nada de la pantalla:
  // la persona puede ir completando, y lo que escribió queda cuando llega la lectura.
  const reading = detail?.document.status === "procesando";
  React.useEffect(() => {
    if (!reading) return;
    const t = setInterval(() => {
      getAdminDocument(docId)
        .then((r) => {
          if (r.ok && r.document.status !== "procesando") applyDetail(r, { keepTyped: true });
        })
        .catch(() => undefined);
    }, 2500);
    return () => clearInterval(t);
  }, [reading, docId, applyDetail]);

  // Con éste ya en pantalla, se va trayendo el que sigue.
  const loaded = detail !== null;
  React.useEffect(() => {
    if (loaded && upNext) warmDocument(upNext);
  }, [loaded, upNext]);

  const doc = detail?.document ?? null;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    touched.current.add(k);
    setForm((f) => (f ? { ...f, [k]: v } : f));
  };
  /** Un cambio en «cómo se pagó» hecho a mano: una relectura no lo vuelve a decidir. */
  const byHand = <T,>(setter: (v: T) => void) => (v: T) => {
    payTouched.current = true;
    setter(v);
  };
  const run = async (kind: NonNullable<typeof busy>, fn: () => Promise<void>) => {
    setBusy(kind);
    try {
      await fn();
    } catch (e) {
      toastActionFailure(e, "No se pudo completar");
    } finally {
      setBusy(null);
    }
  };

  const extraction = doc?.extraction ?? null;
  const editable = doc ? doc.status === "revisar" || doc.status === "procesando" : false;
  const creditNote = doc && form ? isCreditNote({ cbte_tipo: null, doc_kind: form.doc_kind }) : false;
  const noPayment = doc ? doc.direction === "emitido" || creditNote : false;
  const cuitDigits = form?.issuer_cuit.replace(/\D/g, "") ?? "";
  const cuitBad = cuitDigits.length > 0 && !isValidCuit(cuitDigits);
  const total = form ? parseAmountInput(form.total) : null;
  const payAccount = lists.accounts.find((a) => a.id === accountId);
  const currencyMismatch = Boolean(form && payMode === "pagado" && payAccount && payAccount.currency !== form.currency);

  const payment = (): DocPaymentInput =>
    noPayment || payMode === "pendiente" ? { mode: "pendiente" } : payMode === "vincular" ? { mode: "vincular", movement_id: candidateId } : { mode: "pagado", account_id: accountId, paid_on: paidOn };

  const save = () =>
    run("save", async () => {
      if (!doc || !form) return;
      const r = await saveAdminDocument(doc.id, toInput(form));
      if (!r.ok) return void toast.error(r.error);
      toast.success("Guardado.");
      await load(doc.id);
      onChanged();
    });

  const confirm = () =>
    run("confirm", async () => {
      if (!doc || !form) return;
      if (payMode === "vincular" && !noPayment && !candidateId) return void toast.error("Elegí cuál de los gastos de Caja es.");
      const r = await confirmAdminDocument(doc.id, toInput(form), payment());
      if (!r.ok) return void toast.error(r.error);
      toast.success(r.movementId ? (payMode === "vincular" ? "Confirmado y unido al gasto de Caja." : "Confirmado: el gasto ya está en Caja.") : noPayment ? "Confirmado." : "Confirmado: queda por pagar.");
      onChanged({ next: true });
    });

  const discard = () =>
    run("discard", async () => {
      if (!doc) return;
      const r = await setAdminDocumentDiscarded(doc.id, doc.status !== "descartado");
      if (!r.ok) return void toast.error(r.error);
      toast.success(doc.status === "descartado" ? "Recuperado: volvió a la bandeja." : r.keptMovement ? "Descartado. El gasto de Caja quedó como estaba." : "Descartado.");
      onChanged({ next: doc.status !== "descartado" });
    });

  const verify = () =>
    run("verify", async () => {
      if (!doc || !form) return;
      // Se verifica lo que está en pantalla: primero se guarda.
      if (editable) {
        const s = await saveAdminDocument(doc.id, toInput(form));
        if (!s.ok) return void toast.error(s.error);
      }
      const r = await verifyAdminDocument(doc.id);
      if (!r.ok) return void toast.error(r.error);
      if (r.status === "valido") toast.success("ARCA confirmó el comprobante.");
      else if (r.status === "observado") toast.warning(r.message);
      else toast.error(r.message);
      await load(doc.id);
      onChanged();
    });

  const retry = () =>
    run("retry", async () => {
      if (!doc) return;
      const r = await retryExtraction(doc.id);
      if (!r.ok) return void toast.error(r.error);
      await load(doc.id);
      onChanged();
    });

  const pay = () =>
    run("pay", async () => {
      if (!doc) return;
      const p = payMode === "vincular" ? ({ mode: "vincular", movement_id: candidateId } as const) : ({ mode: "pagado", account_id: accountId, paid_on: paidOn } as const);
      const r = await payAdminDocument(doc.id, p);
      if (!r.ok) return void toast.error(r.error);
      toast.success("Pago registrado: el gasto ya está en Caja.");
      await load(doc.id);
      onChanged();
    });

  const unlink = () =>
    run("unlink", async () => {
      if (!doc) return;
      const r = await unlinkAdminDocument(doc.id);
      if (!r.ok) return void toast.error(r.error);
      toast.success("Separado. El gasto sigue en Caja y el comprobante volvió a revisión.");
      await load(doc.id);
      onChanged();
    });

  const grouped = CATEGORY_GROUPS.map((g) => ({ g, items: lists.categories.filter((c) => c.group_key === g && (c.active || c.id === form?.category_id)) })).filter((x) => x.items.length);
  const isImage = doc?.file_mime?.startsWith("image/");

  return (
    <>
        <SheetHeader className="border-b px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center gap-2 pr-8">
            <SheetTitle className="text-[15px]">{doc ? (doc.issuer_name ?? (doc.status === "procesando" ? "Leyendo el comprobante…" : "Comprobante")) : "Comprobante"}</SheetTitle>
            {doc ? <MetaBadge meta={DOC_STATUS_META[doc.status]} /> : null}
            {doc && doc.arca_status !== "no_aplica" && doc.arca_status !== "sin_verificar" ? <MetaBadge meta={ARCA_STATUS_META[doc.arca_status]} /> : null}
            {position ? (
              <span className="ml-auto text-[12px] tabular-nums text-muted-foreground">
                {position.index + 1} de {position.total}
              </span>
            ) : null}
          </div>
          <SheetDescription className="text-[12px]">
            {doc ? `${docTitle(doc)} · ${DOC_SOURCE_LABEL[doc.source]}${doc.issue_date ? ` · ${shortDay(doc.issue_date, lists.today)}` : ""}` : "Cargando…"}
          </SheetDescription>
        </SheetHeader>

        {loadError && (!doc || !form) ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="max-w-sm text-[13.5px] text-rose-600">{loadError}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setLoadError(null);
                void load(docId);
              }}
            >
              Reintentar
            </Button>
          </div>
        ) : !doc || !form ? (
          <div className="flex flex-1 items-center justify-center text-muted-foreground">
            <Loader2 className="animate-spin" size={20} />
          </div>
        ) : (
          <div className="grid grid-cols-1 min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,460px)]">
            {/* El archivo */}
            <div className="relative min-h-[38vh] border-b bg-muted/40 lg:min-h-0 lg:border-b-0 lg:border-r">
              {detail?.fileUrl ? (
                isImage ? (
                  <div className="absolute inset-0 overflow-auto p-3">
                    {/* eslint-disable-next-line @next/next/no-img-element -- archivo privado con URL firmada que vence: no pasa por el optimizador */}
                    <img src={detail.fileUrl} alt={`Comprobante de ${doc.issuer_name ?? "proveedor"}`} className="mx-auto h-auto max-w-full rounded-lg shadow-sm" />
                  </div>
                ) : (
                  <iframe src={detail.fileUrl} title="Comprobante" className="absolute inset-0 size-full" />
                )
              ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-muted-foreground">
                  <FileText size={28} />
                  <p className="text-[13px]">{doc.source === "arca_csv" || doc.source === "arca_ws" ? "Vino de ARCA, sin archivo." : "Sin archivo adjunto."}</p>
                </div>
              )}
              {detail?.fileUrl ? (
                <a href={detail.fileUrl} target="_blank" rel="noreferrer" className="absolute right-3 top-3 inline-flex items-center gap-1 rounded-full border bg-background/90 px-2.5 py-1 text-[11.5px] font-medium shadow-sm backdrop-blur">
                  Abrir <ExternalLink size={12} />
                </a>
              ) : null}
            </div>

            {/* Los datos */}
            <div className="flex min-h-0 flex-col">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
                {doc.status === "procesando" ? (
                  <div className="flex items-center gap-3 rounded-2xl bg-[#eef6ff] px-3 py-3 text-[13px] text-[#0b3d68] dark:bg-[#123250] dark:text-[#cfe7ff]">
                    <TexAvatar mood="face" className="size-9 shrink-0" float />
                    <div>
                      <p className="font-semibold">Tex lo está leyendo…</p>
                      <p className="text-[12px] opacity-80">Tarda unos segundos. Podés ir completando o esperar.</p>
                    </div>
                  </div>
                ) : extraction ? (
                  <div className="rounded-2xl bg-[#eef6ff] px-3 py-2.5 text-[#0b3d68] dark:bg-[#123250] dark:text-[#cfe7ff]">
                    <div className="flex items-center gap-2.5">
                      <TexAvatar mood="face" className="size-8 shrink-0" />
                      <p className="text-[13px] font-semibold">
                        {extraction.es_comprobante ? "Lo leyó Tex" : "Tex no está seguro de que sea un comprobante"}
                        <span className="font-normal opacity-80">
                          {" "}
                          · {extraction.confianza === "alta" ? "se lee claro" : extraction.confianza === "media" ? "revisá los importes" : "se lee mal: revisá todo"}
                        </span>
                      </p>
                    </div>
                    {doc.qr_data ? (
                      <p className="mt-2 flex items-center gap-1.5 text-[12px]">
                        <BadgeCheck size={14} /> El emisor, el número, la fecha y el total salen del QR fiscal: son exactos.
                      </p>
                    ) : null}
                    {extraction.avisos.length ? (
                      <ul className="mt-2 space-y-1 text-[12.5px]">
                        {extraction.avisos.map((a) => (
                          <li key={a} className="flex items-start gap-1.5">
                            <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-600" /> {a}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : doc.extraction_error && editable ? (
                  <div className="flex items-start gap-2.5 rounded-2xl bg-amber-500/10 px-3 py-2.5 text-[12.5px] text-amber-900 dark:text-amber-200">
                    <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                    <div className="flex-1">
                      <p>{doc.extraction_error}</p>
                      {doc.file_path ? (
                        <button type="button" onClick={retry} disabled={busy !== null} className="mt-1 inline-flex items-center gap-1 font-semibold underline-offset-2 hover:underline">
                          <RefreshCw size={12} className={busy === "retry" ? "animate-spin" : undefined} /> Leer de nuevo
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {detail?.original ? (
                  <p className="rounded-xl bg-muted px-3 py-2 text-[12.5px]">
                    Es el mismo comprobante que ya estaba cargado.{" "}
                    <Link href={`?doc=${detail.original.id}`} className="font-semibold underline underline-offset-2">
                      Ver el original
                    </Link>
                  </p>
                ) : null}

                <fieldset disabled={!editable && doc.status !== "confirmado"} className="space-y-3">
                  <div className="grid grid-cols-[minmax(0,1fr)_9.5rem] gap-3">
                    <Field label={doc.direction === "emitido" ? "Emisor (vos)" : "Proveedor"}>
                      <Input value={form.issuer_name} onChange={(e) => set("issuer_name", e.target.value)} placeholder="A quién se le pagó" maxLength={160} />
                    </Field>
                    <Field label="CUIT" hint={cuitBad ? <span className="text-rose-600">No cierra el dígito verificador</span> : undefined}>
                      <Input value={cuitDigits.length === 11 ? formatCuit(cuitDigits) : form.issuer_cuit} onChange={(e) => set("issuer_cuit", e.target.value.replace(/[^\d-]/g, ""))} placeholder="Opcional" inputMode="numeric" className={cn(cuitBad && "border-rose-400")} />
                    </Field>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Importe total">
                      <div className="flex gap-1.5">
                        <Input value={form.total} onChange={(e) => set("total", e.target.value)} inputMode="decimal" placeholder="0,00" className="text-[15px] font-semibold tabular-nums" />
                        <Select value={form.currency} onValueChange={(v) => set("currency", v)}>
                          <SelectTrigger className="w-[5.25rem] shrink-0" aria-label="Moneda">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="ARS">ARS</SelectItem>
                            <SelectItem value="USD">USD</SelectItem>
                            <SelectItem value="EUR">EUR</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </Field>
                    <Field label="Fecha">
                      <Input type="date" value={form.issue_date} max={lists.today} onChange={(e) => set("issue_date", e.target.value)} />
                    </Field>
                  </div>

                  {doc.direction === "recibido" ? (
                    <Field label="Etiqueta" hint={!form.category_id ? "Sin etiqueta no se sabe en qué se fue la plata." : undefined}>
                      <Select value={form.category_id || NONE} onValueChange={(v) => set("category_id", v === NONE ? "" : v)}>
                        <SelectTrigger>
                          <SelectValue placeholder="Elegí la etiqueta" />
                        </SelectTrigger>
                        <SelectContent className="max-h-[320px]">
                          <SelectItem value={NONE}>Sin etiqueta</SelectItem>
                          {grouped.map(({ g, items }) => (
                            <SelectGroup key={g}>
                              <SelectLabel className="text-[11px] uppercase tracking-wider">{GROUP_META[g].label}</SelectLabel>
                              {items.map((c) => (
                                <SelectItem key={c.id} value={c.id}>
                                  {c.name}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                  ) : null}

                  <Field label="Detalle">
                    <Input value={form.description} onChange={(e) => set("description", e.target.value)} placeholder="Qué se pagó, en pocas palabras" maxLength={300} />
                  </Field>

                  <div className="grid grid-cols-[minmax(0,1.3fr)_4.5rem_minmax(0,0.8fr)_minmax(0,1fr)] gap-2">
                    <Field label="Tipo">
                      <Select value={form.doc_kind} onValueChange={(v) => set("doc_kind", v as DocKind)}>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {KINDS.map((k) => (
                            <SelectItem key={k} value={k}>
                              {DOC_KIND_LABEL[k]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field label="Letra">
                      <Select value={form.letter || NONE} onValueChange={(v) => set("letter", v === NONE ? "" : (v as DocLetter))}>
                        <SelectTrigger aria-label="Letra">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NONE}>—</SelectItem>
                          {LETTERS.map((l) => (
                            <SelectItem key={l} value={l}>
                              {l}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field label="Pto. venta">
                      <Input value={form.point_of_sale} onChange={(e) => set("point_of_sale", e.target.value.replace(/\D/g, "").slice(0, 5))} inputMode="numeric" className="tabular-nums" />
                    </Field>
                    <Field label="Número">
                      <Input value={form.number} onChange={(e) => set("number", e.target.value.replace(/\D/g, "").slice(0, 8))} inputMode="numeric" className="tabular-nums" />
                    </Field>
                  </div>

                  <button type="button" onClick={() => setMore((m) => !m)} className="flex items-center gap-1 text-[12.5px] font-medium text-muted-foreground hover:text-foreground">
                    <ChevronDown size={14} className={cn("transition-transform", more && "rotate-180")} /> {more ? "Menos datos" : "Más datos (vencimiento, IVA, CAE, depto, titular)"}
                  </button>
                  {more ? (
                    <div className="space-y-3 rounded-xl border bg-muted/30 p-3">
                      <div className="grid grid-cols-2 gap-3">
                        <Field label="Vence el">
                          <Input type="date" value={form.due_date} onChange={(e) => set("due_date", e.target.value)} />
                        </Field>
                        <Field label="A nombre de">
                          <Select value={form.entity_id || NONE} onValueChange={(v) => set("entity_id", v === NONE ? "" : v)}>
                            <SelectTrigger>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={NONE}>Sin indicar</SelectItem>
                              {lists.entities.map((e) => (
                                <SelectItem key={e.id} value={e.id}>
                                  {e.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </Field>
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <Field label="Neto">
                          <Input value={form.net} onChange={(e) => set("net", e.target.value)} inputMode="decimal" className="tabular-nums" />
                        </Field>
                        <Field label="IVA">
                          <Input value={form.vat} onChange={(e) => set("vat", e.target.value)} inputMode="decimal" className="tabular-nums" />
                        </Field>
                        <Field label="Otros tributos">
                          <Input value={form.other} onChange={(e) => set("other", e.target.value)} inputMode="decimal" className="tabular-nums" />
                        </Field>
                      </div>
                      <Field label="CAE" hint="Los 14 dígitos de la autorización de ARCA. Con el CAE se puede verificar.">
                        <Input value={form.cae} onChange={(e) => set("cae", e.target.value.replace(/\D/g, "").slice(0, 14))} inputMode="numeric" className="tabular-nums" />
                      </Field>
                      {doc.direction === "recibido" ? (
                        <>
                          <Field label="Depto (si el gasto es de uno)">
                            <UnitCombobox units={lists.units} value={form.unit_id} onChange={(id) => {
                                touched.current.add("unit_id");
                                touched.current.add("owner_pays");
                                setForm((f) => (f ? { ...f, unit_id: id, owner_pays: id ? f.owner_pays : false } : f));
                              }} allowEmpty emptyLabel="Ninguno: es del negocio" placeholder="Elegí un depto" />
                          </Field>
                          {form.unit_id ? (
                            <label className="flex items-center justify-between gap-3 rounded-lg border bg-background px-3 py-2 text-[13px]">
                              <span>
                                <span className="font-medium">A cargo del propietario</span>
                                <span className="block text-[11.5px] text-muted-foreground">Se le descuenta en su liquidación; no es un gasto del negocio.</span>
                              </span>
                              <Switch checked={form.owner_pays} onCheckedChange={(v) => set("owner_pays", v)} />
                            </label>
                          ) : null}
                        </>
                      ) : null}
                      <Field label="Notas">
                        <Textarea value={form.notes} onChange={(e) => set("notes", e.target.value)} rows={2} maxLength={1000} />
                      </Field>
                    </div>
                  ) : null}
                </fieldset>

                {/* Verificación en ARCA */}
                {doc.direction === "recibido" && (form.cae.length === 14 || doc.arca_status !== "no_aplica") ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-[13px] font-medium">
                        <ShieldCheck size={15} style={{ color: ARCA_STATUS_META[doc.arca_status].color }} /> {ARCA_STATUS_META[doc.arca_status].label}
                      </p>
                      {doc.arca_message ? <p className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">{doc.arca_message}</p> : null}
                    </div>
                    {lists.arcaReady ? (
                      <Button type="button" size="sm" variant="outline" onClick={verify} disabled={busy !== null || form.cae.length !== 14} className="h-8 gap-1.5">
                        {busy === "verify" ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={13} />} Verificar en ARCA
                      </Button>
                    ) : (
                      <Link href="/dashboard/administracion/ajustes?tab=arca" className="text-[12px] font-medium text-indigo-700 underline-offset-2 hover:underline dark:text-indigo-300">
                        Conectar ARCA para verificar
                      </Link>
                    )}
                  </div>
                ) : null}

                {/* Cómo se pagó */}
                {doc.movement_id && detail?.movement ? (
                  <div className="rounded-xl border bg-emerald-500/5 px-3 py-2.5 text-[13px]">
                    <p className="font-medium text-emerald-800 dark:text-emerald-300">
                      Está en Caja: {money(detail.movement.amount, detail.movement.currency)} de {detail.movement.account_name} el {shortDay(detail.movement.occurred_at.slice(0, 10), lists.today)}
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-3 text-[12px]">
                      <Link href={`/dashboard/caja/${detail.movement.account_id}`} className="font-medium underline-offset-2 hover:underline">
                        Ver la cuenta
                      </Link>
                      <button type="button" onClick={unlink} disabled={busy !== null} className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                        Separar del gasto
                      </button>
                    </div>
                  </div>
                ) : doc.status !== "descartado" && !noPayment ? (
                  <div className="space-y-2.5 rounded-xl border p-3">
                    <p className="text-[13px] font-semibold">{doc.status === "confirmado" ? "Todavía no se pagó. Registrá el pago:" : "¿Cómo se pagó?"}</p>
                    <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1 text-[12.5px] font-medium">
                      {(
                        [
                          ["pagado", "Ya se pagó"],
                          ["vincular", "Ya está en Caja"],
                          ...(doc.status === "confirmado" ? [] : ([["pendiente", "Todavía no"]] as const)),
                        ] as ReadonlyArray<readonly ["pagado" | "vincular" | "pendiente", string]>
                      ).map(([k, label]) => (
                        <button key={k} type="button" onClick={() => byHand(setPayMode)(k)} className={cn("rounded-md px-2 py-1.5 transition-colors", payMode === k ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                          {label}
                        </button>
                      ))}
                    </div>
                    {payMode === "pagado" ? (
                      <div className="grid grid-cols-[minmax(0,1fr)_9.5rem] gap-2">
                        <Field label="Salió de">
                          <Select value={accountId} onValueChange={byHand(setAccountId)}>
                            <SelectTrigger>
                              <SelectValue placeholder="Elegí la cuenta" />
                            </SelectTrigger>
                            <SelectContent className="max-h-[300px]">
                              {lists.accounts.map((a) => (
                                <SelectItem key={a.id} value={a.id}>
                                  {a.name} · {a.currency}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </Field>
                        <Field label="El día">
                          <Input type="date" value={paidOn} max={lists.today} onChange={(e) => byHand(setPaidOn)(e.target.value)} />
                        </Field>
                        {currencyMismatch ? <p className="col-span-2 text-[12px] text-rose-600">Esa cuenta es en {payAccount?.currency} y el comprobante en {form.currency}: elegí una cuenta en {form.currency}.</p> : null}
                      </div>
                    ) : payMode === "vincular" ? (
                      detail && detail.candidates.length > 0 ? (
                        <ul className="space-y-1">
                          {detail.candidates.map((c) => (
                            <li key={c.id}>
                              <label className={cn("flex cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-2 text-[12.5px] transition-colors", candidateId === c.id ? "border-indigo-500 bg-indigo-500/5" : "hover:bg-muted/50")}>
                                <input type="radio" name="candidate" checked={candidateId === c.id} onChange={() => byHand(setCandidateId)(c.id)} className="accent-indigo-600" />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate font-medium">{c.description ?? "Gasto"}</span>
                                  <span className="block text-muted-foreground">
                                    {c.account_name} · {shortDay(c.occurred_at.slice(0, 10), lists.today)}
                                    {c.exact ? "" : " · importe parecido"}
                                  </span>
                                </span>
                                <span className="shrink-0 tabular-nums">{money(c.amount, c.currency)}</span>
                              </label>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-[12.5px] leading-relaxed text-muted-foreground">No encontré en Caja un gasto de {total ? money(total, form.currency) : "ese importe"} cerca de esa fecha. Si lo cargaste con otro importe, corregilo en Caja o elegí «Ya se pagó».</p>
                      )
                    ) : (
                      <p className="text-[12.5px] leading-relaxed text-muted-foreground">Queda en «Por pagar»{form.due_date ? `, con vencimiento el ${shortDay(form.due_date, lists.today)}` : ""}. Cuando se pague, se registra desde acá y recién ahí entra a Caja.</p>
                    )}
                  </div>
                ) : noPayment && doc.status !== "descartado" && editable ? (
                  <p className="rounded-xl bg-muted px-3 py-2 text-[12.5px] text-muted-foreground">{creditNote ? "Una nota de crédito no genera un gasto: se confirma y queda registrada." : "Es un comprobante que emitiste: no genera un gasto."}</p>
                ) : null}
              </div>

              {/* Acciones */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 sm:px-5">
                <Button type="button" variant="ghost" size="sm" onClick={discard} disabled={busy !== null} className="gap-1.5 text-muted-foreground">
                  {doc.status === "descartado" ? <Undo2 size={14} /> : <Trash2 size={14} />} {doc.status === "descartado" ? "Recuperar" : "Descartar"}
                </Button>
                <div className="flex items-center gap-2">
                  {doc.status !== "descartado" ? (
                    <Button type="button" variant="outline" onClick={save} disabled={busy !== null}>
                      {busy === "save" ? "Guardando…" : "Guardar"}
                    </Button>
                  ) : null}
                  {editable ? (
                    <Button type="button" onClick={confirm} disabled={busy !== null || currencyMismatch || !(total && total > 0)} className="gap-1.5 bg-indigo-600 text-white hover:bg-indigo-700">
                      {busy === "confirm" ? <Loader2 size={14} className="animate-spin" /> : null}
                      {noPayment || payMode === "pendiente" ? "Confirmar" : payMode === "vincular" ? "Confirmar y unir" : "Confirmar gasto"}
                    </Button>
                  ) : doc.status === "confirmado" && !doc.movement_id && !noPayment ? (
                    <Button type="button" onClick={pay} disabled={busy !== null || (payMode === "vincular" ? !candidateId : !accountId || currencyMismatch)} className="bg-indigo-600 text-white hover:bg-indigo-700">
                      {busy === "pay" ? "Registrando…" : "Registrar pago"}
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        )}
    </>
  );
}
