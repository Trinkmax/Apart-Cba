"use client";

/**
 * Los campos de la nota para limpieza: los usa el diálogo de la nota y el
 * formulario de «Nueva tarea». El estado vive afuera (`BriefDraft`).
 *
 * Casi todo se contesta tocando: lo que el sistema ya sabe (cuántos dice la
 * reserva, a qué hora sale, qué se hizo la última vez con las llaves de ese
 * depto) aparece como respuesta, no como campo en blanco.
 */

import { useId, useState } from "react";
import { Check, DoorOpen, Handshake, History, PhoneCall, Plus, UserRound } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  MAX_PREP_GUESTS,
  contactWhoLabel,
  hhmm,
  hasWrittenBrief,
  peopleLabel,
  prepTarget,
  resolvePrep,
  shortName,
  usablePhone,
  type BriefFields,
  type BriefStay,
  type CleaningStays,
} from "@/lib/cleaning/brief";
import type { CleaningBriefContext, CleaningBriefInput } from "@/lib/actions/cleaning-brief";
import type { CleaningKeysPickup } from "@/lib/types/database";
import { cn } from "@/lib/utils";

// ─── Borrador ───────────────────────────────────────────────────────────────

export interface BriefDraft {
  /** `null` = lo que diga la reserva. */
  prep: number | null;
  keysPickup: CleaningKeysPickup | null;
  keysDetail: string;
  keysDropoff: string;
  contact: "ninguno" | "otro" | { bookingId: string };
  /** Teléfono del huésped elegido (si la ficha no lo tiene) o del otro contacto. */
  contactPhone: string;
  contactName: string;
  notes: string;
}

export const EMPTY_DRAFT: BriefDraft = {
  prep: null,
  keysPickup: null,
  keysDetail: "",
  keysDropoff: "",
  contact: "ninguno",
  contactPhone: "",
  contactName: "",
  notes: "",
};

export function draftFromTask(task: BriefFields | null, stays: CleaningStays): BriefDraft {
  if (!task) return EMPTY_DRAFT;
  const prep = resolvePrep(task, stays);
  const people = [stays.leaving, stays.staying, stays.arriving];
  const chosen = people.find((s) => s?.booking_id === task.contact_booking_id);
  return {
    // Una nota de una reserva que ya no entra no se arrastra sola: se vuelve a preguntar.
    prep: prep.outdated ? null : task.prep_guests,
    keysPickup: task.keys_pickup,
    keysDetail: task.keys_pickup_detail ?? "",
    keysDropoff: task.keys_dropoff ?? "",
    contact: chosen
      ? { bookingId: chosen.booking_id }
      : !task.contact_booking_id && usablePhone(task.contact_phone)
        ? "otro"
        : "ninguno",
    contactPhone: task.contact_phone ?? "",
    contactName: task.contact_name ?? "",
    notes: task.notes ?? "",
  };
}

export function draftToInput(draft: BriefDraft): CleaningBriefInput {
  return {
    prep_guests: draft.prep,
    keys_pickup: draft.keysPickup,
    keys_pickup_detail: draft.keysDetail,
    keys_dropoff: draft.keysDropoff,
    contact:
      draft.contact === "ninguno"
        ? { kind: "ninguno" }
        : draft.contact === "otro"
          ? { kind: "otro", name: draft.contactName, phone: draft.contactPhone }
          : { kind: "huesped", bookingId: draft.contact.bookingId, phone: draft.contactPhone || null },
    notes: draft.notes,
  };
}

/** Lo mismo que va a guardar el servidor, para mostrarlo antes de guardar. */
export function draftToFields(draft: BriefDraft, stays: CleaningStays): BriefFields {
  return {
    prep_guests: draft.prep,
    booking_in_id: draft.prep ? (prepTarget(stays)?.booking_id ?? null) : null,
    keys_pickup: draft.keysPickup,
    keys_pickup_detail: draft.keysPickup ? draft.keysDetail : null,
    keys_dropoff: draft.keysDropoff,
    contact_booking_id: typeof draft.contact === "object" ? draft.contact.bookingId : null,
    contact_name: draft.contact === "otro" ? draft.contactName : null,
    contact_phone: draft.contact === "ninguno" ? null : draft.contactPhone,
    notes: draft.notes,
  };
}

