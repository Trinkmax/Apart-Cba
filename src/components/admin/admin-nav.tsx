"use client";

import { Suspense, use } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeftRight, FileStack, Landmark, LayoutGrid, Receipt, ScrollText, Settings2, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { activeAdminSection, ADMIN_SECTIONS, type AdminNavCounts, type AdminSectionKey } from "@/lib/admin/nav";
import { ADMIN_ACCENT } from "@/lib/admin/labels";

const ICONS: Record<AdminSectionKey, LucideIcon> = {
  resumen: LayoutGrid,
  gastos: Receipt,
  comprobantes: FileStack,
  cuentas: Landmark,
  conciliacion: ArrowLeftRight,
  facturacion: ScrollText,
  ajustes: Settings2,
};

const BADGE: Partial<Record<AdminSectionKey, (c: AdminNavCounts) => { n: number; title: string }>> = {
  comprobantes: (c) => ({ n: c.comprobantes, title: `${c.comprobantes} para revisar` }),
  conciliacion: (c) => ({ n: c.conciliacion, title: `${c.conciliacion} sin conciliar` }),
  gastos: (c) => ({ n: c.gastos, title: `${c.gastos} gastos del mes sin rubro` }),
};

function Count({ counts, section }: { counts: Promise<AdminNavCounts>; section: AdminSectionKey }) {
  const c = use(counts);
  const b = BADGE[section]?.(c);
  if (!b || b.n <= 0) return null;
  return (
    <span title={b.title} className="ml-0.5 rounded-full bg-amber-500/15 px-1.5 text-[10.5px] font-semibold leading-[18px] text-amber-800 tabular-nums dark:text-amber-300">
      {b.n > 99 ? "99+" : b.n}
    </span>
  );
}

/**
 * La barra de pestañas del módulo. El menú tiene una sola entrada
 * («Administración»); adentro se recorren las secciones. Los contadores
 * llegan por streaming: la barra se pinta ya y los números aparecen después.
 */
export function AdminNav({ counts }: { counts: Promise<AdminNavCounts> }) {
  const pathname = usePathname();
  const active = activeAdminSection(pathname);
  return (
    <nav aria-label="Secciones de Administración" className="sticky top-0 z-20 border-b bg-background/85 backdrop-blur supports-[backdrop-filter]:bg-background/70 max-md:top-[var(--chrome-top,0px)]">
      <ul className="page-x mx-auto flex max-w-[1600px] gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {ADMIN_SECTIONS.map((s) => {
          const Icon = ICONS[s.key];
          const on = active === s.key;
          return (
            <li key={s.key} className="shrink-0">
              <Link
                href={s.href}
                aria-current={on ? "page" : undefined}
                className={cn(
                  "relative flex h-11 items-center gap-1.5 px-2.5 text-[13px] font-medium transition-colors sm:px-3",
                  on ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon size={15} style={on ? { color: ADMIN_ACCENT } : undefined} />
                {s.label}
                {BADGE[s.key] ? (
                  <Suspense fallback={null}>
                    <Count counts={counts} section={s.key} />
                  </Suspense>
                ) : null}
                {on ? <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full" style={{ backgroundColor: ADMIN_ACCENT }} /> : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
