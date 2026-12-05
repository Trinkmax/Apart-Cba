"use client";

/**
 * La nota de una liquidación: el botón al lado del propietario, el panel para
 * escribirla y cómo se ve donde sólo se lee (antes de pagar, en Deudas). Las
 * reglas están en `lib/settlements/notes.ts`.
 *
 * Hay UN panel por pantalla, anclado a lo que se tocó: la lista de Apart CBA
 * tiene más de 400 filas y no hace falta un popover por cada una.
 */

import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { Ban, CornerDownLeft, Lock, PenLine, Plus, StickyNote, Trash2 } from "lucide-react";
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
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { useIsMobile } from "@/hooks/use-mobile";
import { isStaleDeployError, toastActionFailure } from "@/lib/action-failure";
import { saveSettlementNote } from "@/lib/actions/settlement-notes";
import {
  SETTLEMENT_NOTE_MAX,
  SETTLEMENT_NOTE_SUGGESTIONS,
  cleanSettlementNote,
  hasSuggestion,
  settlementNoteTone,
  suggestionLabel,
  withSuggestion,
  type SettlementNote,
  type SettlementNotes,
} from "@/lib/settlements/notes";
import {
  confirmNote,
  dropNote,
  receiveNotes,
  startNotes,
  visibleNotes,
  writeNote,
} from "@/lib/settlements/notes-pending";
import { cn, isToastEvent } from "@/lib/utils";

// ─── Las notas de la pantalla ───────────────────────────────────────────────

interface Target {
  settlementId: string;
  ownerName: string;
  /** Sobre qué se apoya el panel. Tiene que seguir ahí después de guardar. */
  anchor: HTMLElement;
}

interface Draft extends Target {
  text: string;
  /** Lo que decía al abrirla. Si al guardar dice otra cosa, la cambió alguien. */
  seen: string | null;
  /** Qué hizo la otra persona, si por eso no se guardó. */
  clash: string | null;
}

/** El panel abierto. `opening` cambia en cada apertura: nunca hereda lo tipeado. */
type OpenDraft = Draft & { opening: number; overlap: number };

const NotesContext = createContext<{
  notes: SettlementNotes;
  edit: (target: Target) => void;
} | null>(null);

const NO_NOTES: SettlementNotes = {};

/** `notes: null` = esta organización (o esta persona) no usa notas: no se ve nada. */
export function SettlementNotesProvider({
  notes: saved,
  children,
}: {
  notes: SettlementNotes | null;
  children: React.ReactNode;
}) {
  const [state, setState] = useState(() => startNotes(saved ?? NO_NOTES));
  // Página nueva del servidor (la manda cada guardado): se toma durante el render.
  if (saved && saved !== state.saved) setState(receiveNotes(state, saved));
  const notes = useMemo(() => visibleNotes(state), [state]);
  const turns = useRef(0);

  const [draft, setDraft] = useState<OpenDraft | null>(null);
  const openings = useRef(0);
  // ¿Está escribiendo? Un guardado que falla no le puede sacar el panel de abajo.
  const writing = useRef(false);
  // ¿Sigue en esta pantalla? Si no, no hay dónde reabrir el panel.
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  function open(next: Draft) {
    writing.current = true;
    openings.current += 1;
    setDraft({ ...next, opening: openings.current, overlap: next.anchor.offsetHeight });
  }

  function close() {
    writing.current = false;
    setDraft(null);
  }

  function edit(target: Target) {
    const body = notes[target.settlementId]?.body ?? null;
    open({ ...target, text: body ?? "", seen: body, clash: null });
  }

  const save = async (target: Target, text: string, seen: string | null) => {
    const body = cleanSettlementNote(text);
    if (body === (seen ?? "")) return;
    const { settlementId, ownerName } = target;
    turns.current += 1;
    const turn = turns.current;
    setState((current) => writeNote(current, settlementId, body, turn));

    const res = await send({ settlementId, body, seen });
    if (res.ok) {
      setState((current) => confirmNote(current, settlementId, turn));
      if (!body && seen) {
        toast.success(`Nota de ${ownerName} borrada`, {
          action: { label: "Deshacer", onClick: () => save(target, seen, null) },
        });
      }
      return;
    }

    setState((current) => dropNote(current, settlementId, turn));
    // Lo escrito no se pierde: se reabre solo. Si ya está escribiendo otra nota (o
    // en otra pantalla), el aviso queda con un botón que la vuelve a guardar.
    const changed = res.current !== undefined;
    const now = changed ? (res.current?.body ?? null) : seen;
    const clash = changed ? describeClash(res.current ?? null) : null;
    const reopen = body !== "" && here.current && !writing.current;
    if (reopen) open({ ...target, text: body, seen: now, clash });

    const title = `No se ${body ? "guardó" : "borró"} la nota de ${ownerName}`;
    if (res.staleDeploy) toastActionFailure(res.staleDeploy, title);
    else if (!reopen) {
      const insist = body ? "Guardar la mía" : "Borrarla igual";
      toast.error(title, {
        description: clash ?? res.error,
        duration: 20_000,
        action: {
          label: clash ? insist : "Reintentar",
          onClick: () => save(target, body, now),
        },
      });
    } else if (!clash) toast.error(title, { description: res.error });
  };

  return (
    <NotesContext.Provider value={saved ? { notes, edit } : null}>
      {children}
      {draft && (
        <NoteEditor
          key={draft.opening}
          draft={draft}
          note={notes[draft.settlementId] ?? null}
          onSave={(text) => {
            close();
            save(draft, text, draft.seen);
          }}
          onClose={close}
        />
      )}
    </NotesContext.Provider>
  );
}

