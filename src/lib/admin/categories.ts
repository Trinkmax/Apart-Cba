/**
 * Rubros de gasto: el catálogo con el que arranca una organización y cómo se
 * adivina el rubro de un gasto por su descripción. Puro.
 *
 * El catálogo sale de mirar lo que Apart CBA carga de verdad (lavandería,
 * blanquería, horas del equipo, ubers y fotocopias, alquiler de oficina,
 * marketing…): tiene que alcanzar para no dejar nada en «Otro» y no ser tan
 * largo que haya que pensar dónde va cada cosa.
 */
import type { AdminCategory, CategoryGroup, ExpenseCashCategory } from "./types";

export const CATEGORY_GROUPS: readonly CategoryGroup[] = [
  "operacion",
  "servicios",
  "personal",
  "impuestos",
  "comercial",
  "administracion",
  "financieros",
  "otros",
];

export const GROUP_META: Record<CategoryGroup, { label: string; hint: string; color: string; icon: string }> = {
  operacion: { label: "Operación", hint: "Lo que cuesta tener los deptos listos", color: "#0ea5e9", icon: "Wrench" },
  servicios: { label: "Servicios", hint: "Luz, gas, agua, internet, expensas", color: "#f59e0b", icon: "Zap" },
  personal: { label: "Equipo", hint: "Sueldos, horas, bonos y cargas", color: "#8b5cf6", icon: "Users" },
  impuestos: { label: "Impuestos", hint: "ARCA, Rentas y municipio", color: "#ef4444", icon: "Landmark" },
  comercial: { label: "Comercial", hint: "Publicidad y comisiones por vender", color: "#ec4899", icon: "Megaphone" },
  administracion: { label: "Administración", hint: "Oficina, sistemas, contador, seguros", color: "#14b8a6", icon: "Briefcase" },
  financieros: { label: "Financieros", hint: "Bancos, intereses y retiros de socios", color: "#64748b", icon: "Banknote" },
  otros: { label: "Otros", hint: "Lo que no entra en ningún lado", color: "#a1a1aa", icon: "Shapes" },
};

export const CASH_CATEGORY_LABEL: Record<ExpenseCashCategory, string> = {
  maintenance: "Mantenimiento",
  cleaning: "Limpieza",
  salary: "Sueldos",
  utilities: "Servicios",
  tax: "Impuestos",
  supplies: "Insumos",
  commission: "Comisión",
  other: "Otro",
};

/** Las categorías de Caja que cuentan como gasto del negocio (no transferencias ni liquidaciones). */
export const EXPENSE_CASH_CATEGORIES: readonly ExpenseCashCategory[] = [
  "maintenance",
  "cleaning",
  "salary",
  "utilities",
  "tax",
  "supplies",
  "commission",
  "other",
];

export type CategorySeed = {
  name: string;
  group_key: CategoryGroup;
  cash_category: ExpenseCashCategory;
  icon: string;
  keywords: string;
};

const S = (name: string, group_key: CategoryGroup, cash_category: ExpenseCashCategory, icon: string, keywords: string): CategorySeed => ({
  name,
  group_key,
  cash_category,
  icon,
  keywords,
});

