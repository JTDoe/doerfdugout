import Dexie from "dexie";

const DB_NAME = "dd_intake_v2";
// Native IndexedDB version 11 is Dexie version 1.1 (v1 mapped to native v10).
const DB_VERSION = 1.1;

let dbPromise;
export function openIntakeDB() {
  if (!dbPromise) {
    const db = new Dexie(DB_NAME);
    db.version(DB_VERSION).stores({
      cards: "id, status, updatedAt, createdAt",
      photos: "id, cardId, side, order, createdAt",
      intakeJobs: "id, cardId, stage, updatedAt"
    });
    dbPromise = db.open().catch((error) => {
      dbPromise = undefined;
      throw error;
    });
  }
  return dbPromise;
}

const uuid = () => globalThis.crypto?.randomUUID?.() ||
  `dd-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const now = () => new Date().toISOString();

function normalizeCard(input) {
  if (!input || typeof input !== "object") throw new TypeError("Draft card data is required.");
  const id = input.id || uuid();
  return {
    ...input,
    id,
    status: input.status || "draft",
    createdAt: input.createdAt || now(),
    updatedAt: now()
  };
}

function normalizePhotos(cardId, inputPhotos = []) {
  if (!Array.isArray(inputPhotos)) throw new TypeError("Photos must be an array.");
  return inputPhotos.map((photo, index) => {
    if (!(photo?.blob instanceof Blob)) throw new TypeError("Each photo must include a Blob or File.");
    return {
      id: photo.id || uuid(),
      cardId,
      side: photo.side || (index === 0 ? "front" : index === 1 ? "back" : "detail"),
      order: Number.isInteger(photo.order) ? photo.order : index,
      blob: photo.blob,
      mimeType: photo.blob.type || photo.mimeType || "application/octet-stream",
      byteSize: photo.blob.size,
      createdAt: now()
    };
  });
}

// Replaces this draft's complete photo set atomically. Existing card records and
// all other cards are untouched; a failed transaction leaves the previous set.
export async function saveDraft(cardInput, photoInput = []) {
  const db = await openIntakeDB();
  const card = normalizeCard(cardInput);
  const photos = normalizePhotos(card.id, photoInput);
  await db.transaction("rw", db.cards, db.photos, async () => {
    await db.cards.put(card);
    await db.photos.where("cardId").equals(card.id).delete();
    if (photos.length) await db.photos.bulkPut(photos);
  });
  const verifiedCard = await db.cards.get(card.id);
  const verifiedPhotos = await db.photos.where("cardId").equals(card.id).toArray();
  if (!verifiedCard || verifiedPhotos.length !== photos.length ||
      verifiedPhotos.some((p) => !(p.blob instanceof Blob) || p.byteSize !== p.blob.size)) {
    throw new Error("Draft save completed but read-back verification failed. Keep this intake open and retry.");
  }
  return { card: verifiedCard, photos: verifiedPhotos, verified: true };
}

export async function getDraft(id) {
  const db = await openIntakeDB();
  const card = await db.cards.get(id);
  if (!card) return null;
  return { card, photos: await db.photos.where("cardId").equals(id).sortBy("order") };
}

export async function listDrafts() {
  const db = await openIntakeDB();
  return db.cards.orderBy("updatedAt").reverse().toArray();
}

export async function updateDraft(id, patch) {
  const db = await openIntakeDB();
  const existing = await db.cards.get(id);
  if (!existing) throw new Error("Draft not found.");
  const updated = { ...existing, ...patch, id, updatedAt: now() };
  await db.cards.put(updated);
  const verified = await db.cards.get(id);
  if (!verified || verified.updatedAt !== updated.updatedAt) throw new Error("Draft update verification failed.");
  return verified;
}

export async function deleteDraft(id) {
  const db = await openIntakeDB();
  await db.transaction("rw", db.cards, db.photos, db.intakeJobs, async () => {
    await db.photos.where("cardId").equals(id).delete();
    await db.intakeJobs.where("cardId").equals(id).delete();
    await db.cards.delete(id);
  });
}

async function blobToDataUrl(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  const base64 = typeof btoa === "function"
    ? btoa(binary)
    : Buffer.from(bytes).toString("base64");
  return `data:${blob.type || "application/octet-stream"};base64,${base64}`;
}

function dataUrlToBlob(dataUrl) {
  const match = /^data:([^;,]*);base64,(.+)$/s.exec(dataUrl);
  if (!match) throw new TypeError("Backup photo data is invalid.");
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: match[1] || "application/octet-stream" });
}

// Returns a portable JSON Blob that can be downloaded as a backup file.
export async function exportBackup() {
  const db = await openIntakeDB();
  const cards = await db.cards.toArray();
  const photos = await db.photos.toArray();
  const jobs = await db.intakeJobs.toArray();
  const portablePhotos = await Promise.all(photos.map(async (photo) => ({
    ...photo,
    blob: await blobToDataUrl(photo.blob)
  })));
  const payload = {
    format: "doerfdugout-intake-v2",
    exportedAt: now(),
    manifest: { cardCount: cards.length, photoCount: photos.length, photoBytes: photos.reduce((n, p) => n + p.blob.size, 0) },
    cards,
    photos: portablePhotos,
    intakeJobs: jobs
  };
  return new Blob([JSON.stringify(payload)], { type: "application/json" });
}

// Restore merges by record ID (bulkPut), never clears existing local records.
export async function restoreBackup(input) {
  const raw = input instanceof Blob ? await input.text() : typeof input === "string" ? input : null;
  const backup = raw ? JSON.parse(raw) : input;
  if (backup?.format !== "doerfdugout-intake-v2" ||
      !Array.isArray(backup.cards) || !Array.isArray(backup.photos) ||
      !Array.isArray(backup.intakeJobs)) {
    throw new TypeError("Backup format is invalid.");
  }
  const cardIds = new Set(backup.cards.map((card) => card?.id).filter(Boolean));
  if (cardIds.size !== backup.cards.length || backup.cards.some((card) => !card?.id)) {
    throw new TypeError("Backup contains invalid or duplicate card records.");
  }
  const photos = backup.photos.map((photo) => ({
    ...photo,
    blob: typeof photo.blob === "string" ? dataUrlToBlob(photo.blob) : photo.blob
  }));
  const photoIds = new Set();
  for (const photo of photos) {
    if (!(photo.blob instanceof Blob) || !photo.cardId || !photo.id ||
        photoIds.has(photo.id) || !cardIds.has(photo.cardId) ||
        (photo.byteSize != null && photo.byteSize !== photo.blob.size)) {
      throw new TypeError("Backup contains an invalid photo record, orphan, duplicate ID, or size mismatch.");
    }
    photoIds.add(photo.id);
  }
  if (backup.manifest && (backup.manifest.cardCount !== backup.cards.length ||
      backup.manifest.photoCount !== photos.length)) {
    throw new TypeError("Backup manifest does not match its contents.");
  }
  const db = await openIntakeDB();
  await db.transaction("rw", db.cards, db.photos, db.intakeJobs, async () => {
    await db.cards.bulkPut(backup.cards);
    await db.photos.bulkPut(photos);
    await db.intakeJobs.bulkPut(backup.intakeJobs);
  });
  return { restoredCards: backup.cards.length, restoredPhotos: photos.length };
}

export async function diagnostics() {
  const db = await openIntakeDB();
  const cards = await db.cards.count();
  const photos = await db.photos.toArray();
  const bytes = photos.reduce((sum, photo) => sum + (photo.byteSize || photo.blob?.size || 0), 0);
  let quota = null;
  if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
    try { quota = await navigator.storage.estimate(); } catch {}
  }
  return {
    database: DB_NAME,
    version: DB_VERSION,
    cardCount: cards,
    photoCount: photos.length,
    photoBytes: bytes,
    quota,
    browser: typeof navigator !== "undefined" ? navigator.userAgent : "node test"
  };
}
