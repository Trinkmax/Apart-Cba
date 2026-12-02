"use client";

/**
 * «Nota para limpieza»: la administración le deja escrito a quien limpia lo que
 * el sistema no puede saber. Se abre desde el tablero, el Parte diario, el
 * calendario y la ficha de la reserva; siempre la misma limpieza.
 */

import { useEffect, useMemo, useState, useTransition } from "react";
import { Loader2, MessageCircle, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  getCleaningBriefContext,
  saveCleaningBrief,
  type CleaningBriefContext,
  type CleaningBriefTarget,
  type SaveCleaningBriefResult,
} from "@/lib/actions/cleaning-brief";
import { toastActionFailure } from "@/lib/action-failure";
import {
  briefMessage,
  buildBrief,
  contactWhatsapp,
  dayLabel,
  resolvePrep,
  shortName,
  unitWhere,
  type BookingMoment,
} from "@/lib/cleaning/brief";
import { cn } from "@/lib/utils";
import { StayRoute } from "./cleaning-brief-view";
import {
  CleaningBriefFields,
  draftFromTask,
  draftIsEmpty,
  draftProblem,
  draftToFields,
  draftToInput,
  type BriefDraft,
} from "./cleaning-brief-fields";

type Saved = Extract<SaveCleaningBriefResult, { ok: true }>;

export function CleaningBriefDialog({
  target,
  open,
  onOpenChange,
  onSaved,
}: {
  target: CleaningBriefTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: (saved: Saved) => void;
}) {
  const [dirty, setDirty] = useState(false);
  function change(next: boolean) {
    if (!next) setDirty(false);
    onOpenChange(next);
  }
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent
        // El aire de abajo lo pone el pie fijo: si no, el formulario asoma por debajo.
        className="gap-0 !pb-0 sm:max-w-lg"
        // El foco arranca en el diálogo y no en la cruz: el formulario llega después.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus();
        }}
        // Un toque afuera no se lleva puesta una nota a medio escribir.
        onInteractOutside={(e) => {
          if (dirty) e.preventDefault();
        }}
      >
        {open && target && (
          <BriefLoader
            target={target}
            onDirty={setDirty}
            onClose={() => change(false)}
            onSaved={(saved) => {
              change(false);
              onSaved?.(saved);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function BriefLoader({
  target: initialTarget,
  onDirty,
  onClose,
  onSaved,
}: {
  target: CleaningBriefTarget;
  onDirty: (dirty: boolean) => void;
  onClose: () => void;
  onSaved: (saved: Saved) => void;
}) {
  const [target, setTarget] = useState(initialTarget);
  const [loaded, setLoaded] = useState<{
    target: CleaningBriefTarget;
    result: Awaited<ReturnType<typeof getCleaningBriefContext>>;
  } | null>(null);

  useEffect(() => {
    let stale = false;
    getCleaningBriefContext(target)
      .catch(() => ({
        ok: false as const,
        error: "No se pudo abrir la nota. Revisá la conexión y probá de nuevo.",
      }))
      .then((result) => {
        if (!stale) setLoaded({ target, result });
      });
    return () => {
      stale = true;
    };
  }, [target]);

  const current = loaded?.target === target ? loaded.result : null;

  if (current && !current.ok) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Nota para limpieza</DialogTitle>
          <DialogDescription className="pt-1">{current.error}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="mt-5 pb-[max(1rem,env(safe-area-inset-bottom))] sm:mb-0 sm:pb-6">
          <Button variant="outline" onClick={onClose}>
            Cerrar
          </Button>
        </DialogFooter>
      </>
    );
  }

  if (!current) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Nota para limpieza</DialogTitle>
          <DialogDescription className="sr-only">Buscando quién sale y quién entra</DialogDescription>
        </DialogHeader>
        <div className="space-y-5 pb-6 pt-5" aria-busy="true">
          <Skeleton className="h-14 w-full rounded-xl" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-14 w-4/5 rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-28 w-full rounded-xl" />
        </div>
      </>
    );
  }

  const { context } = current;
  // Con qué momento se guarda: el que se está mirando, no el que se pidió al abrir.
  const saveTarget: CleaningBriefTarget =
    "bookingId" in target && context.moments
      ? { bookingId: target.bookingId, moment: context.moments.selected }
      : target;
  return (
    <BriefForm
      key={`${context.task?.id ?? "nueva"}:${context.moments?.selected ?? ""}`}
      context={context}
      target={saveTarget}
      onMoment={(moment) => {
        if ("bookingId" in target) setTarget({ bookingId: target.bookingId, moment });
      }}
      onDirty={onDirty}
      onSaved={onSaved}
    />
  );
}