export const DEFAULT_CATEGORIES: readonly CategorySeed[] = [
  // Operación
  S("Mantenimiento y arreglos", "operacion", "maintenance", "Wrench", "arreglo, reparacion, mantenimiento, plomero, plomeria, electricista, gasista, pintura, pintor, calefon, griferia, monocomando, cerradura, flexible, deposito de baño, toma de junta, tomado de junta, plafon, luminaria, termotanque, aire acondicionado, lavarropa, heladera, microondas, albañil, herrero, vidrio, persiana, colocacion"),
  S("Limpieza", "operacion", "cleaning", "Sparkles", "limpieza de depto, limpieza final, servicio de limpieza, mucama, limpieza profunda"),
  S("Lavandería", "operacion", "cleaning", "Shirt", "lavanderia, lavadero, lavado, lavado blanco, tintoreria"),
  S("Insumos de limpieza", "operacion", "supplies", "SprayCan", "insumos limpieza, insumos de limpieza, lavandina, detergente, desodorante, trapo, escoba, bolsas de residuo, productos de limpieza"),
  S("Blanquería y equipamiento", "operacion", "supplies", "BedDouble", "sabanas, sabana, toallas, toallon, almohada, almohadas, colchon, protector de colchon, sommier, acolchado, frazada, mantel, cortina, velador, veladores, vajilla, olla, sarten, cubiertos, pava, cafetera, microondas nuevo, televisor, mueble, silla, mesa"),
  S("Reposición para huéspedes", "operacion", "supplies", "Coffee", "amenities, cafe, te, azucar, papel higienico, jabon, shampoo, reposicion, agua mineral, bienvenida"),
  S("Fumigación y desinfección", "operacion", "maintenance", "Bug", "fumigacion, desinfeccion, cucarachas, plagas, desratizacion"),
  S("Llaves y cerrajería", "operacion", "supplies", "KeyRound", "copia llave, copia llaves, copia de llave, llaves, cerrajero, cerrajeria, candado"),
  S("Movilidad y trámites", "operacion", "other", "Car", "uber, ubers, taxi, cabify, remis, nafta, combustible, estacionamiento, peaje, fotocopias, fotocopia, cadeteria, envio, correo"),
  // Servicios
  S("Luz", "servicios", "utilities", "Zap", "epec, luz, electricidad, energia electrica, edesur, edenor"),
  S("Gas", "servicios", "utilities", "Flame", "ecogas, gas natural, gas, garrafa, metrogas"),
  S("Agua", "servicios", "utilities", "Droplets", "aguas cordobesas, agua corriente, cooperativa de agua, aysa"),
  S("Internet y cable", "servicios", "utilities", "Wifi", "wifi, internet, fibertel, personal flow, flow, telecentro, claro hogar, movistar fibra, cablevision, directv"),
  S("Expensas", "servicios", "utilities", "Building2", "expensas, expensa, consorcio, administracion del edificio"),
  S("Telefonía", "servicios", "utilities", "Smartphone", "celular, linea, abono celular, personal movil, claro, movistar, tuenti"),
  // Equipo
  S("Sueldos", "personal", "salary", "Wallet", "sueldo, sueldos, salario, quincena, mensualidad, pago sueldo"),
  S("Horas y jornales", "personal", "salary", "Clock", "hs, horas, hs trabajadas, horas trabajadas, jornal, jornada, boletos"),
  S("Bonos y premios", "personal", "salary", "Gift", "bono, premio, aguinaldo, sac, gratificacion"),
  S("Cargas sociales", "personal", "tax", "ShieldCheck", "f931, cargas sociales, sindicato, obra social, art, aportes, contribuciones, uthgra"),
  // Impuestos
  S("Monotributo y autónomos", "impuestos", "tax", "Landmark", "monotributo, autonomos, autonomo"),
  S("IVA", "impuestos", "tax", "Percent", "iva, impuesto al valor agregado, ddjj iva"),
  S("Ingresos Brutos", "impuestos", "tax", "Landmark", "ingresos brutos, iibb, rentas, sircreb"),
  S("Ganancias", "impuestos", "tax", "Landmark", "ganancias, anticipo de ganancias, bienes personales"),
  S("Tasas e inmobiliario", "impuestos", "tax", "Building", "municipalidad, tasa municipal, comercio e industria, inmobiliario, impuesto inmobiliario, tasa"),
  // Comercial
  S("Publicidad y marketing", "comercial", "other", "Megaphone", "marketing, publicidad, meta ads, facebook ads, instagram, google ads, contenido, fotos, fotografo, community, redes, pauta"),
  S("Comisiones de plataformas", "comercial", "commission", "Globe", "comision airbnb, comision booking, airbnb, booking, service fee, comision plataforma"),
  S("Comisiones de cobro", "comercial", "commission", "CreditCard", "comision mercado pago, comision mp, comision tarjeta, posnet, arancel"),
  // Administración
  S("Alquiler de oficina", "administracion", "other", "Building2", "oficina, oficinas, alquiler oficina, alquiler de oficina, cowork"),
  S("Sistemas y software", "administracion", "other", "Laptop", "sistema, software, suscripcion, hosting, dominio, licencia, google workspace, canva, chatgpt"),
  S("Contador y honorarios", "administracion", "other", "Calculator", "contador, contadora, estudio contable, honorarios, abogado, abogada, escribano, escribania, gestor"),
  S("Librería y oficina", "administracion", "supplies", "Paperclip", "libreria, resma, impresora, toner, cartucho, papeleria"),
  S("Seguros", "administracion", "other", "Shield", "seguro, poliza, aseguradora"),
  // Financieros
  S("Gastos bancarios", "financieros", "commission", "Banknote", "mantenimiento de cuenta, comision bancaria, gastos bancarios, impuesto al cheque, debitos y creditos"),
  S("Intereses y préstamos", "financieros", "other", "TrendingDown", "interes, intereses, prestamo, cuota prestamo, financiacion"),
  S("Retiros de socios", "financieros", "other", "HandCoins", "retiro socio, retiro de socio, retiro socios, dividendos, adelanto socio"),
  // Otros
  S("Devoluciones y garantías", "otros", "other", "Undo2", "devolucion garantia, devolucion de garantia, devolucion deposito, reintegro, devolucion"),
  S("Varios", "otros", "other", "Shapes", ""),
];

