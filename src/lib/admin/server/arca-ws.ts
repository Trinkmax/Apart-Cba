import "server-only";
import https from "node:https";
import { randomInt } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import forge from "node-forge";
import type { ArcaEnvironment, ArcaService } from "../types";

/**
 * Los web services de ARCA (ex AFIP), a mano: SOAP sobre HTTPS.
 *
 *   WSAA  → con el certificado, pide un «ticket de acceso» (token + sign) por
 *           servicio. Dura 12 h y ARCA NO entrega otro mientras siga vigente:
 *           hay que guardarlo y reusarlo (ver `arca.ts`).
 *   WSFEv1→ puntos de venta y comprobantes emitidos POR WEB SERVICE. Lo que se
 *           factura por «Comprobantes en línea» o el Facturador no se puede
 *           leer por acá (error 11002): para eso está «Mis Comprobantes».
 *   WSCDC → constatar un comprobante (propio o de un proveedor) por su CAE.
 *
 * Tres cosas que rompen un cliente Node y no avisan (verificadas contra los
 * servidores, nov-2026):
 *   1. `servicios1.afip.gov.ar` ofrece un Diffie-Hellman chico y Node lo rechaza
 *      («dh key too small»). Se le piden sólo cifrados ECDHE: conecta sin bajar
 *      el nivel de seguridad.
 *   2. Los hosts siguen siendo `*.afip.gov.ar`. Los `*.arca.gob.ar` de los
 *      manuales resuelven, pero su certificado no coincide.
 *   3. Los errores de negocio llegan con HTTP 200 adentro de `Errors`, y con un
 *      token malo `FECompUltimoAutorizado` devuelve 0 y WSCDC «rechazado»:
 *      SIEMPRE se mira `Errors` antes de creerle al resultado.
 */

const HOSTS: Record<ArcaEnvironment, { wsaa: string; ws: string }> = {
  produccion: { wsaa: "https://wsaa.afip.gov.ar/ws/services/LoginCms", ws: "https://servicios1.afip.gov.ar" },
  homologacion: { wsaa: "https://wsaahomo.afip.gov.ar/ws/services/LoginCms", ws: "https://wswhomo.afip.gov.ar" },
};

const WSFE_NS = "http://ar.gov.afip.dif.FEV1/";
const WSCDC_NS = "http://servicios1.afip.gob.ar/wscdc/";
const WSAA_NS = "http://wsaa.view.sua.dvadac.desein.afip.gov";
const ECDHE_ONLY = "ECDHE-RSA-AES256-GCM-SHA384:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-SHA384:ECDHE-RSA-AES128-SHA256";

/** Un error de ARCA con su código, para poder explicarlo en castellano. */
export class ArcaError extends Error {
  constructor(
    message: string,
    readonly code: string | null = null,
    /** ¿Tiene sentido reintentar más tarde? */
    readonly transient = false,
  ) {
    super(message);
  }
}

const xmlEscape = (s: string | number) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const parser = new XMLParser({ ignoreAttributes: true, removeNSPrefix: true, parseTagValue: false, trimValues: true });

function soapPost(url: string, soapAction: string, xml: string, timeoutMs = 20_000): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request(
      {
        hostname: u.hostname,
        path: u.pathname + u.search,
        method: "POST",
        ciphers: ECDHE_ONLY,
        minVersion: "TLSv1.2",
        headers: {
          "Content-Type": "text/xml; charset=utf-8",
          // El WSAA exige que el header exista aunque vaya vacío.
          SOAPAction: `"${soapAction}"`,
          "Content-Length": Buffer.byteLength(xml),
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > 4 * 1024 * 1024) req.destroy(new Error("respuesta demasiado grande"));
          else chunks.push(c);
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e) => reject(new ArcaError(`ARCA no respondió (${e.message}). Probá de nuevo en unos minutos.`, "network", true)));
    req.end(xml);
  });
}