export function draftIsEmpty(draft: BriefDraft): boolean {
  return !hasWrittenBrief(draftToFields(draft, { leaving: null, staying: null, arriving: null }));
}

/** Qué falta para poder guardar, si falta algo. */
export function draftProblem(draft: BriefDraft, stays: CleaningStays): string | null {
  if (draft.contact === "ninguno") return null;
  if (usablePhone(draft.contactPhone)) return null;
  if (draft.contact !== "otro") {
    const id = draft.contact.bookingId;
    const stay = [stays.leaving, stays.staying, stays.arriving].find((s) => s?.booking_id === id);
    if (stay?.phone && !draft.contactPhone.trim()) return null;
  }
  return "Falta el teléfono del contacto.";
}

// ─── Campos ─────────────────────────────────────────────────────────────────

const KEYS_OPTIONS: Array<{
  value: CleaningKeysPickup;
  title: string;
  hint: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { value: "recibe", title: "Las recibe", hint: "Se las da el huésped", icon: Handshake },
  { value: "dejan", title: "Las dejan", hint: "Quedan en un lugar", icon: DoorOpen },
  { value: "coordinamos", title: "Coordinamos", hint: "Le avisamos nosotros", icon: PhoneCall },
];

const DETAIL_LABEL: Record<CleaningKeysPickup, string> = {
  recibe: "¿A qué hora y dónde?",
  dejan: "¿Dónde las dejan?",
  coordinamos: "¿Algo que tenga que saber?",
};

const DETAIL_PLACEHOLDER: Record<CleaningKeysPickup, string> = {
  recibe: "12 hs, en la puerta del edificio",
  dejan: "Adentro, sobre la mesada",
  coordinamos: "Le escribimos apenas salga",
};

const DROPOFF_PLACES = ["Adentro del depto", "En la caja de llaves", "En portería", "En la oficina"];

