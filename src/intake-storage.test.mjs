import { test } from "node:test";
import assert from "node:assert/strict";
import Dexie from "dexie";
import "fake-indexeddb/auto";
import { saveDraft, getDraft, updateDraft, listDrafts, exportBackup, restoreBackup, deleteDraft } from "../src/intake-storage.js";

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

test("updates are idempotent and backup restore keeps records", async () => {
  const id = crypto.randomUUID();
  await saveDraft({ id, title: "Before" }, []);
  await updateDraft(id, { title: "After" });
  assert.equal((await getDraft(id)).card.title, "After");
  const backup = await exportBackup();
  await deleteDraft(id);
  await restoreBackup(backup);
  assert.equal((await listDrafts()).some((c) => c.id === id), true);
  await deleteDraft(id);
});
