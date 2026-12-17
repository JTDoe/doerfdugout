import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { saveDraft, getDraft, listDrafts, updateDraft, diagnostics } from "./intake-storage-browser.js";

test("browser adapter saves and verifies card plus separate Blob photos", async () => {
  const cardId = "browser-adapter-" + crypto.randomUUID();
  const front = new Blob(["front"], { type: "image/jpeg" });
  const back = new Blob(["back"], { type: "image/jpeg" });
  const saved = await saveDraft({ id: cardId, title: "Adapter test" }, [{ side: "front", blob: front }, { side: "back", blob: back }]);
  assert.equal(saved.verified, true);
  assert.equal(saved.photos.length, 2);
  assert.equal(await saved.photos[0].blob.text(), "front");
  assert.equal(await saved.photos[1].blob.text(), "back");
  await updateDraft(cardId, { title: "Edited" });
  assert.equal((await getDraft(cardId)).card.title, "Edited");
  assert.ok((await listDrafts()).some(card => card.id === cardId));
  assert.equal((await diagnostics()).database, "dd_intake_v2");
});
test("browser adapter replaces photo set atomically and leaves other draft intact", async () => {
  const first = "browser-replace-" + crypto.randomUUID(), second = "browser-other-" + crypto.randomUUID();
  await saveDraft({ id: first }, [{ side: "front", blob: new Blob(["old"]), order: 0 }, { side: "back", blob: new Blob(["old back"]), order: 1 }]);
  await saveDraft({ id: second }, [{ side: "front", blob: new Blob(["other"]) }]);
  const updated = await saveDraft({ id: first, title: "replacement" }, [{ side: "front", blob: new Blob(["new"]), order: 0 }]);
  assert.equal(updated.photos.length, 1);
  assert.equal(await updated.photos[0].blob.text(), "new");
  assert.equal((await getDraft(second)).photos.length, 1);
});


test("native IndexedDB adapter and Dexie adapter share the same v2 schema", async () => {
  const { saveDraft: dexieSave, getDraft: dexieGet } = await import("./intake-storage.js");
  const nativeDb = await new Promise((resolve, reject) => { const request = indexedDB.open("dd_intake_v2", 10); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  nativeDb.close();
  const cardId = "interop-" + crypto.randomUUID();
  const blob = new Blob(["shared-photo"], { type: "image/jpeg" });
  await dexieSave({ id: cardId, title: "Dexie writer" }, [{ side: "front", blob }]);
  const nativeRead = await getDraft(cardId);
  assert.equal(nativeRead.card.title, "Dexie writer");
  assert.equal(await nativeRead.photos[0].blob.text(), "shared-photo");
  await saveDraft({ id: cardId, title: "Native writer" }, [{ side: "back", blob: new Blob(["native-photo"], { type: "image/jpeg" }) }]);
  const dexieRead = await dexieGet(cardId);
  assert.equal(dexieRead.card.title, "Native writer");
  assert.equal(dexieRead.photos.length, 1);
  assert.equal(await dexieRead.photos[0].blob.text(), "native-photo");
});
