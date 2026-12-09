"use client";

import * as React from "react";
import { Check, Search, Sparkles } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { CATEGORY_GROUPS, GROUP_META, NATURE_META, foldText } from "@/lib/admin/categories";
import type { CategoryGroup } from "@/lib/admin/types";

/** Lo que el selector necesita de cada etiqueta (ver `toPicker` en el servidor). */
export type PickerLabelLite = {
  id: string;
  name: string;
  kind: "gasto" | "ingreso";
  nature: "fijo" | "variable" | "fuera";
  group: CategoryGroup;
  hint: string | null;
  keywords?: string | null;
};

/**
 * Elegir una etiqueta: buscador + grupos, con la línea que explica cada una.
 * `auto` agrega arriba la opción «Que la ponga Tex» (en los diálogos de carga).
 */
export function LabelPicker({
  labels,
  kind,
  value,
  onChange,
  auto,
  children,
  align = "start",
}: {
  labels: readonly PickerLabelLite[];
  kind: "gasto" | "ingreso";
  value: string | null;
  onChange: (id: string | null) => void;
  /** Mostrar «Que la ponga Tex» (valor null). */
  auto?: boolean;
  children: React.ReactNode;
  align?: "start" | "end";
}) {
  const [open, setOpen] = React.useState(false);
  const [q, setQ] = React.useState("");
  const pool = labels.filter((l) => l.kind === kind);
  const needle = foldText(q);
  const filtered = needle ? pool.filter((l) => foldText(`${l.name} ${l.hint ?? ""} ${l.keywords ?? ""}`).includes(needle)) : pool;
  const groups: CategoryGroup[] = kind === "ingreso" ? ["ingresos"] : [...CATEGORY_GROUPS];
  const pick = (id: string | null) => {
    onChange(id);
    setOpen(false);
    setQ("");
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQ("");
      }}
    >
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align={align} className="w-[min(22rem,calc(100vw-2rem))] p-0">
        <div className="flex items-center gap-2 border-b px-2.5 py-2">
          <Search size={14} className="shrink-0 text-muted-foreground" />
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar etiqueta…" className="h-8 border-0 px-0 shadow-none focus-visible:ring-0" />
        </div>
        <div className="max-h-[min(22rem,60vh)] overflow-y-auto p-1">
          {auto && !needle ? (
            <button type="button" onClick={() => pick(null)} className={cn("flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-muted", value === null && "bg-muted")}>
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-indigo-500/10 text-indigo-600 dark:text-indigo-300">
                <Sparkles size={14} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-semibold">Que la ponga Tex</span>
                <span className="block text-[11.5px] text-muted-foreground">La elige por el concepto. Si duda, pregunta.</span>
              </span>
              {value === null ? <Check size={14} /> : null}
            </button>
          ) : null}
          {groups.map((g) => {
            const items = filtered.filter((l) => l.group === g);
            if (!items.length) return null;
            return (
              <div key={g} className="py-1">
                <p className="flex items-center gap-1.5 px-2 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
                  <span className="size-1.5 rounded-full" style={{ backgroundColor: GROUP_META[g].color }} /> {GROUP_META[g].label}
                </p>
                {items.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    onClick={() => pick(l.id)}
                    className={cn("flex w-full items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-muted", l.id === value && "bg-muted")}
                  >
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5 text-[13px] font-medium">
                        {l.name}
                        {l.nature === "fuera" ? <span className="rounded-full bg-muted px-1.5 text-[10px] font-medium text-muted-foreground">no cuenta</span> : l.nature === "fijo" ? <span className="rounded-full bg-violet-500/10 px-1.5 text-[10px] font-medium text-violet-700 dark:text-violet-300">fijo</span> : null}
                      </span>
                      {l.hint ? <span className="block truncate text-[11.5px] text-muted-foreground">{l.hint}</span> : null}
                    </span>
                    {l.id === value ? <Check size={14} className="mt-0.5 shrink-0" /> : null}
                  </button>
                ))}
              </div>
            );
          })}
          {filtered.length === 0 ? <p className="px-2 py-4 text-center text-[12.5px] text-muted-foreground">Ninguna etiqueta con ese nombre.</p> : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** El chip que muestra la etiqueta elegida (o lo que va a hacer Tex). */
export function LabelChip({ label, suggestion, tone = "default", className }: { label: PickerLabelLite | null; suggestion?: { label: PickerLabelLite; keyword: string } | null; tone?: "default" | "muted"; className?: string }) {
  if (label) {
    return (
      <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: GROUP_META[label.group].color }} />
        <span className="truncate font-medium">{label.name}</span>
        {label.nature === "fuera" ? <span className="text-[11px] text-muted-foreground">· {NATURE_META.fuera.short.toLowerCase()}</span> : null}
      </span>
    );
  }
  if (suggestion) {
    return (
      <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
        <Sparkles size={13} className="shrink-0 text-indigo-500" />
        <span className="truncate">
          Tex: <span className="font-medium">{suggestion.label.name}</span>
          <span className="text-muted-foreground"> (por «{suggestion.keyword}»)</span>
        </span>
      </span>
    );
  }
  return (
    <span className={cn("inline-flex items-center gap-1.5", tone === "muted" ? "text-muted-foreground" : "", className)}>
      <Sparkles size={13} className="shrink-0 text-indigo-500" /> Que la ponga Tex
    </span>
  );
}
