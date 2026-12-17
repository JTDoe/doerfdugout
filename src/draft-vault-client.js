// Client-side transport for the Supabase-backed Draft Vault.
// Sends photo Blobs as multipart files: no Base64 conversion or browser DB writes.
export async function saveDraftToVault({ card, photos, accessCode }) {
  if (!card?.id || !Array.isArray(photos) || !photos.length) throw new Error("Card and photo files are required.");
  const form = new FormData();
  form.append("card", JSON.stringify(card));
  photos.forEach((photo, index) => {
    if (!(photo?.blob instanceof Blob)) throw new TypeError("Every Vault photo must be a Blob or File.");
    const photoId = String(photo.id || `photo-${index}`).replace(/[^A-Za-z0-9_-]/g, "");
    form.append(`photo:${photoId}`, photo.blob, photo.name || `card-${index}.${photo.blob.type === "image/png" ? "png" : photo.blob.type === "image/webp" ? "webp" : "jpg"}`);
    form.append(`side:${photoId}`, photo.side || (index === 0 ? "front" : index === 1 ? "back" : "detail"));
  });
  const response = await fetch("/.netlify/functions/draft-vault", {
    method:"POST", headers:{"x-dd-access-code":accessCode}, body:form
  });
  const result = await response.json().catch(()=>({}));
  if (!response.ok || !result.ok) throw new Error(result.error || `Draft Vault failed (HTTP ${response.status}).`);
  return result;
}
export async function listVaultDrafts(accessCode) {
  const response = await fetch("/.netlify/functions/draft-vault", {headers:{"x-dd-access-code":accessCode}});
  const result = await response.json().catch(()=>({}));
  if (!response.ok || !result.ok) throw new Error(result.error || `Draft Vault list failed (HTTP ${response.status}).`);
  return result.cards || [];
}