type Sent =
  | { ok: true }
  | {
      ok: false;
      error: string;
      /** Lo que dice ahora, si la cambió otra persona. */
      current?: SettlementNote | null;
      /** Se actualizó el sistema con la pantalla abierta: hay que recargar. */
      staleDeploy?: unknown;
    };

async function send(input: Parameters<typeof saveSettlementNote>[0]): Promise<Sent> {
  try {
    return await saveSettlementNote(input);
  } catch (error) {
    return {
      ok: false,
      error: "Revisá la conexión y probá de nuevo.",
      staleDeploy: isStaleDeployError(error) ? error : undefined,
    };
  }
}

const describeClash = (current: SettlementNote | null) =>
  current
    ? `${current.by ?? "Otra persona"} escribió «${current.body}» mientras tanto.`
    : "Otra persona la borró mientras tanto.";

/** Las notas de la pantalla, o `null` si no se usan. */
export function useSettlementNotes(): SettlementNotes | null {
  return useContext(NotesContext)?.notes ?? null;
}

// ─── Escribir ───────────────────────────────────────────────────────────────

/**
 * En la compu, un panel apoyado sobre la fila: Enter guarda, Esc lo deja como
 * estaba y tocar afuera también guarda (pasar a la fila siguiente no puede
 * perder lo escrito). En el celular, la hoja de siempre.
 */
