import { getStore } from "@netlify/blobs";
import { buildInventoryItem, buildOfferPayload, isSupportedCardCondition, resolveListingPolicies } from "./lib/ebay-listing.js";

const MARKETPLACE = "EBAY_US";

async function readJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; }
  catch { return { raw: raw.slice(0, 500) }; }
}
function makeAspects(card) {
  const aspects = {
    "Sport": ["Baseball"], "Player/Athlete": [card.name], "Season": [card.year],
    "Set": [card.set], "Team": [card.team],
    "Type": ["Sports Trading Card"], "Year Manufactured": [card.year]
  };
  if (card.number) aspects["Card Number"] = [card.number];
  if (card.parallel) aspects["Parallel/Variety"] = [card.parallel];
  if (/\b(RC|rookie)\b/i.test(card.title)) aspects["Features"] = ["Rookie"];
  return Object.fromEntries(Object.entries(aspects).filter(([, values]) => values.every(Boolean)));
}
export async function getEbayAuth() {
  const secretStore = getStore("doerfdugout-secrets");
  const saved = await secretStore.get("ebay-oauth", { type: "json" });
  if (!saved?.refresh_token) throw new Error("No saved eBay authorization.");
  const { EBAY_CLIENT_ID, EBAY_CLIENT_SECRET } = process.env;
  if (!EBAY_CLIENT_ID || !EBAY_CLIENT_SECRET) throw new Error("eBay credentials are not configured.");
  const basic = Buffer.from(EBAY_CLIENT_ID + ":" + EBAY_CLIENT_SECRET).toString("base64");
  const response = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
    method: "POST",
    headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: saved.refresh_token })
  });
  const token = await readJson(response);
  if (!response.ok || !token.access_token) throw new Error(token.error || "eBay authorization refresh failed.");
  return { Authorization: "Bearer " + token.access_token, Accept: "application/json", "Accept-Language": "en-US", "Content-Language": "en-US" };
}
async function ebayFetch(url, auth, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...auth, ...(options.headers || {}) } });
  const data = await readJson(response);
  return { response, data };
}
async function uploadScheduledPhoto(photoStore, ref, auth) {
  const saved = await photoStore.get(ref, { type: "json" });
  if (!saved?.imageBase64 || !saved?.contentType) throw new Error("A saved card photo is missing. The listing was not published.");
  const bytes = Buffer.from(saved.imageBase64, "base64");
  const form = new FormData();
  form.append("image", new Blob([bytes], { type: saved.contentType }), ref + ".jpg");
  const response = await fetch("https://apim.ebay.com/commerce/media/v1_beta/image/create_image_from_file", {
    method: "POST", headers: { Authorization: auth.Authorization, Accept: "application/json" }, body: form
  });
  const data = await readJson(response);
  if (!response.ok || !data.imageUrl) throw new Error(data.errors?.[0]?.message || "eBay could not upload a saved card photo.");
  return data.imageUrl;
}
export async function publishOne(job, auth, offerStore, queueStore, photoStore, key) {
  const card = job.card;
  if (!card || !isSupportedCardCondition(card.condition)) throw new Error("Card condition is missing or unsupported.");
  if (!card.photoRefs?.front || !card.photoRefs?.back) throw new Error("Both saved card photos are required.");
  if (!card.photoUrls?.front || !card.photoUrls?.back) {
    const front = await uploadScheduledPhoto(photoStore, card.photoRefs.front, auth);
    const back = await uploadScheduledPhoto(photoStore, card.photoRefs.back, auth);
    card.photoUrls = { front, back };
    await queueStore.setJSON(key, { ...job, card, status: "publishing", lastAttemptAt: new Date().toISOString() });
  }
  const suffix = card.id.replace(/[^A-Za-z0-9-]/g, "").slice(-32);
  const sku = "DD-" + (suffix || card.id);
  const recorded = await offerStore.get(sku, { type: "json" });
  const search = await ebayFetch("https://api.ebay.com/sell/inventory/v1/offer?sku=" + encodeURIComponent(sku) + "&marketplace_id=" + MARKETPLACE, auth);
  // eBay returns 204 No Content when the SKU has no existing offers. That is a
  // valid empty result for a new card, not a publishing failure.
  // A 404 from the SKU offer search can mean this SKU has no offer yet.
  // Treat it as an empty result only when DoerfDugout has no previously
  // recorded offer ID to protect. If an ID was recorded, the checks below
  // deliberately stop and require manual review rather than creating a duplicate.
  const noRecordedOffer = !recorded?.offerId && !job.offerId;
  if (!search.response.ok && search.response.status !== 204 && !(search.response.status === 404 && noRecordedOffer)) {
    const detail = search.data.errors?.[0]?.message || search.data.error || search.data.message || "No additional detail returned by eBay.";
    throw new Error("eBay offer lookup failed (HTTP " + search.response.status + "): " + String(detail).slice(0, 240));
  }
  const matches = Array.isArray(search.data.offers) ? search.data.offers : [];
  let offer = matches.find(item => recorded?.offerId && item.offerId === recorded.offerId) || (matches.length === 1 ? matches[0] : null);
  if (matches.length > 1 && !offer) throw new Error("Multiple eBay offers were found for this SKU. Manual review is required.");
  if (recorded?.offerId && !offer) throw new Error("A prior offer ID is recorded but eBay did not return it by SKU. No replacement offer was created; manual review is required.");
  if (recorded?.offerId && offer && offer.offerId !== recorded.offerId) throw new Error("A different offer was found for this SKU. Manual review is required.");
  if (job.offerId && (!offer || offer.offerId !== job.offerId)) {
    throw new Error("A saved eBay offer ID could not be matched to the card. Manual review is required.");
  }
  if (!offer && job.requiresExistingOffer === true) {
    throw new Error("The existing eBay draft could not be positively matched to this card. No replacement offer was created; check your eBay drafts before retrying.");
  }
  if (!offer) {
    const shippingMethod = card.shippingMethod === "PARCEL" ? "PARCEL" : card.shippingMethod === "ENVELOPE" ? "ENVELOPE" : "";
    if (!shippingMethod) throw new Error("Choose a shipping method before the scheduled listing can be published.");
    const listingPolicies = await resolveListingPolicies(auth, shippingMethod);
    const { description, inventoryItem } = buildInventoryItem(card);
    const item = await ebayFetch("https://api.ebay.com/sell/inventory/v1/inventory_item/" + encodeURIComponent(sku), auth, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE },
      body: JSON.stringify(inventoryItem)
    });
    if (!item.response.ok && item.response.status !== 204) throw new Error(item.data.errors?.[0]?.message || "eBay could not save the inventory item.");
    const created = await ebayFetch("https://api.ebay.com/sell/inventory/v1/offer", auth, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE },
      body: JSON.stringify(buildOfferPayload(card, sku, description, listingPolicies))
    });
    if (!created.response.ok || !created.data.offerId) throw new Error(created.data.errors?.[0]?.message || "eBay could not create the scheduled offer.");
    offer = { offerId: created.data.offerId, status: "UNPUBLISHED" };
    // Checkpoint the offer ID before publication. Retries must reuse this offer.
    await offerStore.setJSON(sku, { offerId: offer.offerId, createdAt: new Date().toISOString(), cardId: card.id, title: card.title, format: card.format, price: card.price, status: "UNPUBLISHED", sku });
    await queueStore.setJSON(key, { ...job, offerId: offer.offerId, sku, offerStatus: "UNPUBLISHED", status: "publishing", lastAttemptAt: new Date().toISOString() });
  }
  const verified = await ebayFetch("https://api.ebay.com/sell/inventory/v1/offer/" + encodeURIComponent(offer.offerId), auth, {
    headers: { "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE }
  });
  if (!verified.response.ok) throw new Error(verified.data.errors?.[0]?.message || "eBay could not verify the scheduled offer.");
  offer = verified.data;
  if (offer.status !== "UNPUBLISHED" && offer.status !== "PUBLISHED") {
    throw new Error("The scheduled eBay offer is in an unexpected state (" + String(offer.status || "unknown") + "). Manual review is required.");
  }

  if (offer.status === "PUBLISHED") {
    const record = { ...job, status: "published", offerId: offer.offerId, listingId: offer.listingId || null, publishedAt: new Date().toISOString(), lastError: "" };
    await queueStore.setJSON(key, record);
    await offerStore.setJSON(sku, { ...(recorded || {}), offerId: offer.offerId, cardId: card.id, title: card.title, format: card.format, price: card.price, status: "PUBLISHED", listingId: record.listingId, publishedAt: record.publishedAt });
    return;
  }

  await queueStore.setJSON(key, { ...job, status: "publishing", offerId: offer.offerId, sku, lastAttemptAt: new Date().toISOString() });
  const published = await ebayFetch("https://api.ebay.com/sell/inventory/v1/offer/" + encodeURIComponent(offer.offerId) + "/publish", auth, {
    method: "POST", headers: { "Content-Type": "application/json", "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE }, body: "{}"
  });
  if (!published.response.ok) throw new Error(published.data.errors?.[0]?.message || "eBay did not confirm publication.");
  let listingId = published.data.listingId || null;
  // The publish response can omit listingId even when publication succeeds.
  // Read the offer back from eBay and persist the canonical listing ID.
  if (!listingId) {
    const confirmed = await ebayFetch("https://api.ebay.com/sell/inventory/v1/offer/" + encodeURIComponent(offer.offerId), auth, {
      headers: { "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE }
    });
    if (confirmed.response.ok) listingId = confirmed.data.listingId || null;
  }
  const publishedAt = new Date().toISOString();
  await queueStore.setJSON(key, { ...job, status: "published", offerId: offer.offerId, sku, listingId, publishedAt, lastError: "" });
  await offerStore.setJSON(sku, { offerId: offer.offerId, createdAt: recorded?.createdAt || publishedAt, cardId: card.id, title: card.title, format: card.format, price: card.price, status: "PUBLISHED", listingId, publishedAt });
}

async function updateHeartbeat(controlStore, fields) {
  const current = await controlStore.get("settings", { type: "json" }) || { enabled: false };
  await controlStore.setJSON("settings", { ...current, ...fields });
}

export default async () => {
  const controlStore = getStore("doerfdugout-publish-control");
  const startedAt = new Date().toISOString();
  try {
    const control = await controlStore.get("settings", { type: "json" });
    if (control?.enabled !== true) {
      await updateHeartbeat(controlStore, {
        lastSchedulerRunAt: startedAt,
        lastSchedulerStatus: "paused",
        lastSchedulerMessage: "Scheduler checked; automatic publishing is paused.",
        lastSchedulerDueCount: 0
      });
      return;
    }
    await updateHeartbeat(controlStore, {
      lastSchedulerRunAt: startedAt,
      lastSchedulerStatus: "running",
      lastSchedulerMessage: "Scheduler is checking for due listings."
    });
    const queueStore = getStore("doerfdugout-publish-queue");
    const offerStore = getStore("doerfdugout-ebay-offers");
    const photoStore = getStore("doerfdugout-card-photos");
    const { blobs = [] } = await queueStore.list({ prefix: "job-" });
    const now = Date.now();
    // Repair older published records that were saved without listingId.
    // This is read-only against eBay and does not create or republish listings.
    const needsLinkRepair = [];
    for (const entry of blobs) {
      const record = await queueStore.get(entry.key, { type: "json" });
      if (record?.status === "published" && !record.listingId) needsLinkRepair.push({ key: entry.key, record });
    }
    let auth;
    if (needsLinkRepair.length) {
      auth = await getEbayAuth();
      for (const item of needsLinkRepair) {
        try {
          const record = item.record;
          const cardId = String(record.card?.id || record.id || "");
          const sku = record.sku || ("DD-" + cardId.replace(/[^A-Za-z0-9-]/g, "").slice(-32));
          const savedOffer = sku ? await offerStore.get(sku, { type: "json" }) : null;
          let offerId = record.offerId || savedOffer?.offerId || "";
          let offerData = null;
          if (offerId) {
            const result = await ebayFetch("https://api.ebay.com/sell/inventory/v1/offer/" + encodeURIComponent(offerId), auth, {
              headers: { "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE }
            });
            if (result.response.ok) offerData = result.data;
          } else if (sku) {
            const result = await ebayFetch("https://api.ebay.com/sell/inventory/v1/offer?sku=" + encodeURIComponent(sku) + "&marketplace_id=" + MARKETPLACE, auth, {
              headers: { "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE }
            });
            const matches = Array.isArray(result.data.offers) ? result.data.offers : [];
            if (result.response.ok && matches.length === 1) { offerData = matches[0]; offerId = matches[0].offerId || ""; }
          }
          if (offerData?.status === "PUBLISHED" && offerData.listingId) {
            const repaired = { ...record, offerId: offerId || offerData.offerId, sku, listingId: offerData.listingId };
            await queueStore.setJSON(item.key, repaired);
            if (sku) await offerStore.setJSON(sku, { ...(savedOffer || {}), offerId: repaired.offerId, cardId, title: record.card?.title || record.title, status: "PUBLISHED", listingId: offerData.listingId, publishedAt: record.publishedAt || savedOffer?.publishedAt || new Date().toISOString() });
          }
        } catch {}
      }
    }
    const due = [];
    for (const entry of blobs) {
      const loaded = await queueStore.getWithMetadata(entry.key, { type: "json" });
      const job = loaded?.data;
      if (!job || !["scheduled", "retry", "publishing"].includes(job.status) || new Date(job.scheduledAt).getTime() > now) continue;
      if (job.status === "publishing" && (!job.lockedAt || now - new Date(job.lockedAt).getTime() < 10 * 60 * 1000)) continue;
      if (job.nextAttemptAt && new Date(job.nextAttemptAt).getTime() > now) continue;
      try {
        const lockedAt = new Date().toISOString();
        await queueStore.setJSON(entry.key, { ...job, status: "publishing", lockedAt }, { onlyIfMatch: loaded.etag });
        due.push({ key: entry.key, job: { ...job, status: "publishing", lockedAt } });
      } catch {}
      if (due.length >= 3) break;
    }
    if (!due.length) {
      await updateHeartbeat(controlStore, {
        lastSchedulerStatus: "completed",
        lastSchedulerMessage: "Scheduler checked; no listings are due.",
        lastSchedulerDueCount: 0
      });
      return;
    }
    try { auth = auth || await getEbayAuth(); }
    catch (error) {
      for (const item of due) await queueStore.setJSON(item.key, { ...item.job, status: "retry", attempts: Number(item.job.attempts || 0) + 1, lastError: error.message, nextAttemptAt: new Date(Date.now() + 5 * 60 * 1000).toISOString() });
      await updateHeartbeat(controlStore, {
        lastSchedulerStatus: "error",
        lastSchedulerMessage: "Due listings were held for retry because eBay authorization could not be refreshed.",
        lastSchedulerDueCount: due.length
      });
      return;
    }
    let publishedCount = 0, failedCount = 0;
    for (const { key, job } of due) {
      try {
        await publishOne(job, auth, offerStore, queueStore, photoStore, key);
        publishedCount++;
      } catch (error) {
        failedCount++;
        const attempts = Number(job.attempts || 0) + 1;
        const permanent = attempts >= 8;
        const delayMinutes = Math.min(60, Math.pow(2, Math.min(attempts, 6)));
        await queueStore.setJSON(key, {
          ...job, status: permanent ? "failed" : "retry", attempts,
          lastError: String(error.message || "Publishing failed").slice(0, 400),
          nextAttemptAt: permanent ? null : new Date(Date.now() + delayMinutes * 60 * 1000).toISOString(),
          lastAttemptAt: new Date().toISOString()
        });
      }
    }
    await updateHeartbeat(controlStore, {
      lastSchedulerStatus: failedCount ? "completed_with_errors" : "completed",
      lastSchedulerMessage: failedCount
        ? "Scheduler checked " + due.length + " due listing(s); " + failedCount + " need attention or retry."
        : "Scheduler checked " + due.length + " due listing(s); " + publishedCount + " processed successfully.",
      lastSchedulerDueCount: due.length
    });
  } catch (error) {
    await updateHeartbeat(controlStore, {
      lastSchedulerStatus: "error",
      lastSchedulerMessage: String(error.message || "Scheduler encountered an error.").slice(0, 240)
    });
    throw error;
  }
};

// Once a day at 7:30 PM Central Standard Time. Netlify cron is UTC, so this is 01:30 UTC.
// During daylight time this runs at 6:30 PM Central. Immediate Publish still publishes on demand.
export const config = { schedule: "30 1 * * *" };
