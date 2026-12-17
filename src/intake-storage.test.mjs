import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { saveDraft, getDraft, updateDraft, listDrafts, exportBackup, restoreBackup, deleteDraft, diagnostics } from "../src/intake-storage.js";

test("save draft persists metadata and photo Blob then verifies readback", async () => {
  const id = crypto.randomUUID();
  const blob = new Blob(["front image test"], { type: "image/jpeg" });
  const saved = await saveDraft({ id, title: "Test card" }, [{ side: "front", blob }]);
  assert.equal(saved.verified, true);
  assert.equal(saved.card.id, id);
  assert.equal(saved.photos[0].blob.size, blob.size);
  const read = await getDraft(id);
  assert.equal(await read.photos[0].blob.text(), "front image test");
  await deleteDraft(id);
});

test("re-saving a draft replaces its photos without leaving stale records", async () => {
  const id = crypto.randomUUID();
  const otherId = crypto.randomUUID();
  await saveDraft({ id, title: "First" }, [
    { side: "front", blob: new Blob(["old front"], { type: "image/jpeg" }) },
    { side: "back", blob: new Blob(["old back"], { type: "image/jpeg" }) }
  ]);
  await saveDraft({ id: otherId, title: "Other card" }, [
    { side: "front", blob: new Blob(["other photo"], { type: "image/jpeg" }) }
  ]);
  const updated = await saveDraft({ id, title: "Updated" }, [
    { side: "front", blob: new Blob(["new front"], { type: "image/jpeg" }) }
  ]);
  assert.equal(updated.photos.length, 1);
  assert.equal(await updated.photos[0].blob.text(), "new front");
  assert.equal((await getDraft(otherId)).photos.length, 1);
  await deleteDraft(id);
  await deleteDraft(otherId);
});

test("updates are idempotent and backup restore preserves photo bytes", async () => {
  const id = crypto.randomUUID();
  const photo = new Blob(["photo bytes survive backup"], { type: "image/png" });
  await saveDraft({ id, title: "Before" }, [{ side: "front", blob: photo }]);
  await updateDraft(id, { title: "After" });
  assert.equal((await getDraft(id)).card.title, "After");
  const backup = await exportBackup();
  await deleteDraft(id);
  const restored = await restoreBackup(backup);
  assert.deepEqual(restored, { restoredCards: 1, restoredPhotos: 1 });
  const restoredDraft = await getDraft(id);
  assert.equal(await restoredDraft.photos[0].blob.text(), "photo bytes survive backup");
  await deleteDraft(id);
});

test("backup restore rejects orphan photos before writing records", async () => {
  const backup = {
    format: "doerfdugout-intake-v2",
    cards: [{ id: "card-1", title: "One" }],
    photos: [{ id: "photo-1", cardId: "missing-card", blob: new Blob(["x"]), byteSize: 1 }],
    intakeJobs: []
  };
  await assert.rejects(restoreBackup(backup), /invalid photo record/);
  assert.equal((await getDraft("card-1")), null);
});

test("diagnostics safely reports counts in browser-like and Node test environments", async () => {
  const report = await diagnostics();
  assert.equal(report.database, "dd_intake_v2");
  assert.equal(typeof report.cardCount, "number");
  assert.equal(typeof report.browser, "string");
});