/** Con una sola persona de limpieza en el equipo, la nota es para ella. */
function initialAssignee(context: CleaningBriefContext): string | null {
  if (context.task?.assigned_to) return context.task.assigned_to;
  const cleaners = context.cleaners.filter((c) => c.role === "limpieza");
  return cleaners.length === 1 ? cleaners[0].user_id : null;
}

function BriefForm({
  context,
  target,
  onMoment,
  onDirty,
  onSaved,
}: {
  context: CleaningBriefContext;
  target: CleaningBriefTarget;
  onMoment: (moment: BookingMoment) => void;
  onDirty: (dirty: boolean) => void;
  onSaved: (saved: Saved) => void;
}) {
  const { task, unit, stays, date, today, cleaners, moments, creates } = context;
  const [draft, setDraft] = useState<BriefDraft>(() => draftFromTask(task, stays));
  const [assignee, setAssignee] = useState<string | null>(() => initialAssignee(context));
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  const cleaner = cleaners.find((c) => c.user_id === assignee) ?? null;
  const cleanerFirst = shortName(cleaner?.full_name.split(" ")[0] ?? null);
  const stalePrep = useMemo(
    () => (task ? resolvePrep(task, stays).outdated && task.prep_guests : null),
    [task, stays],
  );

  function update(next: BriefDraft) {
    setDraft(next);
    setProblem(null);
    onDirty(true);
  }

  /** `false` si no se puede guardar todavía. */
  function save(): boolean {
    const missing = draftProblem(draft, stays);
    if (missing) {
      setProblem(missing);
      return false;
    }
    startSaving(async () => {
      try {
        const result = await saveCleaningBrief(target, { ...draftToInput(draft), assigned_to: assignee });
        if (!result.ok) {
          setProblem(result.error);
          return;
        }
        const details = [
          result.created ? `Se creó la limpieza de ${dayLabel(date, today)}.` : null,
          cleanerFirst ? `Le aparece a ${cleanerFirst} en su celular.` : null,
          result.savedGuestPhone ? "El teléfono quedó en la ficha del huésped." : null,
        ].filter(Boolean);
        toast.success("Nota guardada", { description: details.join(" ") || undefined });
        onSaved(result);
      } catch (err) {
        toastActionFailure(err, "No se pudo guardar la nota");
      }
    });
    return true;
  }

  const message = briefMessage({
    unitLabel: `${unit.code} · ${unit.name}`,
    address: unitWhere(unit),
    date,
    today,
    brief: buildBrief(draftToFields(draft, stays), stays),
  });
  const whatsappHref = `https://wa.me/${cleaner?.phone ? contactWhatsapp(cleaner.phone) : ""}?text=${encodeURIComponent(message)}`;

  return (
    <>
      <DialogHeader className="pr-8 text-left">
        <DialogTitle>Nota para {cleanerFirst ?? "limpieza"}</DialogTitle>
        <DialogDescription>
          <span className="font-mono font-semibold text-foreground">{unit.code}</span> {unit.name} ·
          limpieza de {dayLabel(date, today)}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-6 pt-5">
        {moments && (
          <div
            role="group"
            aria-label="Qué limpieza"
            className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1"
          >
            {moments.options.map((o) => {
              const active = moments.selected === o.moment;
              return (
                <button
                  key={o.moment}
                  type="button"
                  aria-pressed={active}
                  disabled={saving || o.unavailable !== null}
                  title={o.unavailable ?? undefined}
                  onClick={() => !active && onMoment(o.moment)}
                  className={cn(
                    "min-h-11 rounded-lg px-2 py-1 text-sm font-medium leading-tight transition-colors disabled:opacity-50",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-600",
                    active ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {o.moment === "entra" ? "Antes de que entre" : "Cuando salga"}
                  <span className="block text-xs font-normal text-muted-foreground">
                    {o.date ? dayLabel(o.date, today) : "No hay limpieza"}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <StayRoute stays={stays} date={date} today={today} className="rounded-xl bg-muted/60 px-3.5 py-3" />

        {creates === "repaso" && (
          <Callout>
            Ese depto ya está limpio. Al guardar se agrega un repaso para {dayLabel(date, today)} y va a
            figurar sucio hasta que lo cierren.
          </Callout>
        )}
        {stalePrep && (
          <Callout>
            Estaba pedido para {stalePrep}, pero era por otra reserva. Confirmá para cuántos es ahora.
          </Callout>
        )}

        {cleaners.length > 0 ? (
          <div className="space-y-2">
            <Label htmlFor="brief-assignee" className="text-[15px] font-semibold">
              ¿Quién limpia?
            </Label>
            <Select
              value={assignee ?? "nadie"}
              onValueChange={(v) => {
                setAssignee(v === "nadie" ? null : v);
                onDirty(true);
              }}
              disabled={saving}
            >
              <SelectTrigger id="brief-assignee" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="nadie">Sin asignar</SelectItem>
                {cleaners.map((c) => (
                  <SelectItem key={c.user_id} value={c.user_id}>
                    {c.full_name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!assignee && (
              <p className="text-xs text-muted-foreground">
                Sin asignar no le aparece a nadie en el celular. Podés mandarla por WhatsApp.
              </p>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Nadie del equipo tiene usuario de limpieza: guardala y mandala por WhatsApp.
          </p>
        )}

        <CleaningBriefFields draft={draft} onChange={update} context={context} disabled={saving} />
      </div>

      <DialogFooter className="mt-6 flex-col pb-[max(1rem,env(safe-area-inset-bottom))] sm:-mx-6 sm:-mb-6 sm:flex-col sm:border-t sm:bg-background sm:px-6 sm:py-4">
        {problem && (
          <p role="alert" className="text-sm font-medium text-destructive">
            {problem}
          </p>
        )}
        <div className="flex gap-2 sm:justify-between">
          <Button
            asChild
            variant="outline"
            className={cn("h-11 flex-1 sm:h-9 sm:flex-none", saving && "pointer-events-none opacity-50")}
          >
            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Guardar y mandar por WhatsApp"
              onClick={(e) => {
                // Se abre el chat en el mismo toque: después de esperar al servidor
                // el celular lo bloquea como ventana emergente.
                if (saving || !save()) e.preventDefault();
              }}
            >
              <MessageCircle aria-hidden />
              <span>
                Guardar y mandar<span className="hidden sm:inline"> por WhatsApp</span>
              </span>
            </a>
          </Button>
          <Button
            onClick={save}
            disabled={saving || (draftIsEmpty(draft) && !task && !assignee)}
            className="h-11 flex-1 sm:h-9 sm:flex-none sm:px-6"
          >
            {saving && <Loader2 className="animate-spin" aria-hidden />}
            Guardar
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}

function Callout({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex gap-2 rounded-lg bg-amber-100/80 px-3 py-2.5 text-sm leading-snug text-amber-950 dark:bg-amber-400/15 dark:text-amber-100">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden />
      <span>{children}</span>
    </p>
  );
}