export function CleaningBriefFields({
  draft,
  onChange,
  context,
  disabled = false,
}: {
  draft: BriefDraft;
  onChange: (next: BriefDraft) => void;
  context: Pick<CleaningBriefContext, "stays" | "unit" | "lastKeys">;
  disabled?: boolean;
}) {
  const { stays, unit, lastKeys } = context;
  const set = (patch: Partial<BriefDraft>) => onChange({ ...draft, ...patch });
  const ids = useId();

  function pickKeys(value: CleaningKeysPickup) {
    if (draft.keysPickup === value) {
      set({ keysPickup: null, keysDetail: "" });
      return;
    }
    const patch: Partial<BriefDraft> = { keysPickup: value, keysDetail: "" };
    // Si se las tiene que dar el huésped, sin su número no puede coordinar nada.
    const giver = stays.leaving ?? stays.staying;
    if (value === "recibe" && draft.contact === "ninguno" && giver?.phone) {
      patch.contact = { bookingId: giver.booking_id };
      patch.contactPhone = "";
    }
    set(patch);
  }

  const exitTime = hhmm(stays.leaving?.check_out_time ?? null);
  const detailChips =
    draft.keysPickup === "recibe"
      ? [exitTime ? `${exitTime} hs, en el depto` : "En el depto", "En la puerta del edificio"]
      : draft.keysPickup === "dejan"
        ? ["Adentro del depto", "En la caja de llaves", "En portería"]
        : draft.keysPickup === "coordinamos"
          ? ["Le escribimos apenas salga", "Que pase antes por la oficina"]
          : [];
  const lastDetail =
    lastKeys?.detail && lastKeys.pickup === draft.keysPickup ? lastKeys.detail : null;

  return (
    <div className="space-y-6">
      <Section title="¿Para cuántos lo dejan listo?">
        <PrepPicker
          value={draft.prep}
          onChange={(prep) => set({ prep })}
          stays={stays}
          maxGuests={unit.max_guests}
          disabled={disabled}
        />
      </Section>

      <Section title="¿Qué pasa con las llaves?">
        <div className="grid grid-cols-3 gap-2">
          {KEYS_OPTIONS.map(({ value, title, hint, icon: Icon }) => {
            const active = draft.keysPickup === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={active}
                disabled={disabled}
                onClick={() => pickKeys(value)}
                className={cn(
                  "flex min-h-[5.25rem] flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition-[background-color,border-color,transform] duration-150 active:scale-[0.98] disabled:opacity-60",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-600",
                  active
                    ? "border-cyan-700 bg-cyan-50 dark:border-cyan-600 dark:bg-cyan-950/60"
                    : "hover:bg-muted/60",
                )}
              >
                <Icon
                  className={cn(
                    "size-5",
                    active ? "text-cyan-700 dark:text-cyan-300" : "text-muted-foreground",
                  )}
                />
                <span className="text-sm font-semibold leading-tight">{title}</span>
                <span className="text-xs leading-tight text-muted-foreground">{hint}</span>
              </button>
            );
          })}
        </div>

        {draft.keysPickup && (
          <div className="space-y-2 pt-1">
            <label htmlFor={`${ids}-detail`} className="text-sm font-medium">
              {DETAIL_LABEL[draft.keysPickup]}
            </label>
            <Input
              id={`${ids}-detail`}
              value={draft.keysDetail}
              maxLength={200}
              disabled={disabled}
              onChange={(e) => set({ keysDetail: e.target.value })}
              placeholder={DETAIL_PLACEHOLDER[draft.keysPickup]}
            />
            <Chips
              options={detailChips}
              last={lastDetail}
              value={draft.keysDetail}
              disabled={disabled}
              onPick={(keysDetail) => set({ keysDetail })}
            />
          </div>
        )}

        <div className="space-y-2 pt-1">
          <label htmlFor={`${ids}-dropoff`} className="text-sm font-medium">
            Al terminar, ¿dónde las deja?
          </label>
          <Input
            id={`${ids}-dropoff`}
            value={draft.keysDropoff}
            maxLength={200}
            disabled={disabled}
            onChange={(e) => set({ keysDropoff: e.target.value })}
            placeholder="En la caja de llaves"
          />
          <Chips
            options={DROPOFF_PLACES}
            last={lastKeys?.dropoff ?? null}
            value={draft.keysDropoff}
            disabled={disabled}
            onPick={(keysDropoff) => set({ keysDropoff })}
          />
        </div>
      </Section>

      <Section
        title="¿A quién puede llamar?"
        hint="Quien limpia ve sólo el número que elijas acá."
      >
        <ContactPicker draft={draft} set={set} stays={stays} disabled={disabled} />
      </Section>

      <Section title="¿Algo más?">
        <Textarea
          aria-label="Algo más para quien limpia"
          rows={3}
          value={draft.notes}
          maxLength={2000}
          disabled={disabled}
          onChange={(e) => set({ notes: e.target.value })}
          placeholder="Cama extra en el placard, cambiar blancos, revisar el aire…"
        />
      </Section>
    </div>
  );
}

function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <fieldset className="min-w-0 space-y-2.5">
      <legend className="text-[15px] font-semibold leading-snug">{title}</legend>
      {hint && <p className="-mt-1.5 text-xs text-muted-foreground">{hint}</p>}
      {children}
    </fieldset>
  );
}

/** Respuestas para tocar. La de la última vez en este depto va primero. */
function Chips({
  options,
  last,
  value,
  onPick,
  disabled,
}: {
  options: string[];
  last: string | null;
  value: string;
  onPick: (value: string) => void;
  disabled?: boolean;
}) {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const rest = options.filter((o) => !last || !same(o, last));
  const chip = (text: string, isLast: boolean) => {
    const active = same(text, value);
    return (
      <button
        key={text}
        type="button"
        disabled={disabled}
        aria-pressed={active}
        onClick={() => onPick(active ? "" : text)}
        className={cn(
          "inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full border px-3 py-1.5 text-left text-[13px] leading-tight transition-colors md:min-h-8",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-600 disabled:opacity-60",
          active
            ? "border-cyan-700 bg-cyan-700 text-white"
            : "hover:bg-muted",
        )}
      >
        {isLast && <History className="size-3.5 shrink-0" aria-hidden />}
        <span className="min-w-0 break-words">
          {isLast && <span className="sr-only">La última vez: </span>}
          {text}
        </span>
      </button>
    );
  };
  if (!last && rest.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {last && chip(last, true)}
      {rest.map((o) => chip(o, false))}
    </div>
  );
}