type Node = Record<string, unknown>;
const child = (n: unknown, key: string): unknown => (n && typeof n === "object" ? (n as Node)[key] : undefined);
const dig = (n: unknown, ...path: string[]): unknown => path.reduce<unknown>((acc, k) => child(acc, k), n);
const list = <T = Node>(v: unknown): T[] => (v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? (v as T[]) : [v as T]);
const str = (v: unknown): string => (v === undefined || v === null ? "" : typeof v === "object" ? "" : String(v));

// ── WSAA ─────────────────────────────────────────────────────────────────────

const WSAA_FAULTS: Record<string, string> = {
  "cms.cert.untrusted": "ARCA no reconoce el certificado. Fijate que sea el que emitió ARCA para este alias y que sea del ambiente correcto (producción).",
  "cms.cert.expired": "El certificado venció. Hay que generar uno nuevo.",
  "cms.cert.invalid": "El certificado no es válido para ARCA.",
  "cms.cert.blacklist": "ARCA tiene bloqueado ese certificado. Hay que generar uno nuevo.",
  "cms.cert.notFound": "Falta el certificado en el pedido.",
  "cms.sign.invalid": "La firma no coincide con el certificado: ese certificado no corresponde a la clave que se generó acá.",
  "cms.bad": "ARCA no pudo leer el pedido firmado.",
  "coe.notAuthorized": "El certificado todavía no está autorizado para ese servicio. Falta la «Nueva relación» en el Administrador de Relaciones de ARCA.",
  "coe.alreadyAuthenticated": "ARCA ya entregó un permiso hace un momento y no da otro enseguida. Esperá unos minutos y probá de nuevo.",
  "wsn.unavailable": "El servicio de ARCA no está disponible en este momento.",
  "wsn.notFound": "ARCA no reconoce ese servicio.",
  "wsaa.unavailable": "El servicio de acceso de ARCA no está disponible en este momento.",
  "wsaa.internalError": "ARCA tuvo un error interno. Probá más tarde.",
  "xml.generationTime.invalid": "La hora del servidor no coincide con la de ARCA.",
  "xml.expirationTime.invalid": "La hora del servidor no coincide con la de ARCA.",
};

const TRANSIENT_FAULTS = new Set(["coe.alreadyAuthenticated", "wsn.unavailable", "wsaa.unavailable", "wsaa.internalError"]);

/** "2026-11-30T12:00:00-03:00": la hora de Argentina (no tiene horario de verano). */
function arDateTime(date: Date): string {
  const shifted = new Date(date.getTime() - 3 * 3_600_000);
  return `${shifted.toISOString().slice(0, 19)}-03:00`;
}

/** Firma el pedido de acceso (TRA) con el certificado: CMS / PKCS#7, SHA-256, con el certificado adentro. */
export function signLoginRequest(service: ArcaService, certificatePem: string, privateKeyPem: string, now: Date = new Date()): string {
  const tra = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<loginTicketRequest version="1.0">',
    "<header>",
    `<uniqueId>${randomInt(1, 2_147_483_647)}</uniqueId>`,
    // Diez minutos para atrás: `generationTime` no puede estar en el futuro si los relojes difieren.
    `<generationTime>${arDateTime(new Date(now.getTime() - 10 * 60_000))}</generationTime>`,
    `<expirationTime>${arDateTime(new Date(now.getTime() + 10 * 60_000))}</expirationTime>`,
    "</header>",
    `<service>${service}</service>`,
    "</loginTicketRequest>",
  ].join("");
  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(tra, "utf8");
  const cert = forge.pki.certificateFromPem(certificatePem);
  p7.addCertificate(cert);
  p7.addSigner({
    key: forge.pki.privateKeyFromPem(privateKeyPem),
    certificate: cert,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: now as unknown as string },
    ],
  });
  p7.sign();
  return forge.util.encode64(forge.asn1.toDer(p7.toAsn1()).getBytes());
}

export type AccessTicket = { token: string; sign: string; expiresAt: string };

