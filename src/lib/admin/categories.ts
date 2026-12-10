/**
 * Etiquetas (en la 084 se llamaban «rubros»): el catálogo con el que arranca
 * una organización y cómo se adivina la etiqueta de un movimiento por su
 * descripción. Puro.
 *
 * El catálogo sale de mirar lo que Apart CBA carga de verdad (lavandería,
 * blanquería, horas del equipo, ubers y fotocopias, alquiler de oficina,
 * marketing, llaves, garantías devueltas…): tiene que alcanzar para no dejar
 * nada en «Varios» y no ser tan largo que haya que pensar dónde va cada cosa.
 *
 * Migración 088: cada etiqueta es de gasto o de ingreso, y dice cómo cuenta en
 * el resultado del mes (fija, variable o «no cuenta»: un retiro de socio o una
 * garantía devuelta mueven plata pero no son ganancia ni gasto). `hint` es la
 * línea que lee la persona en el selector y la que lee Tex al etiquetar.
 */
import type { AdminCategory, CategoryGroup, ExpenseCashCategory, LabelKind, LabelNature } from "./types";

/** Los grupos de las etiquetas de GASTO, en el orden en que se muestran. */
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

/** El grupo de las etiquetas de ingreso. */
export const INCOME_GROUP: CategoryGroup = "ingresos";

export const GROUP_META: Record<CategoryGroup, { label: string; hint: string; color: string; icon: string }> = {
  operacion: { label: "Operación", hint: "Lo que cuesta tener los deptos listos", color: "#0ea5e9", icon: "Wrench" },
  servicios: { label: "Servicios", hint: "Luz, gas, agua, internet, expensas", color: "#f59e0b", icon: "Zap" },
  personal: { label: "Equipo", hint: "Sueldos, horas, bonos y cargas", color: "#8b5cf6", icon: "Users" },
  impuestos: { label: "Impuestos", hint: "ARCA, Rentas y municipio", color: "#ef4444", icon: "Landmark" },
  comercial: { label: "Comercial", hint: "Publicidad y comisiones por vender", color: "#ec4899", icon: "Megaphone" },
  administracion: { label: "Administración", hint: "Oficina, sistemas, contador, seguros", color: "#14b8a6", icon: "Briefcase" },
  financieros: { label: "Financieros", hint: "Bancos, intereses y movimientos de socios", color: "#64748b", icon: "Banknote" },
  otros: { label: "Otros", hint: "Lo que no entra en ningún lado", color: "#a1a1aa", icon: "Shapes" },
  ingresos: { label: "Ingresos", hint: "Lo que entra aparte de las reservas", color: "#10b981", icon: "ArrowDownToLine" },
};

