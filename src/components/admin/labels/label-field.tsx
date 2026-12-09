"use client";

import * as React from "react";
import { ChevronDown, Sparkles } from "lucide-react";
import { Label } from "@/components/ui/label";
import { listLabelsForPicker } from "@/lib/actions/admin-labels";
import { quickSuggest } from "@/lib/admin/finance/labeling";
import { LabelChip, LabelPicker, type PickerLabelLite } from "./label-picker";

type PickerPayload = { enabled: boolean; labels: PickerLabelLite[] };

// Una lectura por pestaña: las etiquetas casi nunca cambian mientras alguien carga gastos.
let cache: { at: number; promise: Promise<PickerPayload> } | null = null;

function fetchLabels(): Promise<PickerPayload> {
  if (!cache || Date.now() - cache.at > 5 * 60_000) {
    const promise = listLabelsForPicker()
      .then((r) => ({ enabled: r.enabled, labels: r.labels as PickerLabelLite[] }))
      .catch(() => ({ enabled: false, labels: [] }));
    cache = { at: Date.now(), promise };
  }
  return cache.promise;
}

/**
 * Las etiquetas de la organización para un diálogo de carga. Sin el módulo
 * Administración devuelve `enabled: false` y el diálogo queda como siempre.
 */
export function usePickerLabels(active: boolean): PickerPayload & { loading: boolean } {
  const [state, setState] = React.useState<PickerPayload & { loading: boolean }>({ enabled: false, labels: [], loading: true });
  React.useEffect(() => {
    if (!active) return;
    let alive = true;
    fetchLabels().then((r) => {
      if (alive) setState({ ...r, loading: false });
    });
    return () => {
      alive = false;
    };
  }, [active]);
  return state;
}

/**
 * El campo «Etiqueta» de un diálogo de carga: por defecto «Que la ponga Tex»,
 * y mientras se escribe el concepto muestra cuál va a poner (si las palabras
 * no dejan dudas). La persona puede elegir otra; lo que elige manda.
 */
export function LabelField({
  labels,
  kind,
  value,
  onChange,
  text,
  id,
}: {
  labels: readonly PickerLabelLite[];
  kind: "gasto" | "ingreso";
  value: string | null;
  onChange: (id: string | null) => void;
  /** El concepto que se está escribiendo (para sugerir en vivo). */
  text: string;
  id?: string;
}) {
  const pool = React.useMemo(() => labels.filter((l) => l.kind === kind).map((l, i) => ({ ...l, keywords: l.keywords ?? null, active: true, display_order: i })), [labels, kind]);
  const chosen = value ? (labels.find((l) => l.id === value) ?? null) : null;
  const guess = React.useMemo(() => (value ? null : quickSuggest(text, pool)), [value, text, pool]);
  const single = guess && "labelId" in guess ? { label: labels.find((l) => l.id === guess.labelId)!, keyword: guess.keyword } : null;
  const candidates = guess && "candidates" in guess ? guess.candidates.map((cid) => labels.find((l) => l.id === cid)?.name).filter(Boolean) : [];

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Etiqueta</Label>
      <LabelPicker labels={labels} kind={kind} value={value} onChange={onChange} auto>
        <button id={id} type="button" className="flex h-10 w-full items-center justify-between gap-2 rounded-md border bg-background px-3 text-left text-[13px] transition-colors hover:bg-muted/40">
          <LabelChip label={chosen} suggestion={single?.label ? single : null} className="min-w-0" />
          <ChevronDown size={15} className="shrink-0 text-muted-foreground" />
        </button>
      </LabelPicker>
      {!chosen ? (
        <p className="flex items-start gap-1.5 text-[11px] leading-snug text-muted-foreground">
          <Sparkles size={11} className="mt-0.5 shrink-0 text-indigo-500" />
          {single?.label
            ? "Si no elegís otra, va ésta."
            : candidates.length >= 2
              ? `Tex va a decidir entre ${candidates.slice(0, -1).map((c) => `«${c}»`).join(", ")} y «${candidates[candidates.length - 1]}»; si duda, pregunta.`
              : "Tex la pone al guardar, leyendo el concepto. Si duda, pregunta."}
        </p>
      ) : null}
    </div>
  );
}
