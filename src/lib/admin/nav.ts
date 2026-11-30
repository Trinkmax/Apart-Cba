/**
 * Navegación interna de Administración. El menú tiene UNA entrada para todo el
 * módulo; adentro, las secciones van en una barra de pestañas (mismo patrón
 * que Tradicionales). Puro, para poder probar qué pestaña queda activa.
 */

export const ADMIN_BASE = "/dashboard/administracion";

export type AdminSectionKey = "resumen" | "gastos" | "comprobantes" | "cuentas" | "conciliacion" | "facturacion" | "ajustes";

export interface AdminSection {
  key: AdminSectionKey;
  label: string;
  href: string;
  /** Sólo el administrador (certificados, conexiones, titulares). */
  adminOnly?: boolean;
}

export const ADMIN_SECTIONS: readonly AdminSection[] = [
  { key: "resumen", label: "Resumen", href: ADMIN_BASE },
  { key: "gastos", label: "Gastos", href: `${ADMIN_BASE}/gastos` },
  { key: "comprobantes", label: "Comprobantes", href: `${ADMIN_BASE}/comprobantes` },
  { key: "cuentas", label: "Cuentas", href: `${ADMIN_BASE}/cuentas` },
  { key: "conciliacion", label: "Conciliación", href: `${ADMIN_BASE}/conciliacion` },
  { key: "facturacion", label: "Facturación", href: `${ADMIN_BASE}/facturacion` },
  { key: "ajustes", label: "Ajustes", href: `${ADMIN_BASE}/ajustes` },
];

/** Pestaña activa para una ruta (las fichas marcan su sección). Fuera del módulo, null. */
export function activeAdminSection(pathname: string): AdminSectionKey | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (path === ADMIN_BASE) return "resumen";
  if (!path.startsWith(`${ADMIN_BASE}/`)) return null;
  let best: AdminSection | null = null;
  for (const s of ADMIN_SECTIONS) {
    if (s.key === "resumen") continue;
    if ((path === s.href || path.startsWith(`${s.href}/`)) && (!best || s.href.length > best.href.length)) best = s;
  }
  return best?.key ?? null;
}

/** Lo que pide atención en cada sección (contador en la pestaña). */
export interface AdminNavCounts {
  /** Comprobantes subidos esperando revisión. */
  comprobantes: number;
  /** Renglones de extracto sin conciliar. */
  conciliacion: number;
  /** Gastos del mes sin rubro. */
  gastos: number;
}

export const adminHref = {
  home: (month?: string) => (month ? `${ADMIN_BASE}?mes=${month}` : ADMIN_BASE),
  expenses: (params?: Record<string, string | undefined>) => withQuery(`${ADMIN_BASE}/gastos`, params),
  documents: (params?: Record<string, string | undefined>) => withQuery(`${ADMIN_BASE}/comprobantes`, params),
  document: (id: string) => `${ADMIN_BASE}/comprobantes?doc=${id}`,
  accounts: () => `${ADMIN_BASE}/cuentas`,
  reconcile: (accountId?: string) => (accountId ? `${ADMIN_BASE}/conciliacion/${accountId}` : `${ADMIN_BASE}/conciliacion`),
  invoicing: (params?: Record<string, string | undefined>) => withQuery(`${ADMIN_BASE}/facturacion`, params),
  settings: (tab?: string) => (tab ? `${ADMIN_BASE}/ajustes?tab=${tab}` : `${ADMIN_BASE}/ajustes`),
} as const;

function withQuery(base: string, params?: Record<string, string | undefined>): string {
  if (!params) return base;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${base}?${s}` : base;
}
