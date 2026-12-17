// Browser-native IndexedDB intake storage. No CDN, bundler, or legacy DB writes.
const DB_NAME = "dd_intake_v2";
// Dexie maps logical version 1 to native IndexedDB version 10.
// Bump schema to repair preview browsers that created dd_intake_v2 at v10 without stores.
const DB_VERSION = 11;
let opening;
function openDB() {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      const cards = db.objectStoreNames.contains("cards") ? request.transaction.objectStore("cards") : db.createObjectStore("cards", { keyPath: "id" });
      if (!cards.indexNames.contains("status")) cards.createIndex("status", "status");
      if (!cards.indexNames.contains("updatedAt")) cards.createIndex("updatedAt", "updatedAt");
      if (!cards.indexNames.contains("createdAt")) cards.createIndex("createdAt", "createdAt");
      const photos = db.objectStoreNames.contains("photos") ? request.transaction.objectStore("photos") : db.createObjectStore("photos", { keyPath: "id" });
      if (!photos.indexNames.contains("cardId")) photos.createIndex("cardId", "cardId");
      if (!photos.indexNames.contains("side")) photos.createIndex("side", "side");
      if (!photos.indexNames.contains("order")) photos.createIndex("order", "order");
      if (!photos.indexNames.contains("createdAt")) photos.createIndex("createdAt", "createdAt");
      const jobs = db.objectStoreNames.contains("intakeJobs") ? request.transaction.objectStore("intakeJobs") : db.createObjectStore("intakeJobs", { keyPath: "id" });
      if (!jobs.indexNames.contains("cardId")) jobs.createIndex("cardId", "cardId");
      if (!jobs.indexNames.contains("stage")) jobs.createIndex("stage", "stage");
      if (!jobs.indexNames.contains("updatedAt")) jobs.createIndex("updatedAt", "updatedAt");
    };
    request.onsuccess = () => { const db = request.result; db.onversionchange = () => { db.close(); opening = undefined; }; resolve(db); };
    request.onerror = () => { opening = undefined; reject(request.error); };
    request.onblocked = () => { opening = undefined; reject(new Error("Intake storage is blocked by another tab. Close other DoerfDugout tabs and retry.")); };
  });
  return opening;
}
const id = () => crypto.randomUUID?.() || "dd-" + Date.now() + "-" + Math.random().toString(36).slice(2);
const timestamp = () => new Date().toISOString();

export async function saveDraft(cardInput, photoInput = []) {
  if (!cardInput || typeof cardInput !== "object") throw new TypeError("Card details are required.");
  if (!Array.isArray(photoInput) || photoInput.some(p => !(p?.blob instanceof Blob))) throw new TypeError("Every photo must be a browser image Blob.");
  const db = await openDB();
  const card = { ...cardInput, id: cardInput.id || id(), status: cardInput.status || "draft", createdAt: cardInput.createdAt || timestamp(), updatedAt: timestamp() };
  const photos = photoInput.map((p, i) => ({ id: p.id || id(), cardId: card.id, side: p.side || (i ? "back" : "front"), order: Number.isInteger(p.order) ? p.order : i, blob: p.blob, mimeType: p.blob.type || "application/octet-stream", byteSize: p.blob.size, createdAt: timestamp() }));
  await new Promise((resolve, reject) => {
    const tx = db.transaction(["cards", "photos"], "readwrite");
    const cardStore = tx.objectStore("cards"), photoStore = tx.objectStore("photos");
    cardStore.put(card);
    const oldPhotos = photoStore.index("cardId").openCursor(IDBKeyRange.only(card.id));
    oldPhotos.onsuccess = () => { const cursor = oldPhotos.result; if (cursor) { cursor.delete(); cursor.continue(); } else photos.forEach(p => photoStore.put(p)); };
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error("Draft save transaction failed."));
    tx.onabort = () => reject(tx.error || new Error("Draft save was interrupted."));
  });
  const saved = await getDraft(card.id);
  if (!saved || saved.photos.length !== photos.length || saved.photos.some(p => !(p.blob instanceof Blob) || p.blob.size !== p.byteSize)) {
    throw new Error("Saved draft could not be verified. Keep this intake open and retry.");
  }
  return { ...saved, verified: true };
}
export async function getDraft(cardId) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["cards", "photos"], "readonly"), cardReq = tx.objectStore("cards").get(cardId), photoReq = tx.objectStore("photos").index("cardId").getAll(IDBKeyRange.only(cardId));
    tx.oncomplete = () => resolve(cardReq.result ? { card: cardReq.result, photos: (photoReq.result || []).sort((a,b) => a.order - b.order) } : null);
    tx.onerror = () => reject(tx.error);
  });
}
export async function listDrafts() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("cards", "readonly"), req = tx.objectStore("cards").getAll();
    tx.oncomplete = () => resolve((req.result || []).sort((a,b) => String(b.updatedAt).localeCompare(String(a.updatedAt))));
    tx.onerror = () => reject(tx.error);
  });
}
export async function updateDraft(cardId, patch) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("cards", "readwrite"), store = tx.objectStore("cards"), req = store.get(cardId);
    req.onsuccess = () => { if (!req.result) { tx.abort(); reject(new Error("Draft not found.")); return; } store.put({ ...req.result, ...patch, id: cardId, updatedAt: timestamp() }); };
    tx.oncomplete = async () => resolve((await getDraft(cardId)).card);
    tx.onerror = () => reject(tx.error);
  });
}
export async function diagnostics() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["cards", "photos"], "readonly"), cards = tx.objectStore("cards").count(), photos = tx.objectStore("photos").getAll();
    tx.oncomplete = () => resolve({ database: DB_NAME, cardCount: cards.result, photoCount: photos.result.length, photoBytes: photos.result.reduce((n,p) => n + (p.byteSize || 0), 0), browser: navigator.userAgent });
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteDraft(cardId) { const db = await openDB(); await new Promise((resolve,reject)=>{ const tx=db.transaction(["cards","photos","intakeJobs"],"readwrite"); tx.objectStore("cards").delete(cardId); const photos=tx.objectStore("photos").index("cardId").openCursor(IDBKeyRange.only(cardId)); photos.onsuccess=()=>{const cursor=photos.result;if(cursor){cursor.delete();cursor.continue();}}; const jobs=tx.objectStore("intakeJobs").index("cardId").openCursor(IDBKeyRange.only(cardId)); jobs.onsuccess=()=>{const cursor=jobs.result;if(cursor){cursor.delete();cursor.continue();}}; tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error("Draft deletion was interrupted."));}); }