// ─── Para cuántos: se toca la última persona ────────────────────────────────

const MIN_FIGURES = 4;
const MAX_FIGURES = 8;

function PrepPicker({
  value,
  onChange,
  stays,
  maxGuests,
  disabled,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
  stays: CleaningStays;
  maxGuests: number | null;
  disabled?: boolean;
}) {
  const target = prepTarget(stays);
  const fromBooking = target?.guests_count ?? null;
  const shown = value ?? fromBooking;
  // La capacidad de la ficha puede venir mal cargada (hay un depto «para 7180»).
  const capacity = Math.min(MAX_FIGURES, Math.max(MIN_FIGURES, maxGuests ?? MIN_FIGURES));
  const [expanded, setExpanded] = useState(false);
  const figures = Math.max(expanded ? MAX_FIGURES : capacity, Math.min(shown ?? 0, MAX_FIGURES));
  const overflow = (shown ?? 0) > MAX_FIGURES;
  // Texto propio: para escribir «11» se pasa por «1», que ya es una cantidad válida.
  const [typed, setTyped] = useState(() => (overflow ? String(shown) : ""));

  function commit(next: number | null) {
    // Lo mismo que dice la reserva no se guarda aparte: si la reserva cambia, la sigue.
    onChange(next === fromBooking ? null : next);
  }
  function pick(next: number | null) {
    setTyped("");
    commit(next);
  }

  const who = shortName(target?.guest_name ?? null);
  return (
    <div className="space-y-2">
      <div role="group" aria-label="Para cuántas personas" className="flex flex-wrap items-center gap-1.5">
        {Array.from({ length: figures }, (_, i) => {
          const n = i + 1;
          const filled = shown !== null && n <= shown;
          const checked = shown === n;
          return (
            <button
              key={n}
              type="button"
              aria-pressed={checked}
              aria-label={peopleLabel(n)}
              disabled={disabled}
              onClick={() => pick(n)}
              className={cn(
                "flex h-14 min-w-10 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl border transition-[background-color,border-color,color,transform] duration-150 active:scale-95 disabled:opacity-60 max-w-[3.75rem] sm:max-w-14",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-600 focus-visible:ring-offset-1",
                filled
                  ? "border-cyan-700 bg-cyan-700 text-white"
                  : "text-muted-foreground hover:bg-muted",
              )}
            >
              <UserRound className="size-5" strokeWidth={2.2} aria-hidden />
              <span className="text-xs font-semibold tabular-nums">{n}</span>
            </button>
          );
        })}
        {!expanded && capacity < MAX_FIGURES && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => setExpanded(true)}
            aria-label="Más personas"
            className="flex h-14 w-10 items-center justify-center rounded-xl border border-dashed text-muted-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-600"
          >
            <Plus className="size-4" aria-hidden />
          </button>
        )}
        {(expanded || capacity === MAX_FIGURES || overflow) && (
          <Input
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_PREP_GUESTS}
            disabled={disabled}
            aria-label="Otra cantidad de personas"
            placeholder="Otra"
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              const n = Math.trunc(Number(e.target.value));
              if (n >= 1 && n <= MAX_PREP_GUESTS) commit(n);
              else if (!e.target.value) commit(null);
            }}
            className="h-14 w-[4.5rem] rounded-xl text-center"
          />
        )}
      </div>
      <p className="text-xs leading-snug text-muted-foreground">
        {value !== null && fromBooking !== null ? (
          <>
            La reserva{who ? ` de ${who}` : ""} dice {fromBooking}.{" "}
            <button
              type="button"
              disabled={disabled}
              onClick={() => pick(null)}
              className="font-medium text-cyan-800 underline underline-offset-2 dark:text-cyan-300"
            >
              Usar lo que dice la reserva
            </button>
          </>
        ) : value !== null ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => pick(null)}
            className="font-medium text-cyan-800 underline underline-offset-2 dark:text-cyan-300"
          >
            Sacar la cantidad
          </button>
        ) : fromBooking !== null ? (
          `Es lo que dice la reserva${who ? ` de ${who}` : ""}. Tocá otra si va distinto.`
        ) : target ? (
          `${who ? `La reserva de ${who}` : "La reserva que entra"} no trajo cuántos son. Tocá hasta la última persona.`
        ) : (
          "No hay una reserva después. Si igual querés dejarlo armado, tocá para cuántos."
        )}
      </p>
    </div>
  );
}