function NoteEditor({
  draft,
  note,
  onSave,
  onClose,
}: {
  draft: OpenDraft;
  note: SettlementNote | null;
  onSave: (text: string) => void;
  onClose: () => void;
}) {
  const isMobile = useIsMobile();
  const fieldId = useId();
  const [text, setText] = useState(draft.text);
  const field = useRef<HTMLTextAreaElement>(null);
  const anchor = useRef(draft.anchor);
  const suggestions = SETTLEMENT_NOTE_SUGGESTIONS.filter((s) => !hasSuggestion(text, s));

  function focusEnd(event?: Event) {
    const el = field.current;
    if (!el) return;
    event?.preventDefault();
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }

  function tapOutside(event: Event) {
    // Tocar un aviso («Deshacer») no es irse. Y si otra persona la cambió, se
    // elige: pasar de largo no puede pisar lo suyo sin querer.
    if (isToastEvent(event) || draft.clash) event.preventDefault();
    else onSave(text);
  }

  const clash = draft.clash && (
    <p className="rounded-lg bg-amber-100/80 px-3 py-2 text-xs leading-snug text-amber-950 dark:bg-amber-400/15 dark:text-amber-100">
      {draft.clash} {draft.seen ? "Si guardás, la reemplazás." : "Si guardás, vuelve a quedar."}
    </p>
  );

  const input = (
    <Textarea
      ref={field}
      id={fieldId}
      value={text}
      maxLength={SETTLEMENT_NOTE_MAX}
      placeholder="¿Qué hay que saber de esta liquidación?"
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
        // En el teclado del celular, Enter es un renglón más: se guarda con el botón.
        if (isMobile && !e.metaKey && !e.ctrlKey) return;
        e.preventDefault();
        onSave(text);
      }}
      className={cn(
        "resize-none",
        isMobile
          ? "max-h-[40svh] min-h-28"
          : "max-h-60 min-h-[4.25rem] rounded-none border-0 bg-transparent px-3.5 pt-3 pb-2 shadow-none focus-visible:ring-0 dark:bg-transparent",
      )}
    />
  );

  const shortcuts = suggestions.length > 0 && (
    <div className="flex flex-wrap gap-1.5">
      {suggestions.map((suggestion) => (
        <button
          key={suggestion}
          type="button"
          // Sin esto el campo pierde el foco y en el celular se baja el teclado.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setText(withSuggestion(text, suggestion));
            field.current?.focus();
          }}
          className="rounded-full border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-md:px-3 max-md:py-2 max-md:text-sm"
        >
          {suggestionLabel(suggestion)}
        </button>
      ))}
    </div>
  );

  const byline = note?.by && (
    <span className="block truncate">
      {note.by} · {note.at}
    </span>
  );

  if (isMobile) {
    return (
      <Dialog open onOpenChange={(next) => !next && onClose()}>
        <DialogContent
          onOpenAutoFocus={focusEnd}
          onPointerDownOutside={(e) => {
            if (!e.defaultPrevented) tapOutside(e);
          }}
        >
          <DialogHeader className="text-left">
            <DialogTitle>
              <label htmlFor={fieldId}>Nota de {draft.ownerName}</label>
            </DialogTitle>
            <DialogDescription>
              {byline}
              Sólo la ve el equipo: no sale en la liquidación.
            </DialogDescription>
          </DialogHeader>
          {clash}
          {input}
          {shortcuts}
          <DialogFooter>
            {draft.clash ? (
              <Button variant="outline" onClick={onClose}>
                Descartar lo que escribí
              </Button>
            ) : draft.seen ? (
              <Button variant="outline" onClick={() => onSave("")}>
                <Trash2 /> Borrar nota
              </Button>
            ) : null}
            <Button onClick={() => onSave(text)}>Guardar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Popover open onOpenChange={(next) => !next && onClose()}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        aria-label={`Nota de ${draft.ownerName}`}
        align="start"
        // Encima de lo que se tocó, como una celda que se abre.
        sideOffset={-draft.overlap}
        collisionPadding={12}
        onOpenAutoFocus={focusEnd}
        onPointerDownOutside={tapOutside}
        // El foco se puede ir solo (los avisos lo devuelven a donde estaba): no es irse.
        onFocusOutside={(e) => e.preventDefault()}
        // Guardó o canceló con el teclado: el foco vuelve a donde estaba.
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (document.activeElement !== document.body) return;
          const { anchor: from } = draft;
          (from.matches("button") ? from : from.querySelector("button"))?.focus({
            preventScroll: true,
          });
        }}
        className="w-[25rem] max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-lg p-0 shadow-lg"
      >
        <label htmlFor={fieldId} className="sr-only">
          Nota de {draft.ownerName}
        </label>
        {clash && <div className="p-2 pb-0">{clash}</div>}
        {input}
        {shortcuts && <div className="px-3 pb-3">{shortcuts}</div>}
        <div className="flex items-center gap-1.5 border-t bg-muted/40 py-2 pr-2 pl-3.5">
          <p className="min-w-0 flex-1 text-[11px] leading-snug text-muted-foreground">
            {byline}
            <span className="flex items-center gap-1">
              <Lock size={10} className="shrink-0" aria-hidden /> Sólo la ve el equipo
            </span>
          </p>
          {text.length > SETTLEMENT_NOTE_MAX - 60 && (
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {text.length}/{SETTLEMENT_NOTE_MAX}
            </span>
          )}
          {draft.clash ? (
            <Button size="sm" variant="ghost" className="h-8" onClick={onClose}>
              Descartar
            </Button>
          ) : draft.seen ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-8 text-muted-foreground hover:text-rose-600 dark:hover:text-rose-400"
              onClick={() => onSave("")}
            >
              Borrar
            </Button>
          ) : null}
          <Button size="sm" className="h-8 gap-1.5" onClick={() => onSave(text)}>
            Guardar <CornerDownLeft className="size-3 opacity-60" aria-hidden />
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ─── Verla ──────────────────────────────────────────────────────────────────

const TONE = {
  todo: {
    Icon: StickyNote,
    box: "bg-amber-100/80 text-amber-950 dark:bg-amber-400/15 dark:text-amber-100",
    icon: "text-amber-700 dark:text-amber-300",
  },
  stop: {
    Icon: Ban,
    box: "bg-rose-100/80 text-rose-950 dark:bg-rose-400/15 dark:text-rose-100",
    icon: "text-rose-700 dark:text-rose-300",
  },
} as const;

const anchorOf = (button: HTMLElement) =>
  button.closest<HTMLElement>("[data-note-anchor]") ?? button;

const bylineOf = (note: SettlementNote) => (note.by ? `${note.by} · ${note.at}` : "Guardando…");

const COMPACT = "inline-flex max-w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] leading-snug";

/** Dos renglones; entera y con quién la escribió, al pasar el mouse. */
function CompactNote({ note }: { note: SettlementNote }) {
  const tone = TONE[settlementNoteTone(note.body)];
  return (
    <>
      <tone.Icon size={14} className={cn("mt-[2px] shrink-0", tone.icon)} aria-hidden />
      <span className="line-clamp-2 min-w-0 break-words whitespace-pre-line">{note.body}</span>
    </>
  );
}

/**
 * Al lado del nombre: lo escrito (se toca para cambiarlo) o «Nota» para
 * escribir. En la lista va adentro de una fila que es un link, por eso `z-10`.
 */
