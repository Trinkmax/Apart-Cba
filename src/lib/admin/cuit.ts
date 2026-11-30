/**
 * CUIT / CUIL (11 dígitos con dígito verificador módulo 11). Puro.
 */

const WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];

/** Sólo los dígitos, si son exactamente 11. */
export function cleanCuit(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const digits = String(value).replace(/\D/g, "");
  return digits.length === 11 ? digits : null;
}

/** ¿El dígito verificador cierra? Un CUIT mal tipeado casi nunca lo pasa. */
export function isValidCuit(value: string | number | null | undefined): boolean {
  const cuit = cleanCuit(value);
  if (!cuit) return false;
  const sum = WEIGHTS.reduce((acc, w, i) => acc + w * Number(cuit[i]), 0);
  const mod = 11 - (sum % 11);
  const check = mod === 11 ? 0 : mod;
  // 10 no es un dígito: ese CUIT no existe (AFIP cambia el prefijo en esos casos).
  return check !== 10 && check === Number(cuit[10]);
}

/** "30-71234567-8". Si no son 11 dígitos, devuelve lo que vino. */
export function formatCuit(value: string | number | null | undefined): string {
  const cuit = cleanCuit(value);
  if (!cuit) return value === null || value === undefined ? "" : String(value);
  return `${cuit.slice(0, 2)}-${cuit.slice(2, 10)}-${cuit.slice(10)}`;
}

/** 30/33/34 = sociedades; 20/23/24/27 = personas. */
export function cuitKind(value: string | null | undefined): "sociedad" | "persona" | null {
  const cuit = cleanCuit(value);
  if (!cuit) return null;
  const prefix = cuit.slice(0, 2);
  if (prefix === "30" || prefix === "33" || prefix === "34") return "sociedad";
  if (prefix === "20" || prefix === "23" || prefix === "24" || prefix === "27") return "persona";
  return null;
}
