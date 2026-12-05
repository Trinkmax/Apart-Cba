/**
 * Las notas que se ven: lo que mandó el servidor y, encima, lo que se acaba de
 * escribir y todavía no confirmó.
 *
 * Es lo que hace `useOptimistic`, pero sin una transición abierta. Mientras una
 * transición espera al servidor, React no termina ninguna otra, y navegar es una:
 * con la conexión lenta, escribir una nota y tocar la fila siguiente dejaba la
 * pantalla quieta hasta que se guardara (medido: 5,8 s con un guardado de 6).
 */
import type { SettlementNote, SettlementNotes } from "./notes";

interface PendingNote {
  /** `null` = la borró. */
  note: SettlementNote | null;
  /** Qué guardado es: si la cambia de nuevo, el anterior ya no manda. */
  turn: number;
  /** El servidor la guardó; falta que llegue la página nueva con ella adentro. */
  confirmed: boolean;
}

export interface NotesState {
  saved: SettlementNotes;
  pending: Record<string, PendingNote>;
}

export const startNotes = (saved: SettlementNotes): NotesState => ({ saved, pending: {} });

/** Se ve al instante, sin saber todavía si se guardó. */
export function writeNote(state: NotesState, id: string, body: string, turn: number): NotesState {
  const note = body ? { body, by: null, at: null } : null;
  return { ...state, pending: { ...state.pending, [id]: { note, turn, confirmed: false } } };
}

/**
 * El servidor la guardó. Sigue viéndose la escrita hasta que llegue la página
 * nueva; si ya había llegado, no hace falta más.
 */
export function confirmNote(state: NotesState, id: string, turn: number): NotesState {
  const mine = state.pending[id];
  if (mine?.turn !== turn) return state;
  if ((state.saved[id]?.body ?? null) === (mine.note?.body ?? null)) return without(state, id);
  const note = mine.note && { ...mine.note, by: "Vos", at: "recién" };
  return { ...state, pending: { ...state.pending, [id]: { note, turn, confirmed: true } } };
}

/** No se guardó: vuelve a verse lo que hay. */
export function dropNote(state: NotesState, id: string, turn: number): NotesState {
  return state.pending[id]?.turn === turn ? without(state, id) : state;
}

/** Llegó una página nueva: lo confirmado ya viene adentro. */
export function receiveNotes(state: NotesState, saved: SettlementNotes): NotesState {
  const pending = Object.entries(state.pending).filter(([, mine]) => !mine.confirmed);
  return { saved, pending: Object.fromEntries(pending) };
}

export function visibleNotes({ saved, pending }: NotesState): SettlementNotes {
  const notes = { ...saved };
  for (const [id, { note }] of Object.entries(pending)) {
    if (note) notes[id] = note;
    else delete notes[id];
  }
  return notes;
}

function without(state: NotesState, id: string): NotesState {
  const pending = { ...state.pending };
  delete pending[id];
  return { ...state, pending };
}