export function SettlementNoteButton({
  settlementId,
  ownerName,
}: {
  settlementId: string;
  ownerName: string;
}) {
  const context = useContext(NotesContext);
  if (!context) return null;
  const note = context.notes[settlementId];
  const tone = note && TONE[settlementNoteTone(note.body)];
  const name = ownerName.trim();

  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={note ? `Nota de ${name}: ${note.body}. Cambiarla` : `Agregar nota a ${name}`}
      title={note ? `${note.body}\n${bylineOf(note)}` : undefined}
      onClick={(e) =>
        context.edit({ settlementId, ownerName: name, anchor: anchorOf(e.currentTarget) })
      }
      className={cn(
        COMPACT,
        "relative z-10 transition-[background-color,box-shadow,color] outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
        tone
          ? [tone.box, "hover:ring-1 hover:ring-current/25", !note.by && "opacity-70"]
          : "text-muted-foreground/80 group-hover:text-foreground hover:bg-muted",
      )}
    >
      {note ? (
        <CompactNote note={note} />
      ) : (
        <>
          <Plus size={14} className="mt-[2px] shrink-0" aria-hidden /> Nota
        </>
      )}
    </button>
  );
}

/** Lo mismo en un ícono, para donde no entra un texto (el celular). */
export function SettlementNoteIcon({
  settlementId,
  ownerName,
  className,
}: {
  settlementId: string;
  ownerName: string;
  className?: string;
}) {
  const context = useContext(NotesContext);
  if (!context) return null;
  const note = context.notes[settlementId];
  const tone = note && TONE[settlementNoteTone(note.body)];
  const name = ownerName.trim();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-haspopup="dialog"
      aria-label={note ? `Cambiar la nota de ${name}` : `Agregar nota a ${name}`}
      onClick={(e) => context.edit({ settlementId, ownerName: name, anchor: e.currentTarget })}
      className={cn("relative z-10 size-8", tone ? tone.icon : "text-muted-foreground", className)}
    >
      {tone ? <tone.Icon size={16} /> : <PenLine size={16} />}
    </Button>
  );
}

/** Sólo para leer, en una lista que no es la de Liquidaciones (Deudas). */
export function SettlementNoteChip({ note, className }: { note: SettlementNote; className?: string }) {
  return (
    <span
      title={`${note.body}\n${bylineOf(note)}`}
      className={cn(COMPACT, TONE[settlementNoteTone(note.body)].box, className)}
    >
      <CompactNote note={note} />
    </span>
  );
}

/** Entera y con quién la escribió, para leerla donde se decide: pagar, enviar. */
export function SettlementNoteText({
  note,
  children,
}: {
  note: SettlementNote;
  /** Lo que se puede hacer con ella, a la derecha. */
  children?: React.ReactNode;
}) {
  const tone = TONE[settlementNoteTone(note.body)];
  return (
    <div className={cn("flex items-start gap-2.5 rounded-lg px-3 py-2.5 text-sm", tone.box)}>
      <tone.Icon size={16} className={cn("mt-0.5 shrink-0", tone.icon)} aria-hidden />
      <p className="min-w-0 flex-1 leading-snug">
        <span className="block break-words whitespace-pre-line">{note.body}</span>
        <span className="mt-0.5 block text-xs opacity-70">{bylineOf(note)}</span>
      </p>
      {children}
    </div>
  );
}

/** La nota de la liquidación que se está por pagar o enviar, si tiene. */
export function SettlementNoteReminder({ settlementId }: { settlementId: string }) {
  const note = useSettlementNotes()?.[settlementId];
  return note ? <SettlementNoteText note={note} /> : null;
}

/**
 * En el detalle, arriba de todo: la nota entera, o el botón para escribirla. El
 * panel se apoya en este `div` y no en el botón, que cambia al guardar.
 */
export function SettlementDetailNote({
  settlementId,
  ownerName,
}: {
  settlementId: string;
  ownerName: string;
}) {
  const context = useContext(NotesContext);
  if (!context) return null;
  const note = context.notes[settlementId];
  return (
    <div data-note-anchor className={note ? "w-full" : undefined}>
      {note ? (
        <SettlementNoteText note={note}>
          <Button
            size="sm"
            variant="ghost"
            className="-my-1 -mr-1.5 h-8 shrink-0 text-current hover:bg-foreground/10 hover:text-current dark:hover:bg-foreground/10"
            onClick={(e) =>
              context.edit({
                settlementId,
                ownerName: ownerName.trim(),
                anchor: anchorOf(e.currentTarget),
              })
            }
          >
            <PenLine /> Cambiar
          </Button>
        </SettlementNoteText>
      ) : (
        <SettlementNoteButton settlementId={settlementId} ownerName={ownerName} />
      )}
    </div>
  );
}
