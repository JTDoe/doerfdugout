import test from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { saveLegacyShapeToV2, readV2AsLegacyShape, listV2AsLegacyShapes } from "./intake-compat.js";

test("legacy card record and photos round-trip through separate Blob storage", async () => {
  const original = {
    id: "compat-roundtrip-" + crypto.randomUUID(),
    card: { title: "Test card", description: "Test description", price: 4.5 },
    savedAt: new Date().toISOString(),
    needsReview: true,
    card: { title: "Test card", description: "Test description", price: 4.5 },
    photos: [
      { role: "front", name: "front.jpg", type: "image/jpeg", dataUrl: "data:image/jpeg;base64,Zm9udA==" },
      { role: "back", name: "back.jpg", type: "image/jpeg", dataUrl: "data:image/jpeg;base64,YmFjaw==" }
    ]
  };
  const saved = await saveLegacyShapeToV2(original);
  assert.equal(saved.verified, true);
  const restored = await readV2AsLegacyShape(original.id);
  assert.equal(restored.id, original.id);
  assert.equal(restored.card.title, original.card.title);
  assert.equal(restored.needsReview, original.needsReview);
  assert.equal(restored.photos.length, 2);
  assert.equal(restored.photos[0].role, "front");
  assert.equal(restored.photos[0].dataUrl, original.photos[0].dataUrl);
  assert.equal(restored.photos[1].dataUrl, original.photos[1].dataUrl);
  assert.ok((await listV2AsLegacyShapes()).some(card => card.id === original.id));
});


test("repeated UI-style edit/save keeps the same Blob photos and card ID", async () => {
  const id = "ui-edit-save-" + crypto.randomUUID();
  const initial = { id, savedAt: new Date().toISOString(), card: { title: "Original", description: "First", price: 2 }, photos: [
    { role: "front", name: "front.jpg", type: "image/jpeg", dataUrl: "data:image/jpeg;base64,Zm9udA==" },
    { role: "back", name: "back.jpg", type: "image/jpeg", dataUrl: "data:image/jpeg;base64,YmFjaw==" }
  ]};
  await saveLegacyShapeToV2(initial);
  const edited = await readV2AsLegacyShape(id);
  edited.card.title = "Edited title";
  edited.card.description = "Updated description";
  edited.savedAt = new Date().toISOString();
  await saveLegacyShapeToV2(edited);
  const verified = await readV2AsLegacyShape(id);
  assert.equal(verified.card.title, "Edited title");
  assert.equal(verified.card.description, "Updated description");
  assert.equal(verified.photos.length, 2);
  assert.equal(verified.photos[0].dataUrl, initial.photos[0].dataUrl);
  assert.equal(verified.photos[1].dataUrl, initial.photos[1].dataUrl);
});