function fold(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9ñ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function keywordList(keywords: string | null | undefined): string[] {
  return (keywords ?? "")
    .split(/[,;\n]/)
    .map(fold)
    .filter((k) => k.length >= 2);
}

export type CategorySuggestion = { categoryId: string; keyword: string; confidence: "alta" | "media" };

type CategoryLike = Pick<AdminCategory, "id" | "name" | "keywords" | "active" | "display_order">;

/**
 * El rubro que mejor explica una descripción. Una palabra clave cuenta sólo si
 * aparece entera (no «gas» adentro de «gastos»). Si aparecen varias: una frase
 * («aire acondicionado») le gana a una palabra suelta («limpieza»); entre
 * iguales gana la que está antes («Pago wifi oficina» es internet, no
 * alquiler), y si empatan, la más larga. null si ninguna aparece: mejor sin
 * rubro que con uno inventado.
 */
export function suggestCategory(description: string | null | undefined, categories: readonly CategoryLike[]): CategorySuggestion | null {
  const text = ` ${fold(description)} `;
  if (text.trim().length < 2) return null;
  type Hit = { categoryId: string; keyword: string; phrase: boolean; at: number; order: number };
  let best: Hit | null = null;
  for (const c of categories) {
    if (c.active === false) continue;
    const own = keywordList(c.keywords);
    // El nombre del rubro también lo delata, salvo en los comodín sin palabras clave («Varios»).
    const words = own.length > 0 ? [...own, fold(c.name)] : own;
    for (const k of words) {
      if (k.length < 2) continue;
      const at = text.indexOf(` ${k} `);
      if (at < 0) continue;
      const hit: Hit = { categoryId: c.id, keyword: k, phrase: k.includes(" "), at, order: c.display_order };
      const better =
        !best ||
        (hit.phrase !== best.phrase
          ? hit.phrase
          : hit.at !== best.at
            ? hit.at < best.at
            : hit.keyword.length !== best.keyword.length
              ? hit.keyword.length > best.keyword.length
              : hit.order < best.order);
      if (better) best = hit;
    }
  }
  if (!best) return null;
  return { categoryId: best.categoryId, keyword: best.keyword, confidence: best.phrase || best.keyword.length >= 6 ? "alta" : "media" };
}

/** Busca un rubro por nombre (como lo dice la persona o lo sugiere Tex): exacto, después por contenido. */
export function findCategoryByName<T extends { id: string; name: string; active?: boolean }>(name: string | null | undefined, categories: readonly T[]): T | null {
  const q = fold(name);
  if (!q) return null;
  const pool = categories.filter((c) => c.active !== false);
  const exact = pool.filter((c) => fold(c.name) === q);
  if (exact.length === 1) return exact[0];
  const partial = pool.filter((c) => fold(c.name).includes(q) || q.includes(fold(c.name)));
  return partial.length === 1 ? partial[0] : null;
}
