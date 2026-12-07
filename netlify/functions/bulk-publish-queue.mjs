import { getStore } from "@netlify/blobs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const MARKETPLACE = "EBAY_US";
const CATEGORY_ID = "261328";
const MERCHANT_LOCATION_KEY = "doerfdugout-home-77316";
const LISTING_POLICIES = {
  fulfillmentPolicyId: "405963247023",
  paymentPolicyId: "405963249023",
  returnPolicyId: "405963248023"
};
const IMAGE_HOST = /(^|\\.)ebayimg\\.com$/i;

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers });
}
function validImage(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && IMAGE_HOST.test(url.hostname);
  } catch { return false; }
}
function clean(value, max = 5000) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
async function readJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; }
  catch { return { raw: raw.slice(0, 500) }; }
}
async function ebayFetch(url, auth, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...auth, ...(options.headers || {}) } });
  const data = await readJson(response);
  return { response, data };
}
async function getEbayAuth() {
  const secrets = getStore("doerfdugout-secrets");
  const saved = await secrets.get("ebay-oauth", { type: "json" });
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
  return { Authorization: "Bearer " + token.access_token, Accept: "application/json", "Accept-Language": "en-US" };
}
function makeAspects(card) {
  const aspects = {
    "Sport": ["Baseball"], "Player/Athlete": [card.name], "Season": [card.year],
    "Set": [card.set], "Team": [card.team], "Type": ["Sports Trading Card"],
    "Year Manufactured": [card.year]
  };
  if (card.number) aspects["Card Number"] = [card.number];
  if (card.parallel) aspects["Parallel/Variety"] = [card.parallel];
  if (/\\b(RC|rookie)\\b/i.test(card.title)) aspects["Features"] = ["Rookie"];
  return Object.fromEntries(Object.entries(aspects).filter(([, values]) => values.every(Boolean)));
}
function safeJob(job) {
  const card = job?.card || {};
  const id = clean(card.id, 100);
  const format = clean(card.format, 20).toUpperCase();
  const price = Number(card.price);
  const scheduledAt = new Date(job?.scheduledAt);
  if (!id || !clean(card.name, 120) || !clean(card.title, 80) || !clean(card.description, 4000)) throw new Error("A card is missing its ID, player, title, or description.");
  if (!clean(card.year, 10) || !clean(card.set, 120) || !clean(card.number, 40) || !clean(card.team, 100)) throw new Error("Complete year, set, team, and card number before confirming the schedule.");
  if (!["Near Mint or Better","Excellent","Very Good","Good","Acceptable"].includes(clean(card.condition,40))) throw new Error("Confirm a supported card condition before scheduling.");
  if (!["AUCTION", "FIXED_PRICE"].includes(format) || !Number.isFinite(price) || price <= 0) throw new Error("A card has an invalid listing format or price.");
  if (format === "AUCTION" && clean(card.duration || "DAYS_7", 20) !== "DAYS_7") throw new Error("DoerfDugout bulk auctions must use the approved 7-day duration.");
  if (!Number.isFinite(scheduledAt.getTime())) throw new Error("A card has an invalid scheduled publishing time.");
  const photoUrls = card.photoUrls || {};
  if (!validImage(photoUrls.front) || !validImage(photoUrls.back)) throw new Error("Both front and back photos must be uploaded to eBay before confirming the schedule.");
  return {
    id, card: {
      id, name: clean(card.name, 120), year: clean(card.year, 10), set: clean(card.set, 120),
      number: clean(card.number, 40), team: clean(card.team, 100), parallel: clean(card.parallel, 100),
      title: clean(card.title, 80), description: clean(card.description, 4000),
      condition: clean(card.condition, 40), format, price, duration: format === "AUCTION" ? "DAYS_7" : "",
      photoUrls: { front: photoUrls.front, back: photoUrls.back }
    },
    scheduleType: clean(job.scheduleType, 20) || "standard",
    scheduledAt: scheduledAt.toISOString(),
    scheduledDate: /^\\d{4}-\\d{2}-\\d{2}$/.test(String(job?.scheduledDate || "")) ? String(job.scheduledDate) : scheduledAt.toISOString().slice(0, 10),
    status: "scheduled", attempts: 0, createdAt: new Date().toISOString()
  };
}

