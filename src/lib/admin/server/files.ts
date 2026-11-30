import "server-only";
import { inflateRawSync } from "node:zlib";
import { parseDelimited } from "../tabular";

/**
 * De un archivo que sube una persona (CSV, Excel, o el ZIP que baja de «Mis
 * Comprobantes» de ARCA) a filas de celdas. Sólo lee: nunca ejecuta nada de lo
 * que trae el archivo.
 */

export const IMPORT_MAX_BYTES = 4 * 1024 * 1024;

export type ReadRows = { ok: true; rows: string[][]; name: string } | { ok: false; error: string };

const isZip = (b: Uint8Array) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05);

function decodeText(bytes: Uint8Array): string {
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  // Un archivo viejo en Latin-1 leído como UTF-8 se llena de «�»: ahí se relee como Latin-1.
  const bad = (utf8.match(/�/g) ?? []).length;
  return bad > 2 ? new TextDecoder("latin1").decode(bytes) : utf8;
}

type ZipEntry = { name: string; method: number; compressedSize: number; size: number; offset: number };

/** Lee el directorio central de un ZIP (sin ZIP64 ni cifrado: alcanza para lo que exporta ARCA). */
function zipEntries(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66_000); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const out: ZipEntry[] = [];
  for (let i = 0; i < count && p + 46 <= bytes.length; i++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const compressedSize = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const offset = view.getUint32(p + 42, true);
    const name = new TextDecoder("utf-8").decode(bytes.subarray(p + 46, p + 46 + nameLen));
    out.push({ name, method, compressedSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function zipRead(bytes: Uint8Array, entry: ZipEntry): Uint8Array | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (entry.offset + 30 > bytes.length || view.getUint32(entry.offset, true) !== 0x04034b50) return null;
  const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
  const data = bytes.subarray(start, start + entry.compressedSize);
  if (entry.size > 40 * 1024 * 1024) return null;
  if (entry.method === 0) return data;
  if (entry.method === 8) {
    try {
      return inflateRawSync(data, { maxOutputLength: 40 * 1024 * 1024 });
    } catch {
      return null;
    }
  }
  return null;
}

async function xlsxRows(bytes: Uint8Array): Promise<string[][]> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const sheet = wb.worksheets.find((w) => w.actualRowCount > 0) ?? wb.worksheets[0];
  if (!sheet) return [];
  const pad = (n: number) => String(n).padStart(2, "0");
  const rows: string[][] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const cells: string[] = [];
    for (let c = 1; c <= Math.min(row.cellCount, 80); c++) {
      const v = row.getCell(c).value as unknown;
      let text = "";
      if (v === null || v === undefined) text = "";
      else if (v instanceof Date) {
        const time = v.getUTCHours() || v.getUTCMinutes() ? ` ${pad(v.getUTCHours())}:${pad(v.getUTCMinutes())}:${pad(v.getUTCSeconds())}` : "";
        text = `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}${time}`;
      } else if (typeof v === "number") {
        // Un número de Excel: entero tal cual (un id, un CUIT) o con dos decimales (plata).
        text = Number.isInteger(v) ? String(v) : v.toFixed(2);
      } else if (typeof v === "object") {
        const o = v as { text?: unknown; result?: unknown; richText?: Array<{ text?: string }> };
        if (Array.isArray(o.richText)) text = o.richText.map((t) => t.text ?? "").join("");
        else if (o.result !== undefined && o.result !== null) text = o.result instanceof Date ? o.result.toISOString().slice(0, 10) : typeof o.result === "number" && !Number.isInteger(o.result) ? o.result.toFixed(2) : String(o.result);
        else if (o.text !== undefined) text = String(o.text);
      } else text = String(v);
      cells.push(text.trim());
    }
    if (cells.some((c) => c !== "")) rows.push(cells);
  });
  return rows;
}

/** Lee un CSV, un Excel o un ZIP con uno adentro. */
export async function readRowsFromFile(file: File): Promise<ReadRows> {
  if (!file || typeof file.arrayBuffer !== "function" || file.size <= 0) return { ok: false, error: "Elegí un archivo." };
  if (file.size > IMPORT_MAX_BYTES) return { ok: false, error: "El archivo pesa más de 4 MB. Exportá un período más corto." };
  let bytes = new Uint8Array(await file.arrayBuffer());
  let name = file.name || "archivo";

  try {
    if (isZip(bytes)) {
      const entries = zipEntries(bytes);
      const isSheet = entries.some((e) => e.name === "[Content_Types].xml" || e.name.startsWith("xl/"));
      if (isSheet) return { ok: true, rows: await xlsxRows(bytes), name };
      // El «CSV» de Mis Comprobantes baja como un ZIP con el .csv adentro.
      const inner = entries.find((e) => /\.(csv|txt)$/i.test(e.name)) ?? entries.find((e) => /\.xlsx$/i.test(e.name));
      if (!inner) return { ok: false, error: "El ZIP no trae un CSV ni un Excel adentro." };
      const data = zipRead(bytes, inner);
      if (!data) return { ok: false, error: "No se pudo abrir el archivo de adentro del ZIP. Descomprimilo y subí el CSV." };
      name = inner.name.split("/").pop() || name;
      bytes = new Uint8Array(data);
      if (/\.xlsx$/i.test(name)) return { ok: true, rows: await xlsxRows(bytes), name };
    }
    if (bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
      return { ok: false, error: "Es un PDF: de un PDF no se pueden leer los movimientos. Pedile al banco el extracto en CSV o Excel." };
    }
    return { ok: true, rows: parseDelimited(decodeText(bytes)), name };
  } catch (e) {
    console.error(`[administracion] readRowsFromFile: ${e instanceof Error ? e.message : String(e)}`);
    return { ok: false, error: "No se pudo leer el archivo. Probá exportarlo de nuevo como CSV." };
  }
}