/** Lee la respuesta del WSAA (el ticket viene como XML escapado adentro de `loginCmsReturn`). */
export function parseLoginResponse(status: number, body: string): AccessTicket {
  let doc: unknown;
  try {
    doc = parser.parse(body);
  } catch {
    throw new ArcaError("ARCA devolvió una respuesta que no se pudo leer.", "bad_response", true);
  }
  const fault = dig(doc, "Envelope", "Body", "Fault");
  if (fault) {
    const code = str(child(fault, "faultcode")).replace(/^[a-z0-9]+:/i, "");
    throw new ArcaError(WSAA_FAULTS[code] ?? `ARCA rechazó el pedido de acceso: ${str(child(fault, "faultstring")).slice(0, 200) || code}`, code || "fault", TRANSIENT_FAULTS.has(code));
  }
  const inner = str(dig(doc, "Envelope", "Body", "loginCmsResponse", "loginCmsReturn"));
  if (status >= 400 || !inner) throw new ArcaError("ARCA no entregó el permiso de acceso.", "bad_response", true);
  const ticket = parser.parse(inner) as unknown;
  const token = str(dig(ticket, "loginTicketResponse", "credentials", "token"));
  const sign = str(dig(ticket, "loginTicketResponse", "credentials", "sign"));
  const expiration = str(dig(ticket, "loginTicketResponse", "header", "expirationTime"));
  const expiresAt = Date.parse(expiration);
  if (!token || !sign || !Number.isFinite(expiresAt)) throw new ArcaError("El permiso de ARCA llegó incompleto.", "bad_response", true);
  return { token, sign, expiresAt: new Date(expiresAt).toISOString() };
}