// Create and verify an eBay offer without publishing it. This function intentionally
// contains no call to the eBay /publish endpoint.
async function createHeldOffer(job, auth, offerStore) {
  const card = job.card;
  const suffix = card.id.replace(/[^A-Za-z0-9-]/g, "").slice(-32);
  const sku = "DD-" + (suffix || card.id);
  const recorded = await offerStore.get(sku, { type: "json" });
  const search = await ebayFetch("https://api.ebay.com/sell/inventory/v1/offer?sku=" + encodeURIComponent(sku) + "&marketplace_id=" + MARKETPLACE, auth);
  if (!search.response.ok) throw new Error(card.title + ": eBay could not check existing offers. No new offer was created.");
  const matches = Array.isArray(search.data.offers) ? search.data.offers : [];
  let offer = matches.find(item => recorded?.offerId && item.offerId === recorded.offerId) || (matches.length === 1 ? matches[0] : null);
  if (matches.length > 1 && !offer) throw new Error(card.title + ": multiple eBay offers exist for this card. Manual review is required.");
  if (recorded?.offerId && !offer) throw new Error(card.title + ": a previously recorded offer was not returned by eBay. No replacement was created.");
  if (recorded?.offerId && offer && offer.offerId !== recorded.offerId) throw new Error(card.title + ": the eBay offer ID does not match the saved record.");
  if (offer?.status === "PUBLISHED") throw new Error(card.title + ": this offer is already live on eBay. It cannot be added as a held draft.");
  if (!offer) {
    const conditionMap = {
      "Near Mint or Better": "USED_EXCELLENT", "Excellent": "USED_EXCELLENT",
      "Very Good": "USED_VERY_GOOD", "Good": "USED_GOOD", "Acceptable": "USED_ACCEPTABLE"
    };
    const description = card.description + "\\n\\nPlease review all photos for the exact card and its condition.";
    const inventoryItem = {
      availability: { shipToLocationAvailability: { quantity: 1 } },
      condition: conditionMap[card.condition],
      product: { title: card.title, description, imageUrls: [card.photoUrls.front, card.photoUrls.back], aspects: makeAspects(card) }
    };
    const item = await ebayFetch("https://api.ebay.com/sell/inventory/v1/inventory_item/" + encodeURIComponent(sku), auth, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE },
      body: JSON.stringify(inventoryItem)
    });
    if (!item.response.ok && item.response.status !== 204) throw new Error(item.data.errors?.[0]?.message || (card.title + ": eBay could not save the inventory item."));
    const pricingSummary = card.format === "AUCTION"
      ? { auctionStartPrice: { value: card.price.toFixed(2), currency: "USD" } }
      : { price: { value: card.price.toFixed(2), currency: "USD" } };
    const payload = {
      sku, marketplaceId: MARKETPLACE, format: card.format, categoryId: CATEGORY_ID,
      listingDescription: description, listingDuration: card.format === "AUCTION" ? "DAYS_7" : "GTC",
      pricingSummary, merchantLocationKey: MERCHANT_LOCATION_KEY, listingPolicies: LISTING_POLICIES
    };
    const created = await ebayFetch("https://api.ebay.com/sell/inventory/v1/offer", auth, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE },
      body: JSON.stringify(payload)
    });
    if (!created.response.ok || !created.data.offerId) throw new Error(created.data.errors?.[0]?.message || (card.title + ": eBay could not create the held offer."));
    offer = { offerId: created.data.offerId, status: "UNPUBLISHED" };
  }
  const verified = await ebayFetch("https://api.ebay.com/sell/inventory/v1/offer/" + encodeURIComponent(offer.offerId), auth, {
    headers: { "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE }
  });
  if (!verified.response.ok) throw new Error(card.title + ": eBay created/found the offer but verification failed. Do not recreate it.");
  if (verified.data.status === "PUBLISHED") throw new Error(card.title + ": eBay reports this offer is already published.");
  if (verified.data.status !== "UNPUBLISHED") throw new Error(card.title + ": eBay returned unexpected offer status " + String(verified.data.status || "unknown") + ".");
  const record = {
    offerId: offer.offerId, createdAt: recorded?.createdAt || new Date().toISOString(),
    cardId: card.id, title: card.title, format: card.format, price: card.price,
    status: "UNPUBLISHED", sku
  };
  await offerStore.setJSON(sku, record);
  return { offerId: offer.offerId, sku, status: "UNPUBLISHED" };
}

