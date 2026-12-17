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
