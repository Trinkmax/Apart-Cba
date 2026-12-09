"use client";

import { Suspense, use } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ArrowLeftRight,
  CalendarClock,
  FileStack,
  Landmark,
  LayoutGrid,
  LineChart,
  Lock,
  Receipt,
  ScrollText,
  Settings2,
  Tags,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  activeAdminGroup,
  activeAdminSection,
  ADMIN_GROUPS,
  sectionByKey,
  type AdminGroupKey,
  type AdminNavCounts,
  type AdminSectionKey,
} from "@/lib/admin/nav";
import { ADMIN_ACCENT } from "@/lib/admin/labels";

const GROUP_ICONS: Record<AdminGroupKey, LucideIcon> = {
  resumen: LayoutGrid,
  finanzas: LineChart,
  gastos: Receipt,
  cuentas: Landmark,
  facturacion: ScrollText,
  ajustes: Settings2,
};

const TAB_ICONS: Record<AdminSectionKey, LucideIcon> = {
  resumen: LayoutGrid,
  resultados: LineChart,
  fijos: CalendarClock,
  sueldos: Users,
  gastos: Receipt,
  etiquetas: Tags,
  comprobantes: FileStack,
  cuentas: Wallet,
  conciliacion: ArrowLeftRight,
  facturacion: ScrollText,
  ajustes: Settings2,
};

type Badge = { n: number; title: string };

const TAB_BADGE: Partial<Record<AdminSectionKey, (c: AdminNavCounts) => Badge>> = {
  comprobantes: (c) => ({ n: c.comprobantes, title: `${c.comprobantes} para revisar` }),
  conciliacion: (c) => ({ n: c.conciliacion, title: `${c.conciliacion} sin conciliar` }),
  gastos: (c) => ({ n: c.gastos, title: `${c.gastos} gastos del mes sin etiqueta` }),
  etiquetas: (c) => ({ n: c.dudas ?? 0, title: `Tex tiene ${c.dudas ?? 0} ${c.dudas === 1 ? "duda" : "dudas"}` }),
  fijos: (c) => ({ n: c.fijos ?? 0, title: `${c.fijos ?? 0} por pagar este mes` }),
};

/** El contador de un grupo: la suma de los de sus pestañas (así se ve sin abrirlo). */
function groupBadge(group: AdminGroupKey, c: AdminNavCounts): Badge | null {
  const g = ADMIN_GROUPS.find((x) => x.key === group);
  if (!g) return null;
  let n = 0;
  const parts: string[] = [];
  for (const t of g.tabs) {
    const b = TAB_BADGE[t]?.(c);
    if (b && b.n > 0) {
      n += b.n;
      parts.push(b.title);
    }
  }
  return n > 0 ? { n, title: parts.join(" · ") } : null;
}

function Pill({ badge }: { badge: Badge | null | undefined }) {
  if (!badge || badge.n <= 0) return null;
  return (
    <span title={badge.title} className="ml-0.5 rounded-full bg-amber-500/15 px-1.5 text-[10.5px] font-semibold leading-[18px] text-amber-800 tabular-nums dark:text-amber-300">
      {badge.n > 99 ? "99+" : badge.n}
    </span>
  );
}

function GroupCount({ counts, group }: { counts: Promise<AdminNavCounts>; group: AdminGroupKey }) {
  return <Pill badge={groupBadge(group, use(counts))} />;
}

function TabCount({ counts, tab }: { counts: Promise<AdminNavCounts>; tab: AdminSectionKey }) {
  const c = use(counts);
  return <Pill badge={TAB_BADGE[tab]?.(c)} />;
}

/**
 * La navegación del módulo, en dos niveles (dic-2026): arriba los grupos y,
 * en el grupo abierto, sus pestañas en una píldora segmentada. Finanzas sólo
 * aparece para las personas con acceso (lo decide el servidor: `finance`).
 * Los contadores llegan por streaming: la barra se pinta ya.
 */
export function AdminNav({ counts, finance }: { counts: Promise<AdminNavCounts>; finance: boolean }) {
  const pathname = usePathname();
  const active = activeAdminSection(pathname);
  const activeGroup = activeAdminGroup(pathname);
  const groups = ADMIN_GROUPS.filter((g) => !g.finance || finance);
  const open = groups.find((g) => g.key === activeGroup);
  const tabs = open && open.tabs.length > 1 ? open.tabs : [];

  return (
    <nav aria-label="Secciones de Administración" className="sticky top-0 z-20 border-b bg-background/85 backdrop-blur supports-[backdrop-filter]:bg-background/70 max-md:top-[var(--chrome-top,0px)]">
      <ul className="page-x mx-auto flex max-w-[1600px] gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {groups.map((g) => {
          const Icon = GROUP_ICONS[g.key];
          const on = activeGroup === g.key;
          return (
            <li key={g.key} className="shrink-0">
              <Link
                href={g.href}
                aria-current={on ? "page" : undefined}
                className={cn("relative flex h-11 items-center gap-1.5 px-2.5 text-[13px] font-medium transition-colors sm:px-3", on ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
              >
                <Icon size={15} style={on ? { color: ADMIN_ACCENT } : undefined} />
                {g.label}
                {g.finance ? <Lock size={11} className="text-muted-foreground/70" aria-label="Sólo con acceso" /> : null}
                {!on ? (
                  <Suspense fallback={null}>
                    <GroupCount counts={counts} group={g.key} />
                  </Suspense>
                ) : null}
                {on ? <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full" style={{ backgroundColor: ADMIN_ACCENT }} /> : null}
              </Link>
            </li>
          );
        })}
      </ul>
      {tabs.length ? (
        <div className="page-x mx-auto max-w-[1600px] pb-2 pt-1">
          <ul className="inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full border bg-muted/60 p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {tabs.map((key) => {
              const s = sectionByKey(key);
              const Icon = TAB_ICONS[key];
              const on = active === key;
              return (
                <li key={key} className="shrink-0">
                  <Link
                    href={s.href}
                    aria-current={on ? "page" : undefined}
                    className={cn(
                      "flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-all",
                      on ? "bg-card text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08)] ring-1 ring-black/[0.04] dark:ring-white/10" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon size={13.5} style={on ? { color: ADMIN_ACCENT } : undefined} />
                    {s.label}
                    {TAB_BADGE[key] ? (
                      <Suspense fallback={null}>
                        <TabCount counts={counts} tab={key} />
                      </Suspense>
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </nav>
  );
}
