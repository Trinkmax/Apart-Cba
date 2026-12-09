"use client";

import * as React from "react";

/**
 * ¿La persona ve Finanzas? (migración 088: por persona, no por rol). Lo
 * resuelve el servidor en el layout; lo leen la barra, el sidebar, ⌘K y Tex
 * para mostrar o no «Finanzas». Sin proveedor, false: nunca abre de más.
 */
const FinanceAccessContext = React.createContext(false);

export function FinanceAccessProvider({ value, children }: { value: boolean; children: React.ReactNode }) {
  return <FinanceAccessContext.Provider value={value}>{children}</FinanceAccessContext.Provider>;
}

export function useFinanceAccess(): boolean {
  return React.useContext(FinanceAccessContext);
}
