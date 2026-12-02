"use client";

/**
 * La nota para limpieza, para leer. La misma ficha la ve quien limpia en el
 * celular y la administración en el tablero (cambia la voz: «te las da el
 * huésped» / «las recibe Luz»).
 *
 * Contesta en orden lo que hay que saber antes de ir: cuánto tiempo hay, para
 * cuántos, cómo se entra, a quién llamar y qué más.
 */

import {
  CheckCheck,
  Eye,
  KeyRound,
  MessageCircle,
  Phone,
  StickyNote,
  UserRound,
  UserRoundX,
  Users,
} from "lucide-react";
import {
  afterColon,
  arrivalEnd,
  briefHasSummary,
  briefReceipt,
  cleaningWindow,
  contactTel,
  contactWhatsapp,
  contactWhoLabel,
  departureEnd,
  keysPickupText,
  keysSummary,
  prepShort,
  prepText,
  type BriefFields,
  type BriefVoice,
  type CleaningBrief,
  type CleaningStays,
  type RouteEnd,
} from "@/lib/cleaning/brief";
import { formatDayRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { CleaningTask } from "@/lib/types/database";

// ─── El recorrido: sale → tiempo → entra ────────────────────────────────────

/** Uno sale, otro entra, y en el medio el tiempo que hay para dejarlo listo. */
export function StayRoute({
  stays,
  date,
  today,
  className,
}: {
  stays: CleaningStays;
  date: string;
  today: string;
  className?: string;
}) {
  const from = departureEnd(stays, date, today);
  const to = arrivalEnd(stays, today);
  const window = cleaningWindow(stays);
  return (
    <div className={cn("flex items-start gap-2.5", className)}>
      <End end={from} className={to ? "max-w-[46%]" : undefined} />
      {to && (
        <>
          <div className="relative mt-[9px] flex min-w-14 flex-1 items-center justify-center" aria-hidden={!window}>
            <span className="absolute inset-x-0 top-1/2 border-t border-dashed border-foreground/25" />
            {window && (
              <span
                className={cn(
                  "relative -my-2 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums",
                  window.tight
                    ? "bg-amber-400 text-amber-950"
                    : "bg-cyan-100 text-cyan-900 dark:bg-cyan-950 dark:text-cyan-200",
                )}
              >
                <span className="sr-only">Tiempo para dejarlo listo: </span>
                {window.label}
              </span>
            )}
          </div>
          <End end={to} className="max-w-[48%] text-right" />
        </>
      )}
    </div>
  );
}

function End({ end, className }: { end: RouteEnd; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <p className="text-sm font-semibold leading-snug">{end.title}</p>
      {end.detail && (
        <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
          {/* Si no entra, corta entre datos («María González / 2 noches»), no en el medio de uno. */}
          {end.detail.split(" · ").map((part, i) => (
            <span key={part} className="inline-block">
              {i > 0 && <span aria-hidden>&nbsp;·&nbsp;</span>}
              {part}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

// ─── Para cuántos ───────────────────────────────────────────────────────────

const MAX_FIGURES = 6;

/** Una figura por persona: se cuenta de un vistazo, sin leer. */
export function PeopleFigures({ count, className }: { count: number; className?: string }) {
  const figures = Math.min(count, MAX_FIGURES);
  return (
    <span className={cn("inline-flex items-center text-cyan-700 dark:text-cyan-300", className)} aria-hidden>
      {Array.from({ length: figures }, (_, i) => (
        <UserRound key={i} className="-ml-1 size-[18px] first:ml-0" strokeWidth={2.4} />
      ))}
      {count > MAX_FIGURES && <span className="ml-1 text-sm font-semibold">+{count - MAX_FIGURES}</span>}
    </span>
  );
}

// ─── La ficha ───────────────────────────────────────────────────────────────

export function CleaningBriefView({
  brief,
  date,
  today,
  voice,
  className,
}: {
  brief: CleaningBrief;
  date: string;
  today: string;
  voice: BriefVoice;
  className?: string;
}) {
  const { prep, keys, contact, note } = brief;
  const office = voice.to === "oficina";
  const someoneAfter = Boolean(brief.stays.staying ?? brief.stays.arriving);

  return (
    <div className={cn("space-y-3.5", className)}>
      <StayRoute stays={brief.stays} date={date} today={today} />

      {note && (
        <p className="flex gap-2.5 rounded-lg bg-amber-100/80 px-3 py-2.5 text-[15px] leading-snug text-amber-950 dark:bg-amber-400/15 dark:text-amber-100">
          <StickyNote className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden />
          <span className="min-w-0 whitespace-pre-wrap break-words">{note}</span>
        </p>
      )}

      {(someoneAfter || prep.count || keys || contact) && (
        <dl className="space-y-3">
          {prep.count ? (
            <Row icon={Users} label="Para cuántos">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="text-[15px] font-semibold">{prepText(brief)}</span>
                <PeopleFigures count={prep.count} />
              </span>
              {office && prep.outdated && (
                <Hint warn>
                  {prep.origin === "nota"
                    ? "Cambió quién entra desde que se cargó. Confirmá para cuántos."
                    : "Cambió quién entra: se usa lo que dice la reserva nueva."}
                </Hint>
              )}
              {office && !prep.outdated && prep.bookingSays && (
                <Hint>La reserva dice {prep.bookingSays}.</Hint>
              )}
            </Row>
          ) : someoneAfter ? (
            <Row icon={Users} label="Para cuántos">
              <span className="text-sm text-muted-foreground">
                {office ? "Falta decir para cuántos." : "Todavía no está confirmado para cuántos."}
              </span>
            </Row>
          ) : null}

          {keys && (
            <Row icon={KeyRound} label="Llaves">
              {keys.pickup && (
                <span className="block text-[15px] leading-snug">
                  <span className="font-semibold">{keysPickupText(keys.pickup, voice)}</span>
                  {keys.detail && <span className="break-words">: {afterColon(keys.detail)}</span>}
                </span>
              )}
              {keys.dropoff && (
                <span className="mt-0.5 block text-[15px] leading-snug">
                  <span className="text-muted-foreground">
                    Al terminar, {office ? "las deja " : "dejalas "}
                  </span>
                  <span className="break-words">{afterColon(keys.dropoff)}</span>
                </span>
              )}
            </Row>
          )}

          {contact && (
            <Row icon={Phone} label="Contacto">
              <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <span className="min-w-0 text-[15px] leading-snug">
                  <span className="block break-words font-semibold">
                    {contact.name ?? "Huésped"}
                    {contactWhoLabel(contact.who) && (
                      <span className="font-normal text-muted-foreground"> · {contactWhoLabel(contact.who)}</span>
                    )}
                  </span>
                  <span className="block text-sm tabular-nums text-muted-foreground">{contact.phone}</span>
                </span>
                <ContactActions name={contact.name} phone={contact.phone} />
              </span>
            </Row>
          )}
        </dl>
      )}
    </div>
  );
}

function Row({
  icon: Icon,
  label,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex gap-2.5">
      <dt className="shrink-0">
        <span className="sr-only">{label}</span>
        <Icon className="mt-[3px] size-4 text-muted-foreground" aria-hidden />
      </dt>
      <dd className="min-w-0 flex-1">{children}</dd>
    </div>
  );
}

function Hint({ children, warn = false }: { children: React.ReactNode; warn?: boolean }) {
  return (
    <span
      className={cn(
        "mt-0.5 block text-xs leading-snug",
        warn ? "font-medium text-amber-800 dark:text-amber-300" : "text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

const ACTION =
  "inline-flex h-11 items-center justify-center gap-1.5 rounded-xl px-3.5 text-sm font-semibold transition-transform active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 md:h-9 md:rounded-lg md:px-3";

export function ContactActions({ name, phone }: { name: string | null; phone: string }) {
  const whatsapp = contactWhatsapp(phone);
  const who = name ?? "el huésped";
  return (
    <span className="flex shrink-0 gap-2">
      <a
        href={contactTel(phone)}
        aria-label={`Llamar a ${who}`}
        className={cn(ACTION, "border bg-background hover:bg-muted focus-visible:ring-ring")}
      >
        <Phone className="size-4" aria-hidden /> Llamar
      </a>
      {whatsapp && (
        <a
          href={`https://wa.me/${whatsapp}`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Escribirle a ${who} por WhatsApp`}
          className={cn(ACTION, "bg-[#1f7a45] text-white hover:bg-[#1a6a3b] focus-visible:ring-[#1f7a45]")}
        >
          <MessageCircle className="size-4" aria-hidden /> WhatsApp
        </a>
      )}
    </span>
  );
}

// ─── ¿La vio? ───────────────────────────────────────────────────────────────

type ReceiptTask = BriefFields &
  Pick<CleaningTask, "assigned_to" | "brief_updated_at" | "brief_seen_at" | "brief_seen_by">;

/** Para la administración: si la nota le llegó a alguien. */
export function BriefReceiptLine({
  task,
  cleanerName,
  className,
}: {
  task: ReceiptTask;
  cleanerName: string | null;
  className?: string;
}) {
  const receipt = briefReceipt(task);
  if (receipt.state === "sin_nota") return null;
  const name = cleanerName ?? "Quien limpia";
  const base = "flex items-center gap-1.5 text-xs";
  if (receipt.state === "sin_asignar") {
    return (
      <p className={cn(base, "font-medium text-amber-800 dark:text-amber-300", className)}>
        <UserRoundX className="size-3.5 shrink-0" aria-hidden />
        Sin asignar: todavía no la ve nadie.
      </p>
    );
  }
  if (receipt.state === "vista") {
    return (
      <p className={cn(base, "text-cyan-800 dark:text-cyan-300", className)} suppressHydrationWarning>
        <CheckCheck className="size-3.5 shrink-0" aria-hidden />
        {name} la vio · {formatDayRelative(receipt.at).toLowerCase()}
      </p>
    );
  }
  return (
    <p className={cn(base, "text-muted-foreground", className)}>
      <Eye className="size-3.5 shrink-0" aria-hidden />
      {name} todavía no la vio.
    </p>
  );
}

// ─── En un renglón, para una tarjeta o una lista ────────────────────────────

export function CleaningBriefSummary({
  brief,
  today,
  voice,
  full = false,
  className,
}: {
  brief: CleaningBrief;
  today: string;
  voice: BriefVoice;
  /** Sin recortar a dos renglones: para quien la tiene que cumplir. */
  full?: boolean;
  className?: string;
}) {
  const { prep, keys, contact, note, stays } = brief;
  if (!briefHasSummary(brief)) return null;
  const arrival = stays.arriving ? arrivalEnd(stays, today) : null;
  return (
    <div className={cn("space-y-1 text-xs leading-snug", className)}>
      {(arrival || prep.count) && (
        <p className="flex items-center gap-1.5">
          <Users className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 truncate">
            {prep.count && <span className="font-semibold">{prepShort(prep)}</span>}
            {prep.count && arrival && " · "}
            {arrival && <span className="text-muted-foreground">{arrival.title}</span>}
          </span>
        </p>
      )}
      {keys && (
        <p className="flex gap-1.5">
          <KeyRound className="mt-px size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className={cn("min-w-0 break-words", !full && "line-clamp-2")}>
            {keysSummary(keys, voice)}
          </span>
        </p>
      )}
      {contact && (
        <p className="flex gap-1.5">
          <Phone className="mt-px size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 truncate">Contacto: {contact.name ?? contact.phone}</span>
        </p>
      )}
      {note && (
        <p className="flex gap-1.5">
          <StickyNote className="mt-px size-3.5 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden />
          <span className={cn("min-w-0 whitespace-pre-wrap break-words", !full && "line-clamp-2")}>{note}</span>
        </p>
      )}
    </div>
  );
}
