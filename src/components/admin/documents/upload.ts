"use client";

import { createClient } from "@/lib/supabase/client";
import { prepareImageForUpload } from "@/lib/image-compress";

/**
 * Subir un comprobante desde el navegador (la compu o el celular):
 *
 *   1. Si es una foto, se achica y se pasa a JPEG (un HEIC del iPhone no lo lee nadie).
 *   2. Se busca el QR fiscal en la imagen: si está, trae los datos exactos que
 *      firmó ARCA (emisor, número, fecha, total, CAE) y viaja con el archivo.
 *   3. El archivo sube directo al bucket privado con una URL firmada: no pasa
 *      por la función (que tiene tope de 4 MB) y no hace falta sesión en el
 *      bucket.
 *   4. Se registra, y Tex lo empieza a leer.
 *
 * Quién autoriza los pasos 3 y 4 (la sesión en la compu, el link firmado en el
 * celular) lo decide el `api` que recibe.
 */

export const ACCEPTED_TYPES = "application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif";
export const MAX_FILE_BYTES = 15 * 1024 * 1024;

export type UploadApi<TDone> = {
  prepare: (input: { size: number; mime: string }) => Promise<{ ok: true; path: string; token: string } | { ok: false; error: string }>;
  finish: (input: { path: string; fileName: string; qrText: string | null }) => Promise<({ ok: true } & TDone) | { ok: false; error: string }>;
};

export type UploadStage = "preparando" | "subiendo" | "registrando";

/** Lee un QR de una imagen (el fiscal de ARCA o cualquiera: quien lo recibe decide si le sirve). */
export async function readQrFromImage(file: File): Promise<string | null> {
  if (!file.type.startsWith("image/") || /hei[cf]/i.test(file.type)) return null;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const { default: jsQR } = await import("jsqr");
    // Dos pasadas: la imagen entera y, si no aparece, más grande (un QR chico en una foto de una hoja A4).
    for (const edge of [1400, 2400]) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, w, h);
      const found = jsQR(ctx.getImageData(0, 0, w, h).data, w, h);
      if (found?.data) return found.data.slice(0, 4000);
      if (scale === 1) break;
    }
    return null;
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

export async function uploadDocumentFile<TDone>(
  original: File,
  api: UploadApi<TDone>,
  onStage?: (stage: UploadStage) => void,
): Promise<({ ok: true } & TDone) | { ok: false; error: string }> {
  if (original.size > 40 * 1024 * 1024) return { ok: false, error: "El archivo es demasiado pesado (más de 40 MB)." };
  onStage?.("preparando");
  // El QR se busca en la foto original (antes de comprimirla, que le saca nitidez).
  const [qrText, file] = await Promise.all([readQrFromImage(original), original.type.startsWith("image/") ? prepareImageForUpload(original) : Promise.resolve(original)]);
  if (file.size > MAX_FILE_BYTES) return { ok: false, error: "El archivo pesa más de 15 MB. Probá con una foto o un PDF más liviano." };
  const mime = file.type || (/\.pdf$/i.test(file.name) ? "application/pdf" : "image/jpeg");

  const prepared = await api.prepare({ size: file.size, mime });
  if (!prepared.ok) return prepared;
  onStage?.("subiendo");
  const { error } = await createClient().storage.from("admin-docs").uploadToSignedUrl(prepared.path, prepared.token, file, { contentType: mime });
  if (error) return { ok: false, error: "No se pudo subir el archivo. Revisá la conexión y probá de nuevo." };
  onStage?.("registrando");
  return api.finish({ path: prepared.path, fileName: original.name || file.name, qrText });
}