// ─── El contacto ────────────────────────────────────────────────────────────

function ContactPicker({
  draft,
  set,
  stays,
  disabled,
}: {
  draft: BriefDraft;
  set: (patch: Partial<BriefDraft>) => void;
  stays: CleaningStays;
  disabled?: boolean;
}) {
  const ids = useId();
  const people = (
    [
      ["sale", stays.leaving],
      ["sigue", stays.staying],
      ["entra", stays.arriving],
    ] as const
  ).filter((p): p is readonly [(typeof p)[0], BriefStay] => p[1] !== null);
  const selectedId = typeof draft.contact === "object" ? draft.contact.bookingId : null;
  const selected = people.find(([, s]) => s.booking_id === selectedId)?.[1] ?? null;

  const option = (
    key: string,
    active: boolean,
    title: string,
    detail: string | null,
    onClick: () => void,
  ) => (
    <button
      key={key}
      type="button"
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex min-h-12 w-full items-center gap-3 px-3 py-2 text-left transition-colors disabled:opacity-60",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-600",
        active ? "bg-cyan-50 dark:bg-cyan-950/60" : "hover:bg-muted/60",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-full border",
          active
            ? "border-cyan-700 bg-cyan-700 text-white"
            : "border-muted-foreground/40",
        )}
      >
        {active && <Check className="size-3" strokeWidth={3} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{title}</span>
        {detail && <span className="block truncate text-xs tabular-nums text-muted-foreground">{detail}</span>}
      </span>
    </button>
  );

  return (
    <div className="space-y-2.5">
      <div
        role="group"
        aria-label="Contacto para quien limpia"
        className="divide-y overflow-hidden rounded-xl border"
      >
        {people.map(([who, stay]) =>
          option(
            stay.booking_id,
            selectedId === stay.booking_id,
            `${stay.guest_name ?? "Huésped sin nombre"} (${contactWhoLabel(who)})`,
            stay.phone ?? "Sin teléfono cargado",
            () => set({ contact: { bookingId: stay.booking_id }, contactPhone: "", contactName: "" }),
          ),
        )}
        {option("otro", draft.contact === "otro", "Otra persona", "Portería, una vecina, el propietario", () =>
          set({ contact: "otro", contactPhone: draft.contact === "otro" ? draft.contactPhone : "" }),
        )}
        {option("ninguno", draft.contact === "ninguno", "Nadie, que nos escriba a nosotros", null, () =>
          set({ contact: "ninguno", contactPhone: "", contactName: "" }),
        )}
      </div>

      {selected && !selected.phone && (
        <div className="space-y-1.5">
          <label htmlFor={`${ids}-phone`} className="text-sm font-medium">
            Teléfono de {shortName(selected.guest_name) ?? "quien se aloja"}
          </label>
          <Input
            id={`${ids}-phone`}
            type="tel"
            inputMode="tel"
            value={draft.contactPhone}
            maxLength={40}
            disabled={disabled}
            onChange={(e) => set({ contactPhone: e.target.value })}
            placeholder="351 555 1234"
          />
          {selected.guest_name && (
            <p className="text-xs text-muted-foreground">Queda guardado también en su ficha de huésped.</p>
          )}
        </div>
      )}

      {draft.contact === "otro" && (
        <div className="grid grid-cols-2 gap-2">
          <Input
            aria-label="Nombre del contacto"
            value={draft.contactName}
            maxLength={80}
            disabled={disabled}
            onChange={(e) => set({ contactName: e.target.value })}
            placeholder="Nombre"
          />
          <Input
            aria-label="Teléfono del contacto"
            type="tel"
            inputMode="tel"
            value={draft.contactPhone}
            maxLength={40}
            disabled={disabled}
            onChange={(e) => set({ contactPhone: e.target.value })}
            placeholder="Teléfono"
          />
        </div>
      )}
    </div>
  );
}
