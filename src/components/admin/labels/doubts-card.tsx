"use client";

import * as React from "react";
import { Loader2, MessageCircleQuestion, Plus } from "lucide-react";
import { toast } from "sonner";
import { TexAvatar } from "@/components/tex/tex-avatar";
import { cn } from "@/lib/utils";
import { money } from "@/lib/tex/format";
import { shortDay } from "@/lib/admin/periods";
import { toastActionFailure } from "@/lib/action-failure";
import { setLabel } from "@/lib/actions/admin-labels";
import { LabelPicker, type PickerLabelLite } from "./label-picker";

export type DoubtView = {
  movementId: string;
  direction: "in" | "out";
  ymd: string;
  amount: number;
  currency: string;
  description: string | null;
  accountName: string | null;
  question: string;
  reason: string | null;
  options: Array<{ id: string; name: string }>;
};

/**
 * «Tex tiene dudas»: lo que no supo etiquetar solo, con la pregunta y las
 * respuestas a un toque. Contestar guarda la etiqueta y Tex lo aprende (la
 * próxima vez que aparezca lo mismo, la pone sola).
 */
export function DoubtsCard({ doubts, total, labels, today, compact, className }: { doubts: DoubtView[]; total: number; labels: readonly PickerLabelLite[]; today: string; compact?: boolean; className?: string }) {
  const [gone, setGone] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState<string | null>(null);
  const visible = doubts.filter((d) => !gone.has(d.movementId));
  const left = Math.max(0, total - gone.size);

  const answer = async (d: DoubtView, labelId: string) => {
    setBusy(d.movementId);
    try {
      const r = await setLabel({ movementId: d.movementId, labelId });
      if (!r.ok) return void toast.error(r.error);
      setGone((g) => new Set(g).add(d.movementId));
      const name = labels.find((l) => l.id === labelId)?.name ?? "esa etiqueta";
      toast.success(`Listo: ${name}.`, { description: "La próxima vez que aparezca algo así, la pongo sola." });
    } catch (e) {
      toastActionFailure(e, "No se pudo guardar la etiqueta");
    } finally {
      setBusy(null);
    }
  };

  if (!visible.length) {
    if (!total || gone.size === 0) return null;
    return (
      <section className={cn("flex items-center gap-3 rounded-2xl border bg-card px-4 py-3 text-[13px]", className)}>
        <TexAvatar mood="face" className="size-8" />
        <span>¡Gracias! Ya no me quedan dudas{left > 0 ? ` en esta página (quedan ${left})` : ""}.</span>
      </section>
    );
  }

  return (
    <section className={cn("rounded-2xl border bg-card", className)}>
      <header className="flex items-center gap-3 px-4 pt-3.5 sm:px-5">
        <TexAvatar mood="face" className="size-9" />
        <div className="min-w-0">
          <h2 className="text-[13.5px] font-semibold tracking-tight">
            {left === 1 ? "Tengo una duda" : `Tengo ${left} dudas`}
          </h2>
          <p className="text-[11.5px] text-muted-foreground">Casi todo lo etiqueto solo. Esto no lo pude saber: ¿me ayudás?</p>
        </div>
      </header>
      <ul className="divide-y px-4 pb-2 pt-1 sm:px-5">
        {visible.slice(0, compact ? 3 : 12).map((d) => {
          const kind = d.direction === "out" ? "gasto" : "ingreso";
          const isBusy = busy === d.movementId;
          return (
            <li key={d.movementId} className="py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium">{d.description?.trim() || (d.direction === "out" ? "Gasto sin detalle" : "Ingreso sin detalle")}</p>
                  <p className="text-[11.5px] text-muted-foreground">
                    {shortDay(d.ymd, today)}
                    {d.accountName ? ` · ${d.accountName}` : ""}
                  </p>
                </div>
                <span className="shrink-0 text-[13px] font-semibold tabular-nums">{money(d.amount, d.currency)}</span>
              </div>
              <p className="mt-1.5 flex items-start gap-1.5 text-[12.5px]">
                <MessageCircleQuestion size={14} className="mt-0.5 shrink-0 text-indigo-500" />
                {d.question}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {d.options.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    disabled={isBusy}
                    onClick={() => void answer(d, o.id)}
                    className="inline-flex h-8 items-center rounded-full border bg-background px-3 text-[12.5px] font-medium transition-colors hover:border-indigo-500/50 hover:bg-indigo-500/5 disabled:opacity-50"
                  >
                    {o.name}
                  </button>
                ))}
                <LabelPicker labels={labels} kind={kind} value={null} onChange={(id) => id && void answer(d, id)}>
                  <button type="button" disabled={isBusy} className="inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[12.5px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50">
                    <Plus size={13} /> Otra
                  </button>
                </LabelPicker>
                {isBusy ? <Loader2 size={14} className="animate-spin text-muted-foreground" /> : null}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
