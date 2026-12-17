import test from "node:test";
import assert from "node:assert/strict";
import { dataUrlToBlob } from "./intake-compat.js";

test("compat bridge converts existing JPEG data URLs into photo Blobs", async () => {
  const blob = dataUrlToBlob("data:image/jpeg;base64,aGVsbG8=");
  assert.equal(blob.type, "image/jpeg");
  assert.equal(blob.size, 5);
  assert.equal(await blob.text(), "hello");
});
test("compat bridge rejects malformed/non-data photo values", () => {
  assert.throws(() => dataUrlToBlob("https://example.com/photo.jpg"), /data URL/);
});