export default async (request) => {
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  try {
    if (!process.env.DD_APP_ACCESS_CODE) return json(503, { ok: false, error: "Publishing queue is not configured. Add DD_APP_ACCESS_CODE in Netlify environment variables." });
    const body = await request.json();
    if (body.accessCode !== process.env.DD_APP_ACCESS_CODE) return json(401, { ok: false, error: "Workspace access code is incorrect." });
    const store = getStore("doerfdugout-publish-queue");
    if (body.action === "list") {
      const { blobs = [] } = await store.list({ prefix: "job-" });
      const jobs = [];
      for (const entry of blobs) {
        const record = await store.get(entry.key, { type: "json" });
        if (record) jobs.push({ id: record.id, title: record.card?.title || record.card?.name || "Untitled card", format: record.card?.format || "", status: record.status, scheduledAt: record.scheduledAt, scheduledDate: record.scheduledDate, listingId: record.listingId || null, offerId: record.offerId || null, sku: record.sku || null, offerStatus: record.offerStatus || null, publishedAt: record.publishedAt || null, attempts: Number(record.attempts || 0), lastAttemptAt: record.lastAttemptAt || null, lastError: record.lastError || "" });
      }
      jobs.sort((a,b)=>String(a.scheduledAt||"").localeCompare(String(b.scheduledAt||"")));
      return json(200, { ok: true, jobs });
    }
    if (body.action === "cancel") {
      const ids = Array.isArray(body.ids) ? body.ids.slice(0, 40) : [];
      let cancelled = 0;
      for (const id of ids) {
        const key = "job-" + clean(id, 100);
        const record = await store.get(key, { type: "json" });
        if (record && ["scheduled", "retry"].includes(record.status)) {
          await store.setJSON(key, { ...record, status: "cancelled", cancelledAt: new Date().toISOString() });
          cancelled++;
        }
      }
      return json(200, { ok: true, cancelled });
    }
    if (!Array.isArray(body.jobs) || !body.jobs.length || body.jobs.length > 40) return json(400, { ok: false, error: "Confirm between 1 and 40 cards at a time." });

    const dailyLimit = Math.max(1, Math.min(10, Number(body.dailyLimit) || 8));
    const jobs = body.jobs.map(safeJob);
    if (new Set(jobs.map(job => job.id)).size !== jobs.length) return json(400, { ok: false, error: "The bulk order contains duplicate card IDs." });

    const all = await store.list();
    const records = [];
    for (const entry of all.blobs || []) {
      const record = await store.get(entry.key, { type: "json" });
      if (record && record.status !== "cancelled") records.push(record);
    }
    const counts = new Map();
    for (const record of records) {
      const date = record.scheduledDate || String(record.scheduledAt || "").slice(0, 10);
      if (date) counts.set(date, (counts.get(date) || 0) + 1);
    }
    for (const job of jobs) {
      const existing = await store.get("job-" + job.id, { type: "json" });
      if (existing) return json(409, { ok: false, error: "Card " + job.id + " already has a server-side publishing record. Refresh the schedule before retrying." });
      const count = counts.get(job.scheduledDate) || 0;
      if (count >= dailyLimit) return json(409, { ok: false, error: "The daily limit of " + dailyLimit + " listings would be exceeded on " + job.scheduledDate + ". Adjust the schedule and confirm again." });
      counts.set(job.scheduledDate, count + 1);
    }

    // Draft creation happens only after schedule validation. If one card fails,
    // any earlier eBay drafts remain unpublished and are safely reused on retry.
    const auth = await getEbayAuth();
    const offerStore = getStore("doerfdugout-ebay-offers");
    for (const job of jobs) {
      const held = await createHeldOffer(job, auth, offerStore);
      job.offerId = held.offerId;
      job.sku = held.sku;
      job.offerStatus = held.status;
    }
    for (const job of jobs) await store.setJSON("job-" + job.id, job, { onlyIfNew: true });
    return json(201, {
      ok: true, queued: jobs.length,
      jobs: jobs.map(job => ({ id: job.id, status: job.status, scheduledAt: job.scheduledAt, offerId: job.offerId, sku: job.sku, offerStatus: job.offerStatus })),
      message: "eBay offers were created and verified as UNPUBLISHED. They will remain held until their scheduled publishing time."
    });
  } catch (error) {
    return json(400, { ok: false, error: error.message || "Could not create held offers and save the publishing schedule." });
  }
};