export const NATURE_META: Record<LabelNature, { label: string; short: string; hint: string; color: string }> = {
  fijo: { label: "Fijo", short: "Fijo", hint: "Se paga todos los meses, haya o no reservas", color: "#7c3aed" },
  variable: { label: "Variable", short: "Variable", hint: "Sube y baja con el trabajo del mes", color: "#0284c7" },
  fuera: { label: "No cuenta en el resultado", short: "No cuenta", hint: "Mueve plata pero no es ganancia ni gasto", color: "#94a3b8" },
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

/**
 * Las categorías de Caja de un INGRESO que se etiqueta: lo que entra a la
 * empresa aparte de los cobros de reservas (que son del huésped y van por la
 * liquidación), las transferencias, los ajustes y las cobranzas de
 * Tradicionales (que son del propietario).
 */
export const INCOME_CASH_CATEGORIES: readonly string[] = [
  "other",
  "cleaning",
  "utilities",
  "supplies",
  "maintenance",
  "commission",
  "salary",
  "tax",
  "extra_charge",
  "agency_fee",
  "refund",
];

export type CategorySeed = {
  name: string;
  group_key: CategoryGroup;
  cash_category: ExpenseCashCategory;
  icon: string;
  keywords: string;
  kind: LabelKind;
  nature: LabelNature;
  hint: string;
};

const G = (name: string, group_key: CategoryGroup, cash_category: ExpenseCashCategory, nature: LabelNature, icon: string, hint: string, keywords: string): CategorySeed => ({
  name,
  group_key,
  cash_category,
  icon,
  keywords,
  kind: "gasto",
  nature,
  hint,
});

const I = (name: string, nature: LabelNature, icon: string, hint: string, keywords: string): CategorySeed => ({
  name,
  group_key: "ingresos",
  cash_category: "other",
  icon,
  keywords,
  kind: "ingreso",
  nature,
  hint,
});

export const DEFAULT_CATEGORIES: readonly CategorySeed[] = [
  // Operación
  G("Mantenimiento y arreglos", "operacion", "maintenance", "variable", "Wrench", "Arreglos y mano de obra en los deptos: plomería, electricidad, gas, pintura, cerraduras, aires, electrodomésticos.", "arreglo, reparacion, mantenimiento, plomero, plomeria, electricista, gasista, pintura, pintor, calefon, calefactor, dicroica, dicroicas, griferia, monocomando, cerradura, flexible, deposito de baño, toma de junta, tomado de junta, plafon, luminaria, luminarias, termotanque, aire acondicionado, lavarropa, heladera, microondas, albañil, herrero, vidrio, persiana, colocacion, zocalo, zocalos, socalos, red antipalomas, techo, bastago, ducha, riel, focos, mano de obra, perdida de gas"),
  G("Limpieza", "operacion", "cleaning", "variable", "Sparkles", "Limpieza contratada como servicio (por depto o por empresa). Las horas del personal propio van en Horas y jornales.", "limpieza de depto, limpieza final, servicio de limpieza, mucama, limpieza profunda"),
  G("Lavandería", "operacion", "cleaning", "variable", "Shirt", "Lavado de sábanas y toallas.", "lavanderia, lavadero, lavado, lavado blanco, tintoreria"),
  G("Insumos de limpieza", "operacion", "supplies", "variable", "SprayCan", "Productos para limpiar los deptos: lavandina, detergente, insecticida, esponjas, bolsas.", "insumos limpieza, insumos de limpieza, lavandina, detergente, desodorante, trapo, escoba, bolsas de residuo, productos de limpieza, product de limpieza, dix, raid, esponjas, perfumina, insecticida"),
  G("Blanquería y equipamiento", "operacion", "supplies", "variable", "BedDouble", "Ropa de cama, toallas y cosas para equipar un depto: vajilla, cortinas, secador, alfombras.", "sabanas, sabana, toallas, toallon, toallones, almohada, almohadas, colchon, protector de colchon, sommier, acolchado, frazada, mantel, cortina, velador, veladores, vajilla, olla, sarten, cubiertos, pava, cafetera, televisor, mueble, silla, mesa, secador, secador de pelo, vasos, taza, tazas, plato, platos, alfombra, difusor, cesto, escurridor, seca platos, tendedero, pilas"),
  G("Reposición para huéspedes", "operacion", "supplies", "variable", "Coffee", "Lo que se deja para el huésped: café, té, papel higiénico, jabón, amenities.", "amenities, cafe, te, azucar, papel higienico, jabon, shampoo, reposicion, agua mineral, bienvenida"),
  G("Fumigación y desinfección", "operacion", "maintenance", "variable", "Bug", "Fumigaciones, desinfecciones y control de plagas.", "fumigacion, desinfeccion, cucarachas, plagas, desratizacion, alacranes"),
  G("Llaves y cerrajería", "operacion", "supplies", "variable", "KeyRound", "Copias de llaves, magnéticos, candados y envíos de llaves.", "copia llave, copia llaves, copia de llave, llaves, llave, cerrajero, cerrajeria, candado, magneticos, magnetico, envios de llave, envio de llave"),
  G("Movilidad y trámites", "operacion", "other", "variable", "Car", "Ubers, taxis, nafta, fotocopias, envíos y cadetería del día a día.", "uber, ubers, taxi, taxis, cabify, remis, nafta, combustible, estacionamiento, peaje, fotocopias, fotocopia, copias, cadeteria, envio, envios, correo"),
  // Servicios
  G("Luz", "servicios", "utilities", "fijo", "Zap", "Factura de luz (EPEC, Edenor…).", "epec, luz, electricidad, energia electrica, edesur, edenor"),
  G("Gas", "servicios", "utilities", "fijo", "Flame", "Factura de gas o garrafas.", "ecogas, gas natural, gas, garrafa, metrogas"),
  G("Agua", "servicios", "utilities", "fijo", "Droplets", "Factura de agua.", "aguas cordobesas, agua corriente, cooperativa de agua, aysa"),
  G("Internet y cable", "servicios", "utilities", "fijo", "Wifi", "Internet, wifi y cable (de la oficina o de los deptos).", "wifi, internet, fibertel, personal flow, flow, telecentro, claro hogar, movistar fibra, cablevision, directv, internet ofi, wifi oficina"),
  G("Expensas", "servicios", "utilities", "fijo", "Building2", "Expensas de un edificio.", "expensas, expensa, consorcio, administracion del edificio"),
  G("Telefonía", "servicios", "utilities", "fijo", "Smartphone", "Celulares y líneas.", "celular, linea, abono celular, personal movil, claro, movistar, tuenti"),
  // Equipo
  G("Sueldos", "personal", "salary", "fijo", "Wallet", "El sueldo mensual de alguien del equipo.", "sueldo, sueldos, salario, quincena, mensualidad, pago sueldo"),
  G("Horas y jornales", "personal", "salary", "variable", "Clock", "Pago por horas o por día: limpieza por horas, jornales, viáticos y boletos del personal.", "hs, horas, hs trabajadas, horas trabajadas, jornal, jornada, viaticos, boletos"),
  G("Bonos y premios", "personal", "salary", "variable", "Gift", "Bonos, premios y aguinaldo.", "bono, premio, aguinaldo, sac, gratificacion"),
  G("Cargas sociales", "personal", "tax", "fijo", "ShieldCheck", "F931, aportes, obra social, ART y sindicato.", "f931, cargas sociales, sindicato, obra social, art, aportes, contribuciones, uthgra"),
  G("Uniformes y equipo de trabajo", "personal", "supplies", "variable", "HardHat", "Uniformes y lo que usa el equipo para trabajar.", "uniformes, uniforme, ropa de trabajo"),
  // Impuestos
  G("Monotributo y autónomos", "impuestos", "tax", "fijo", "Landmark", "Cuota del monotributo o de autónomos.", "monotributo, autonomos, autonomo"),
  G("IVA", "impuestos", "tax", "variable", "Percent", "Pago o declaración de IVA.", "iva, impuesto al valor agregado, ddjj iva"),
  G("Ingresos Brutos", "impuestos", "tax", "variable", "Landmark", "Ingresos Brutos (Rentas) y retenciones como SIRCREB.", "ingresos brutos, iibb, rentas, sircreb"),
  G("Ganancias", "impuestos", "tax", "variable", "Landmark", "Ganancias y bienes personales.", "ganancias, anticipo de ganancias, bienes personales"),
  G("Tasas e inmobiliario", "impuestos", "tax", "fijo", "Building", "Tasas municipales e impuesto inmobiliario.", "municipalidad, tasa municipal, comercio e industria, inmobiliario, impuesto inmobiliario, tasa"),
  // Comercial
  G("Publicidad y marketing", "comercial", "other", "variable", "Megaphone", "Publicidad, redes, contenido, fotos y portales (Zonaprop, Meta Ads).", "marketing, publicidad, meta ads, facebook ads, instagram, google ads, contenido, fotos, fotografo, community, redes, pauta, zonaprop, argenprop, mercado libre inmuebles"),
  G("Comisiones por ventas", "comercial", "commission", "variable", "Handshake", "Comisión a una persona que trajo una reserva o un cliente.", "comision, comisión, referido, derivacion, comision por venta"),
  G("Comisiones de plataformas", "comercial", "commission", "variable", "Globe", "Lo que cobra Airbnb, Booking u otra plataforma cuando se paga aparte.", "comision airbnb, comision booking, airbnb, booking, service fee, comision plataforma"),
  G("Comisiones de cobro", "comercial", "commission", "variable", "CreditCard", "Lo que cobra Mercado Pago o la tarjeta por cada cobro.", "comision mercado pago, comision mp, comision tarjeta, posnet, arancel"),
  // Administración
  G("Alquiler de oficina", "administracion", "other", "fijo", "Building2", "El alquiler de la oficina o del local.", "oficina, oficinas, alquiler oficina, alquiler de oficina, cowork, local"),
  G("Sistemas y software", "administracion", "other", "fijo", "Laptop", "Sistemas, suscripciones, dominios y desarrollo.", "sistema, software, suscripcion, hosting, dominio, licencia, google workspace, canva, chatgpt, mensualidad sistema, sistema nuevo"),
  G("Contador y honorarios", "administracion", "other", "fijo", "Calculator", "Contador, abogado, escribano y gestores.", "contador, contadora, estudio contable, honorarios, contabilidad, abogado, abogada, escribano, escribania, gestor"),
  G("Librería y oficina", "administracion", "supplies", "variable", "Paperclip", "Librería, impresora y lo chico de la oficina.", "libreria, resma, impresora, toner, cartucho, papeleria, zapatilla oficina"),
  G("Seguros", "administracion", "other", "fijo", "Shield", "Pólizas de seguro.", "seguro, poliza, aseguradora"),
  // Financieros
  G("Gastos bancarios", "financieros", "commission", "variable", "Banknote", "Mantenimiento de cuenta, comisiones del banco e impuesto al cheque.", "mantenimiento de cuenta, comision bancaria, gastos bancarios, impuesto al cheque, debitos y creditos"),
  G("Intereses y préstamos", "financieros", "other", "variable", "TrendingDown", "Intereses y cuotas de un préstamo.", "interes, intereses, prestamo, cuota prestamo, financiacion"),
  G("Retiros de socios", "financieros", "other", "fuera", "HandCoins", "Lo que se llevan los socios de la ganancia. No es un gasto del negocio.", "retiro socio, retiro de socio, retiro socios, dividendos, adelanto socio"),
  G("Aportes y capital", "financieros", "other", "fuera", "PiggyBank", "Plata que se pone en la sociedad o se pasa a su cuenta como capital. No es un gasto.", "capital, capital sociedad, aporte de capital, aporte, integracion de capital"),
  // Otros
  G("Devoluciones y garantías", "otros", "other", "fuera", "Undo2", "Devolver una garantía, un depósito o plata que era de otro. No es un gasto del negocio.", "devolucion garantia, devolucion de garantia, devolucion deposito, deposito en garantia, devolucion de dinero, devolucion, garantia, reintegro"),
  G("Fondos a rendir", "otros", "other", "fuera", "Wallet", "Plata que se le da a alguien para gastos que después se cargan uno por uno (caja chica).", "caja chica, fondo, dinero para caja, para caja, a rendir, adelanto para gastos"),
  G("Varios", "otros", "other", "variable", "Shapes", "Lo que no entra en ninguna otra.", ""),
  // Ingresos (aparte de las reservas, que se cuentan por su liquidación)
  I("Limpieza cobrada", "variable", "Sparkles", "Lo que paga un huésped por la limpieza final o una limpieza extra.", "limpieza final, pago limpieza, limpieza"),
  I("Extras de huéspedes", "variable", "Car", "Cochera, días extra, luz u otros cargos que paga un huésped y quedan para la empresa.", "cochera, dia extra, late check out, acolchado, cobro extra, dinero a favor, luz"),
  I("Honorarios de alquileres", "variable", "FileSignature", "Honorarios de los alquileres tradicionales.", "honorarios, honorario, honorarios de administracion"),
  I("Comisiones cobradas", "variable", "Handshake", "Comisión que pagó otro por derivarle una reserva o un cliente.", "comision reserva, comision por derivacion, comision, derivacion"),
  I("Reintegros", "variable", "Undo2", "Plata que devuelve un proveedor o un propietario por algo que pagó la empresa.", "reintegro, reembolso, devolucion, reintegro pago"),
  I("Otros ingresos", "variable", "Plus", "Lo que entra y no es de otra etiqueta.", ""),
  I("Aportes y préstamos de socios", "fuera", "PiggyBank", "Plata que pone un socio o alguien del equipo de su bolsillo. No es ganancia.", "puso de su cuenta, de su cuenta personal, aporte, prestamo, se le debe"),
  I("Cambio de moneda", "fuera", "ArrowLeftRight", "Pesos que entran por vender dólares. No es ganancia.", "cambio de dolares, venta de dolares, cambio, dolares a pesos"),
  I("Garantías recibidas", "fuera", "ShieldCheck", "Un depósito en garantía que hay que devolver. No es ganancia.", "garantia, deposito en garantia, deposito"),
];

/** Lo que dice el catálogo de una etiqueta por su nombre (para completar las que se crearon antes de la 088). */
export function seedFor(name: string): CategorySeed | null {
  const k = fold(name);
  return DEFAULT_CATEGORIES.find((c) => fold(c.name) === k) ?? null;
}

/** La naturaleza de una etiqueta, con su valor de siempre si la columna todavía no existe. */
export function natureOf(c: Pick<AdminCategory, "nature" | "name"> | null | undefined): LabelNature {
  if (!c) return "variable";
  return c.nature ?? seedFor(c.name)?.nature ?? "variable";
}

export function kindOf(c: Pick<AdminCategory, "kind" | "group_key"> | null | undefined): LabelKind {
  if (!c) return "gasto";
  return c.kind ?? (c.group_key === "ingresos" ? "ingreso" : "gasto");
}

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

/**
 * La etiqueta de un cargo que cobra la billetera o el banco sola (comisión,
 * Ingresos Brutos, percepción de IVA, impuesto al cheque), por el renglón del
 * extracto. Para proponerla al cargarlo en Caja desde Conciliación; null = que
 * elija la persona (o Tex, después).
 */
export function chargeLabelName(kind: string, description: string | null | undefined): string | null {
  if (kind === "comision") return "Comisiones de cobro";
  if (kind !== "impuesto") return null;
  const d = fold(description);
  if (d.includes("ingresos brutos") || d.includes("iibb")) return "Ingresos Brutos";
  if (/\biva\b/.test(d)) return "IVA";
  if (d.includes("debitos y creditos") || d.includes("cheque")) return "Gastos bancarios";
  return null;
}

/** Texto normalizado para comparar (sin tildes, minúsculas, sin signos). */
export function foldText(s: string | null | undefined): string {
  return fold(s);
}

export type LabelHit = { categoryId: string; keyword: string; phrase: boolean };

/**
 * TODAS las etiquetas cuyas palabras aparecen en el texto (una por etiqueta,
 * con su mejor palabra). Sirve para saber si la descripción es inequívoca:
 * «Uber Debo» sólo pega con Movilidad; «Pago sueldo Lourdes contenido» pega
 * con Sueldos y con Publicidad, y ahí decide Tex (o pregunta).
 */
export function labelHits(description: string | null | undefined, categories: readonly CategoryLike[]): LabelHit[] {
  const text = ` ${fold(description)} `;
  if (text.trim().length < 2) return [];
  const out = new Map<string, LabelHit>();
  for (const c of categories) {
    if (c.active === false) continue;
    const own = keywordList(c.keywords);
    const words = own.length > 0 ? [...own, fold(c.name)] : own;
    for (const k of words) {
      if (k.length < 2 || !text.includes(` ${k} `)) continue;
      const prev = out.get(c.id);
      const hit: LabelHit = { categoryId: c.id, keyword: k, phrase: k.includes(" ") };
      if (!prev || (hit.phrase && !prev.phrase) || (hit.phrase === prev.phrase && k.length > prev.keyword.length)) out.set(c.id, hit);
    }
  }
  return [...out.values()];
}
