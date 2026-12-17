// Compatibility layer between the existing DoerfDugout record shape and the
// isolated v2 IndexedDB adapter. It never deletes or mutates legacy records.
import { saveDraft, getDraft, listDrafts, deleteDraft } from "./intake-storage-browser.js";

export function dataUrlToBlob(dataUrl) {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:")) throw new TypeError("Expected a photo data URL.");
  const [header, payload] = dataUrl.split(",", 2);
  const mime = header.match(/^data:([^;]+)/)?.[1] || "application/octet-stream";
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}
export function blobToDataUrl(blob) {
  if (!(blob instanceof Blob)) return Promise.reject(new TypeError("Expected a photo Blob."));
  return blob.arrayBuffer().then(buffer => {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    const base64 = typeof btoa === "function" ? btoa(binary) : Buffer.from(bytes).toString("base64");
    return `data:${blob.type || "application/octet-stream"};base64,${base64}`;
  });
}
export async function saveLegacyShapeToV2(record) {
  if (!record?.id || !record.card) throw new TypeError("A saved card record with an ID and card details is required.");
  const metadata = { ...record, photos: undefined, legacyShape: true };
  const photos = (record.photos || []).map((photo, index) => ({
    id: record.id + "-photo-" + index,
    side: photo.role || (index ? "back" : "front"),
    order: index,
    blob: dataUrlToBlob(photo.dataUrl)
  }));
  return saveDraft(metadata, photos);
}
export async function readV2AsLegacyShape(cardId) {
  const saved = await getDraft(cardId);
  if (!saved) return null;
  const record = { ...saved.card, photos: await Promise.all(saved.photos.map(async photo => ({
    role: photo.side, name: photo.name || "", type: photo.mimeType,
    dataUrl: await blobToDataUrl(photo.blob)
  }))) };
  delete record.legacyShape;
  return record;
}
export async function listV2AsLegacyShapes() {
  const cards = await listDrafts();
  const records = [];
  for (const card of cards) {
    const record = await readV2AsLegacyShape(card.id);
    if (record) records.push(record);
  }
  return records;
}

export async function deleteLegacyShapeFromV2(cardId) { return deleteDraft(cardId); }
