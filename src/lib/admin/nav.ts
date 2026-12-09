/**
 * Navegación interna de Administración. El menú tiene UNA entrada para todo el
 * módulo; adentro, dos niveles (dic-2026, pedido del dueño: «anidá más las
 * pestañas»): arriba los grupos (Resumen · Finanzas · Gastos · Cuentas ·
 * Facturación · Ajustes) y, en el grupo abierto, sus pestañas. Las URLs de
 * antes no cambian: el grupo se deduce de la ruta. Puro, para poder probar qué
 * pestaña queda activa.
 */

export const ADMIN_BASE = "/dashboard/administracion";
export const FINANCE_BASE = `${ADMIN_BASE}/finanzas`;

export type AdminSectionKey =
  | "resumen"
  | "resultados"
  | "fijos"
  | "sueldos"
  | "gastos"
  | "etiquetas"
  | "comprobantes"
  | "cuentas"
  | "conciliacion"
  | "facturacion"
  | "ajustes";

export type AdminGroupKey = "resumen" | "finanzas" | "gastos" | "cuentas" | "facturacion" | "ajustes";

export interface AdminSection {
  key: AdminSectionKey;
  label: string;
  href: string;
  group: AdminGroupKey;
  /** Sólo el administrador (certificados, conexiones, titulares). */
  adminOnly?: boolean;
}

export const ADMIN_SECTIONS: readonly AdminSection[] = [
  { key: "resumen", label: "Resumen", href: ADMIN_BASE, group: "resumen" },
  { key: "resultados", label: "Resultados", href: FINANCE_BASE, group: "finanzas" },
  { key: "fijos", label: "Gastos fijos", href: `${FINANCE_BASE}/fijos`, group: "finanzas" },
  { key: "sueldos", label: "Sueldos", href: `${FINANCE_BASE}/sueldos`, group: "finanzas" },
  { key: "gastos", label: "Gastos", href: `${ADMIN_BASE}/gastos`, group: "gastos" },
  { key: "etiquetas", label: "Etiquetas", href: `${ADMIN_BASE}/etiquetas`, group: "gastos" },
  { key: "comprobantes", label: "Comprobantes", href: `${ADMIN_BASE}/comprobantes`, group: "gastos" },
  { key: "cuentas", label: "Cuentas", href: `${ADMIN_BASE}/cuentas`, group: "cuentas" },
  { key: "conciliacion", label: "Conciliación", href: `${ADMIN_BASE}/conciliacion`, group: "cuentas" },
  { key: "facturacion", label: "Facturación", href: `${ADMIN_BASE}/facturacion`, group: "facturacion" },
  { key: "ajustes", label: "Ajustes", href: `${ADMIN_BASE}/ajustes`, group: "ajustes" },
];

export interface AdminGroup {
  key: AdminGroupKey;
  label: string;
  /** Adonde lleva tocar el grupo: su primera pestaña. */
  href: string;
  tabs: readonly AdminSectionKey[];
  /** Sólo las personas con acceso a Finanzas (no un rol: ver admin_finance_members). */
  finance?: boolean;
}

export const ADMIN_GROUPS: readonly AdminGroup[] = [
  { key: "resumen", label: "Resumen", href: ADMIN_BASE, tabs: ["resumen"] },
  { key: "finanzas", label: "Finanzas", href: FINANCE_BASE, tabs: ["resultados", "fijos", "sueldos"], finance: true },
  { key: "gastos", label: "Gastos", href: `${ADMIN_BASE}/gastos`, tabs: ["gastos", "etiquetas", "comprobantes"] },
  { key: "cuentas", label: "Cuentas", href: `${ADMIN_BASE}/cuentas`, tabs: ["cuentas", "conciliacion"] },
  { key: "facturacion", label: "Facturación", href: `${ADMIN_BASE}/facturacion`, tabs: ["facturacion"] },
  { key: "ajustes", label: "Ajustes", href: `${ADMIN_BASE}/ajustes`, tabs: ["ajustes"] },
];

export function sectionByKey(key: AdminSectionKey): AdminSection {
  return ADMIN_SECTIONS.find((s) => s.key === key)!;
}

/** Los grupos que ve una persona (Finanzas sólo con acceso). */
export function visibleAdminGroups(opts: { finance: boolean }): AdminGroup[] {
  return ADMIN_GROUPS.filter((g) => !g.finance || opts.finance);
}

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

/** El grupo de una ruta del módulo. */
export function activeAdminGroup(pathname: string): AdminGroupKey | null {
  const key = activeAdminSection(pathname);
  return key ? sectionByKey(key).group : null;
}

/** Lo que pide atención en cada sección (contador en la pestaña). */
export interface AdminNavCounts {
  /** Comprobantes subidos esperando revisión. */
  comprobantes: number;
  /** Renglones de extracto sin conciliar. */
  conciliacion: number;
  /** Gastos del mes sin etiqueta. */
  gastos: number;
  /** Movimientos sobre los que Tex tiene una duda (migración 088). */
  dudas?: number;
  /** Gastos fijos y sueldos del mes que faltan pagar (sólo con acceso a Finanzas). */
  fijos?: number;
}

export const adminHref = {
  home: (month?: string) => (month ? `${ADMIN_BASE}?mes=${month}` : ADMIN_BASE),
  finance: (month?: string) => (month ? `${FINANCE_BASE}?mes=${month}` : FINANCE_BASE),
  fixed: (month?: string) => (month ? `${FINANCE_BASE}/fijos?mes=${month}` : `${FINANCE_BASE}/fijos`),
  salaries: (month?: string) => (month ? `${FINANCE_BASE}/sueldos?mes=${month}` : `${FINANCE_BASE}/sueldos`),
  labels: (params?: Record<string, string | undefined>) => withQuery(`${ADMIN_BASE}/etiquetas`, params),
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
