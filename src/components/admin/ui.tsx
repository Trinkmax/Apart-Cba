import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowRight, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { money as formatAmount } from "@/lib/tex/format";
import { ADMIN_ACCENT, type Meta } from "@/lib/admin/labels";

/**
 * Kit visual de Administración. Server-safe (sin estado). Mismo lenguaje que
 * el resto del panel (números tabulares, verde = entra, rosa = sale, ámbar =
 * atención) con un acento propio, índigo, para saber en qué módulo estás.
 */

export { ADMIN_ACCENT };

/**
 * Un importe con su moneda a la vista: «$ 50.000», «US$ 1.250,50». En una
 * pantalla donde conviven pesos y dólares, «$1,200.00» para dólares se lee como
 * pesos: acá el dólar SIEMPRE dice US$. Sin «,00» cuando no hay centavos.
 */
export function money(amount: number | null | undefined, currency = "ARS"): string {
  return formatAmount(amount ?? 0, currency);
}

export function Money({ amount, currency = "ARS", className, sign }: { amount: number | null | undefined; currency?: string; className?: string; sign?: "in" | "out" }) {
  const text = money(Math.abs(amount ?? 0), currency);
  return <span className={cn("tabular-nums whitespace-nowrap", className)}>{sign === "out" ? `− ${text}` : sign === "in" ? `+ ${text}` : text}</span>;
}

export function MetaBadge({ meta, className, dot = true }: { meta: Meta; className?: string; dot?: boolean }) {
  return (
    <span
      className={cn("inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-full border px-2 text-[11px] font-medium", className)}
      style={{ color: meta.color, backgroundColor: `${meta.color}14`, borderColor: `${meta.color}33` }}
      title={meta.description}
    >
      {dot ? <span className="size-1.5 rounded-full" style={{ backgroundColor: meta.color }} /> : null}
      {meta.label}
    </span>
  );
}

export function AdminHeader({ icon: Icon, title, subtitle, actions }: { icon?: LucideIcon; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight sm:text-2xl">
          {Icon ? <Icon className="size-5 shrink-0" style={{ color: ADMIN_ACCENT }} /> : null}
          <span className="truncate">{title}</span>
        </h1>
        {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground sm:mt-1 sm:text-sm">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function Panel({ title, hint, action, children, className, bodyClassName }: { title?: ReactNode; hint?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string }) {
  return (
    <section className={cn("rounded-2xl border bg-card", className)}>
      {title || action ? (
        <header className="flex items-center justify-between gap-3 px-4 pt-3.5 sm:px-5 sm:pt-4">
          <div className="min-w-0">
            {title ? <h2 className="text-[13px] font-semibold tracking-tight">{title}</h2> : null}
            {hint ? <p className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">{hint}</p> : null}
          </div>
          {action}
        </header>
      ) : null}
      <div className={cn("p-4 sm:p-5", (title || action) && "pt-3 sm:pt-3.5", bodyClassName)}>{children}</div>
    </section>
  );
}

export function MoreLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground">
      {children} <ArrowRight size={13} />
    </Link>
  );
}

export function EmptyNote({ icon: Icon, title, children, action, className }: { icon?: LucideIcon; title: string; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center gap-3 rounded-2xl border border-dashed px-6 py-10 text-center", className)}>
      {Icon ? (
        <div className="flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Icon size={20} />
        </div>
      ) : null}
      <div>
        <p className="text-[15px] font-semibold">{title}</p>
        {children ? <div className="mx-auto mt-1 max-w-md text-[13px] leading-relaxed text-muted-foreground">{children}</div> : null}
      </div>
      {action}
    </div>
  );
}

/** Barra horizontal con su etiqueta y su importe: se lee sin depender del color. */
export function BarRow({ label, value, share, color, hint, href }: { label: ReactNode; value: ReactNode; share: number; color: string; hint?: ReactNode; href?: string }) {
  const body = (
    <div className="group">
      <div className="flex items-baseline justify-between gap-3 text-[13px]">
        <span className="flex min-w-0 items-center gap-2 truncate">
          <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
          <span className="truncate font-medium">{label}</span>
          {hint ? <span className="hidden shrink-0 text-[11.5px] text-muted-foreground sm:inline">{hint}</span> : null}
        </span>
        <span className="shrink-0 tabular-nums">{value}</span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${Math.max(share > 0 ? 2 : 0, Math.min(100, share))}%`, backgroundColor: color }} />
      </div>
    </div>
  );
  return href ? (
    <Link href={href} className="block rounded-lg px-1 py-1 transition-colors hover:bg-muted/50">
      {body}
    </Link>
  ) : (
    <div className="px-1 py-1">{body}</div>
  );
}

/** Variación contra el período anterior. En gastos, subir es malo: por eso el color lo decide quien llama. */
export function Delta({ pct, goodWhenDown = true, suffix = "que el mes pasado" }: { pct: number | null; goodWhenDown?: boolean; suffix?: string }) {
  if (pct === null) return <span className="text-[12px] text-muted-foreground">Sin mes anterior para comparar</span>;
  if (Math.abs(pct) < 0.5) return <span className="text-[12px] text-muted-foreground">Igual {suffix}</span>;
  const down = pct < 0;
  const good = down === goodWhenDown;
  return (
    <span className={cn("text-[12px] font-medium", good ? "text-emerald-700 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>
      {down ? "↓" : "↑"} {Math.abs(pct).toLocaleString("es-AR", { maximumFractionDigits: 1 })} % <span className="font-normal text-muted-foreground">{down ? "menos" : "más"} {suffix}</span>
    </span>
  );
}