export async function wsaaLogin(env: ArcaEnvironment, service: ArcaService, certificatePem: string, privateKeyPem: string): Promise<AccessTicket> {
  let cms: string;
  try {
    cms = signLoginRequest(service, certificatePem, privateKeyPem);
  } catch (e) {
    throw new ArcaError(`No se pudo firmar con el certificado (${e instanceof Error ? e.message.slice(0, 120) : "error"}).`, "sign");
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:wsaa="${WSAA_NS}"><soapenv:Header/><soapenv:Body><wsaa:loginCms><wsaa:in0>${cms}</wsaa:in0></wsaa:loginCms></soapenv:Body></soapenv:Envelope>`;
  const res = await soapPost(HOSTS[env].wsaa, "", xml);
  return parseLoginResponse(res.status, res.body);
}

// ── Lo común a WSFE y WSCDC ──────────────────────────────────────────────────

export type ArcaAuth = { token: string; sign: string; cuit: string };

type ArcaErr = { code: string; message: string };

function readErrors(result: unknown): ArcaErr[] {
  return list<Node>(dig(result, "Errors", "Err")).map((e) => ({ code: str(e.Code), message: str(e.Msg) }));
}

const BUSINESS_ERRORS: Record<string, string> = {
  "600": "ARCA no aceptó el permiso de acceso. Probá de nuevo en unos minutos.",
  "601": "El CUIT no coincide con el del certificado.",
  "602": "ARCA no tiene datos para esa consulta.",
  "11002": "Ese punto de venta no está habilitado para web services: lo que se factura por «Comprobantes en línea» o el Facturador no se puede leer por acá. Importá «Mis Comprobantes».",
  "10104": "Ese punto de venta no está registrado para web services.",
};

function fail(errors: ArcaErr[]): never {
  const e = errors[0];
  throw new ArcaError(BUSINESS_ERRORS[e.code] ?? `ARCA: ${e.message.slice(0, 220)} (código ${e.code})`, e.code, e.code === "600" || e.code === "500" || e.code === "501" || e.code === "502");
}

async function call(url: string, ns: string, method: string, auth: ArcaAuth, inner: string, prefix = "ar"): Promise<unknown> {
  const xml = `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:${prefix}="${ns}"><soap:Header/><soap:Body><${prefix}:${method}><${prefix}:Auth><${prefix}:Token>${xmlEscape(auth.token)}</${prefix}:Token><${prefix}:Sign>${xmlEscape(auth.sign)}</${prefix}:Sign><${prefix}:Cuit>${xmlEscape(auth.cuit)}</${prefix}:Cuit></${prefix}:Auth>${inner}</${prefix}:${method}></soap:Body></soap:Envelope>`;
  const res = await soapPost(url, `${ns}${method}`, xml);
  let doc: unknown;
  try {
    doc = parser.parse(res.body);
  } catch {
    throw new ArcaError("ARCA devolvió una respuesta que no se pudo leer.", "bad_response", true);
  }
  const fault = dig(doc, "Envelope", "Body", "Fault");
  if (fault) throw new ArcaError(`ARCA: ${str(child(fault, "faultstring")).slice(0, 200) || "error del servicio"}`, "fault", true);
  const result = dig(doc, "Envelope", "Body", `${method}Response`, `${method}Result`);
  if (res.status >= 400 || result === undefined) throw new ArcaError("ARCA no devolvió un resultado.", "bad_response", true);
  return result;
}

// ── WSFEv1 ───────────────────────────────────────────────────────────────────

export type WsPointOfSale = { number: number; emissionType: string | null; blocked: boolean; droppedOn: string | null };

const ymdFromArca = (v: unknown): string | null => {
  const s = str(v);
  return /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null;
};

/** Los puntos de venta habilitados para web services. Una lista vacía es una respuesta válida. */
export async function fePointsOfSale(env: ArcaEnvironment, auth: ArcaAuth): Promise<WsPointOfSale[]> {
  const result = await call(`${HOSTS[env].ws}/wsfev1/service.asmx`, WSFE_NS, "FEParamGetPtosVenta", auth, "");
  const errors = readErrors(result);
  // 602 = «sin resultados»: no tiene puntos de venta de web services (factura por otro medio).
  if (errors.length && !errors.every((e) => e.code === "602")) fail(errors);
  return list<Node>(dig(result, "ResultGet", "PtoVenta"))
    .map((p) => ({
      number: Number(str(p.Nro)),
      emissionType: str(p.EmisionTipo) || null,
      blocked: str(p.Bloqueado).toUpperCase() === "S",
      droppedOn: ymdFromArca(p.FchBaja),
    }))
    .filter((p) => Number.isInteger(p.number) && p.number > 0);
}

/** El último número autorizado de ese tipo en ese punto de venta (0 = todavía ninguno). */
export async function feLastNumber(env: ArcaEnvironment, auth: ArcaAuth, pointOfSale: number, cbteTipo: number): Promise<number> {
  const result = await call(`${HOSTS[env].ws}/wsfev1/service.asmx`, WSFE_NS, "FECompUltimoAutorizado", auth, `<ar:PtoVta>${pointOfSale}</ar:PtoVta><ar:CbteTipo>${cbteTipo}</ar:CbteTipo>`);
  const errors = readErrors(result);
  if (errors.length) fail(errors);
  const n = Number(str(child(result, "CbteNro")));
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

export type WsComprobante = {
  cbteTipo: number;
  pointOfSale: number;
  numberFrom: number;
  numberTo: number;
  date: string | null;
  docType: number | null;
  docNumber: string | null;
  total: number;
  untaxed: number;
  net: number;
  exempt: number;
  otherTaxes: number;
  vat: number;
  currency: string;
  exchangeRate: number | null;
  cae: string | null;
  caeDueDate: string | null;
  emissionType: string | null;
  serviceFrom: string | null;
  serviceTo: string | null;
  dueDate: string | null;
  vatLines: Array<{ rate: number; base: number; amount: number }>;
};

/** Código de alícuota de IVA de ARCA → porcentaje. */
const VAT_RATE: Record<string, number> = { "3": 0, "4": 10.5, "5": 21, "6": 27, "8": 5, "9": 2.5 };
const CURRENCY: Record<string, string> = { PES: "ARS", DOL: "USD", "060": "EUR" };
const numOf = (v: unknown) => {
  const n = Number(str(v));
  return Number.isFinite(n) ? n : 0;
};

/** Un comprobante emitido. null si ARCA dice que no existe (602). */
export async function feGetComprobante(env: ArcaEnvironment, auth: ArcaAuth, pointOfSale: number, cbteTipo: number, number: number): Promise<WsComprobante | null> {
  const result = await call(
    `${HOSTS[env].ws}/wsfev1/service.asmx`,
    WSFE_NS,
    "FECompConsultar",
    auth,
    `<ar:FeCompConsReq><ar:CbteTipo>${cbteTipo}</ar:CbteTipo><ar:CbteNro>${number}</ar:CbteNro><ar:PtoVta>${pointOfSale}</ar:PtoVta></ar:FeCompConsReq>`,
  );
  const errors = readErrors(result);
  if (errors.some((e) => e.code === "602")) return null;
  if (errors.length) fail(errors);
  const r = child(result, "ResultGet");
  if (!r) return null;
  const cae = str(child(r, "CodAutorizacion")).replace(/\D/g, "");
  const doc = str(child(r, "DocNro")).replace(/\D/g, "");
  return {
    cbteTipo,
    pointOfSale,
    numberFrom: numOf(child(r, "CbteDesde")) || number,
    numberTo: numOf(child(r, "CbteHasta")) || number,
    date: ymdFromArca(child(r, "CbteFch")),
    docType: numOf(child(r, "DocTipo")) || null,
    docNumber: doc && doc !== "0" ? doc : null,
    total: numOf(child(r, "ImpTotal")),
    untaxed: numOf(child(r, "ImpTotConc")),
    net: numOf(child(r, "ImpNeto")),
    exempt: numOf(child(r, "ImpOpEx")),
    otherTaxes: numOf(child(r, "ImpTrib")),
    vat: numOf(child(r, "ImpIVA")),
    currency: CURRENCY[str(child(r, "MonId")).toUpperCase()] ?? "ARS",
    exchangeRate: numOf(child(r, "MonCotiz")) || null,
    cae: cae.length === 14 ? cae : null,
    caeDueDate: ymdFromArca(child(r, "FchVto")),
    emissionType: str(child(r, "EmisionTipo")) || null,
    serviceFrom: ymdFromArca(child(r, "FchServDesde")),
    serviceTo: ymdFromArca(child(r, "FchServHasta")),
    dueDate: ymdFromArca(child(r, "FchVtoPago")),
    vatLines: list<Node>(dig(r, "Iva", "AlicIva"))
      .map((v) => ({ rate: VAT_RATE[str(v.Id)] ?? -1, base: numOf(v.BaseImp), amount: numOf(v.Importe) }))
      .filter((v) => v.rate >= 0),
  };
}

// ── WSCDC ────────────────────────────────────────────────────────────────────

export type ConstatarInput = {
  mode: "CAE" | "CAEA" | "CAI";
  issuerCuit: string;
  pointOfSale: number;
  cbteTipo: number;
  number: number;
  /** YYYY-MM-DD. */
  date: string;
  total: number;
  authCode: string;
  receiverDocType?: number | null;
  receiverDoc?: string | null;
};

export type ConstatarResult = { approved: boolean; observations: string[] };

/** ¿Existe ese comprobante en ARCA con esos datos? */
export async function constatarComprobante(env: ArcaEnvironment, auth: ArcaAuth, input: ConstatarInput): Promise<ConstatarResult> {
  // El receptor va entero o no va (si se manda uno solo, ARCA rechaza con 117).
  const receiver =
    input.receiverDocType && input.receiverDoc
      ? `<ser:DocTipoReceptor>${xmlEscape(input.receiverDocType)}</ser:DocTipoReceptor><ser:DocNroReceptor>${xmlEscape(input.receiverDoc)}</ser:DocNroReceptor>`
      : "";
  const inner = `<ser:CmpReq><ser:CbteModo>${input.mode}</ser:CbteModo><ser:CuitEmisor>${xmlEscape(input.issuerCuit)}</ser:CuitEmisor><ser:PtoVta>${input.pointOfSale}</ser:PtoVta><ser:CbteTipo>${input.cbteTipo}</ser:CbteTipo><ser:CbteNro>${input.number}</ser:CbteNro><ser:CbteFch>${input.date.replace(/-/g, "")}</ser:CbteFch><ser:ImpTotal>${input.total.toFixed(2)}</ser:ImpTotal><ser:CodAutorizacion>${xmlEscape(input.authCode)}</ser:CodAutorizacion>${receiver}</ser:CmpReq>`;
  const result = await call(`${HOSTS[env].ws}/WSCDC/service.asmx`, WSCDC_NS, "ComprobanteConstatar", auth, inner, "ser");
  // Con un token malo ARCA responde «rechazado» + Errors: primero los errores.
  const errors = readErrors(result);
  if (errors.length) fail(errors);
  const resultado = str(child(result, "Resultado")).toUpperCase();
  const observations = list<Node>(dig(result, "Observaciones", "Obs")).map((o) => str(o.Msg)).filter(Boolean);
  return { approved: resultado === "A", observations };
}

// ── Clave y certificado ──────────────────────────────────────────────────────

/** El pedido de certificado (CSR) que se sube a ARCA: `C=AR, O=<razón social>, CN=<alias>, serialNumber=CUIT <cuit>`. */
export function buildCsr(input: { privateKeyPem: string; publicKeyPem: string; organization: string; alias: string; cuit: string }): string {
  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = forge.pki.publicKeyFromPem(input.publicKeyPem);
  csr.setSubject([
    { shortName: "C", value: "AR" },
    { shortName: "O", value: input.organization.replace(/[^\x20-\x7E]/g, "").slice(0, 60) || "Empresa" },
    { shortName: "CN", value: input.alias },
    { name: "serialNumber", value: `CUIT ${input.cuit}` },
  ]);
  csr.sign(forge.pki.privateKeyFromPem(input.privateKeyPem), forge.md.sha256.create());
  return forge.pki.certificationRequestToPem(csr);
}

export type CertificateInfo = { pem: string; notAfter: string; subject: string; cuit: string | null };

/**
 * Valida el certificado que la persona pega: que sea un certificado y que
 * corresponda a la clave que se generó acá (si no, ARCA rechazaría la firma).
 */
export function readCertificate(pemText: string, privateKeyPem: string): CertificateInfo {
  const match = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(pemText ?? "");
  if (!match) throw new ArcaError("Eso no es un certificado. Tiene que empezar con «-----BEGIN CERTIFICATE-----».", "cert_format");
  let cert: forge.pki.Certificate;
  try {
    cert = forge.pki.certificateFromPem(match[0]);
  } catch {
    throw new ArcaError("No se pudo leer el certificado. Copialo entero, desde BEGIN hasta END.", "cert_format");
  }
  const key = forge.pki.privateKeyFromPem(privateKeyPem) as forge.pki.rsa.PrivateKey;
  const pub = cert.publicKey as forge.pki.rsa.PublicKey;
  if (!pub?.n || pub.n.toString(16) !== key.n.toString(16)) {
    throw new ArcaError("Ese certificado es de otro pedido: no corresponde a la clave que se generó acá. Subí a ARCA el pedido (CSR) de esta pantalla y pegá el certificado que te devuelva.", "cert_mismatch");
  }
  const subject = cert.subject.attributes.map((a) => `${a.shortName ?? a.name}=${String(a.value)}`).join(", ");
  const serial = cert.subject.attributes.find((a) => a.name === "serialNumber" || a.type === "2.5.4.5");
  const cuit = String(serial?.value ?? "").replace(/\D/g, "");
  return { pem: forge.pki.certificateToPem(cert), notAfter: cert.validity.notAfter.toISOString(), subject: subject.slice(0, 300), cuit: cuit.length === 11 ? cuit : null };
}
