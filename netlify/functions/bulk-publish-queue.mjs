import { getStore } from "@netlify/blobs";
import { isSupportedCardCondition } from "./lib/ebay-listing.js";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const MARKETPLACE = "EBAY_US";
const CATEGORY_ID = "261328";
const MERCHANT_LOCATION_KEY = "doerfdugout-home-77316";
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
  return { Authorization: "Bearer " + token.access_token, Accept: "application/json", "Accept-Language": "en-US", "Content-Language": "en-US" };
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
  if (String(card.title || "").trim().length > 80) throw new Error("eBay titles can be no longer than 80 characters. Shorten the title before scheduling.");
  if (!clean(card.year, 10) || !clean(card.set, 120) || !clean(card.number, 40) || !clean(card.team, 100)) throw new Error("Complete year, set, team, and card number before confirming the schedule.");
  if (!isSupportedCardCondition(clean(card.condition,40))) throw new Error("Confirm a supported trading-card condition before scheduling.");
  if (!["AUCTION", "FIXED_PRICE"].includes(format) || !Number.isFinite(price) || price <= 0) throw new Error("A card has an invalid listing format or price.");
  if (format === "AUCTION" && clean(card.duration || "DAYS_7", 20) !== "DAYS_7") throw new Error("DoerfDugout bulk auctions must use the approved 7-day duration.");
  if (!Number.isFinite(scheduledAt.getTime())) throw new Error("A card has an invalid scheduled publishing time.");
  const photoRefs = card.photoRefs || {};
  if (!/^card-[A-Za-z0-9_-]+-front$/.test(String(photoRefs.front || "")) || !/^card-[A-Za-z0-9_-]+-back$/.test(String(photoRefs.back || ""))) throw new Error("Both card photos must be saved securely before confirming the schedule.");
  return {
    id, card: {
      id, name: clean(card.name, 120), year: clean(card.year, 10), set: clean(card.set, 120),
      number: clean(card.number, 40), team: clean(card.team, 100), parallel: clean(card.parallel, 100),
      title: clean(card.title, 80), description: clean(card.description, 4000),
      condition: clean(card.condition, 40), format, price, duration: format === "AUCTION" ? "DAYS_7" : "", weight: clean(card.weight, 30) || "3 oz",
      shippingMethod: card.shippingMethod === "PARCEL" ? "PARCEL" : card.shippingMethod === "ENVELOPE" ? "ENVELOPE" : "",
      photoRefs: { front: photoRefs.front, back: photoRefs.back }
    },
    requiresExistingOffer: job.requiresExistingOffer === true,
    scheduleType: clean(job.scheduleType, 20) || "standard",
    scheduledAt: scheduledAt.toISOString(),
    scheduledDate: /^\d{4}-\d{2}-\d{2}$/.test(String(job?.scheduledDate || "")) ? String(job.scheduledDate) : scheduledAt.toISOString().slice(0, 10),
    status: "scheduled", attempts: 0, createdAt: new Date().toISOString()
  };
}



function addDateDays(value, days) {
  const date = new Date(String(value) + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
function shiftScheduledRecord(record, newDate) {
  const oldDate = record.scheduledDate || String(record.scheduledAt || "").slice(0, 10);
  const dayDelta = Math.round((Date.parse(newDate + "T12:00:00Z") - Date.parse(oldDate + "T12:00:00Z")) / 86400000);
  return { ...record, scheduledDate: newDate, scheduledAt: new Date(new Date(record.scheduledAt).getTime() + dayDelta * 86400000).toISOString(), updatedAt: new Date().toISOString() };
}
async function applySundayPriority(store, job, records, dailyLimit, allowOverflow) {
  let target = job.scheduledDate;
  const active = records.filter(record => ["scheduled", "retry"].includes(record.status));
  const sundayCount = date => active.filter(record => record.scheduleType === "sunday" && (record.scheduledDate || String(record.scheduledAt || "").slice(0,10)) === date && record.id !== job.id).length;
  if (sundayCount(target) >= dailyLimit && !allowOverflow) {
    for (let i = 0; i < 52; i++) {
      target = addDateDays(target, 7);
      if (sundayCount(target) < dailyLimit) break;
    }
  }
  if (sundayCount(target) >= dailyLimit && !allowOverflow) throw new Error("Sunday Priority is full for the next 52 weeks. Choose Add anyway to exceed the limit.");
  job = shiftScheduledRecord(job, target);
  const regularOnSunday = active.filter(record => record.scheduleType !== "sunday" && (record.scheduledDate || String(record.scheduledAt || "").slice(0,10)) === target).sort((a,b)=>String(a.scheduledAt).localeCompare(String(b.scheduledAt)));
  const dailyCounts = new Map();
  for (const record of active) {
    if (regularOnSunday.some(item => item.id === record.id)) continue;
    const date = record.scheduledDate || String(record.scheduledAt || "").slice(0,10);
    if (date) dailyCounts.set(date, (dailyCounts.get(date)||0)+1);
  }
  for (const record of regularOnSunday) {
    let date = addDateDays(target, 1), found = false;
    for (let i = 0; i < 60; i++, date = addDateDays(date, 1)) {
      if ((dailyCounts.get(date)||0) < dailyLimit) { found = true; break; }
    }
    if (!found) throw new Error("Could not find room to move regular queue listings out of Sunday.");
    const moved = shiftScheduledRecord(record, date);
    await store.setJSON("job-" + record.id, moved);
    const recordIndex = records.findIndex(item => item.id === record.id);
    if (recordIndex >= 0) records[recordIndex] = moved;
    dailyCounts.set(date, (dailyCounts.get(date)||0)+1);
  }
  return job;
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
        if (record) jobs.push({ id: record.id, title: record.card?.title || record.card?.name || "Untitled card", format: record.card?.format || "", card: record.card || null, requiresExistingOffer: record.requiresExistingOffer === true, scheduleType: record.scheduleType || "queue", status: record.status, scheduledAt: record.scheduledAt, scheduledDate: record.scheduledDate, listingId: record.listingId || null, offerId: record.offerId || null, sku: record.sku || null, offerStatus: record.offerStatus || null, publishedAt: record.publishedAt || null, attempts: Number(record.attempts || 0), lastAttemptAt: record.lastAttemptAt || null, lastError: record.lastError || "" });
      }
      jobs.sort((a,b)=>String(a.scheduledAt||"").localeCompare(String(b.scheduledAt||"")));
      return json(200, { ok: true, jobs });
    }
    if (body.action === "recover-overdue") {
      const ids = Array.isArray(body.ids) ? [...new Set(body.ids.map(id => clean(id, 100)))].slice(0, 40) : [];
      if (!ids.length) return json(400, { ok: false, error: "Choose the overdue cards to recover." });
      const { blobs = [] } = await store.list({ prefix: "job-" });
      const records = [];
      for (const entry of blobs) {
        const record = await store.get(entry.key, { type: "json" });
        if (record) records.push(record);
      }
      const selected = ids.map(id => records.find(record => record.id === id));
      if (selected.some(record => !record || !["scheduled", "retry"].includes(record.status) || (record.scheduleType || "queue") !== "queue")) {
        return json(409, { ok: false, error: "One or more selected cards are no longer regular scheduled listings. Refresh the schedule and try again." });
      }
      const dailyLimit = Math.max(1, Math.min(10, Number(body.dailyLimit) || 8));
      const active = records.filter(record => ["scheduled", "retry"].includes(record.status) && !ids.includes(record.id) && (record.scheduleType || "queue") === "queue");
      const counts = new Map();
      for (const record of active) {
        const date = record.scheduledDate || String(record.scheduledAt || "").slice(0, 10);
        if (date) counts.set(date, (counts.get(date) || 0) + 1);
      }
      let candidate = addDateDays(new Date().toISOString().slice(0, 10), 1);
      const moved = [];
      for (const record of selected) {
        let found = false;
        for (let i = 0; i < 120; i++) {
          if ((counts.get(candidate) || 0) < dailyLimit) { found = true; break; }
          candidate = addDateDays(candidate, 1);
        }
        if (!found) return json(409, { ok: false, error: "No available queue space was found in the next 120 days." });
        const updated = shiftScheduledRecord(record, candidate);
        await store.setJSON("job-" + record.id, updated);
        moved.push({ id: updated.id, title: updated.card?.title || updated.card?.name || "Untitled card", scheduledAt: updated.scheduledAt, scheduledDate: updated.scheduledDate });
        counts.set(candidate, (counts.get(candidate) || 0) + 1);
        if ((counts.get(candidate) || 0) >= dailyLimit) candidate = addDateDays(candidate, 1);
      }
      return json(200, { ok: true, recovered: moved.length, jobs: moved, message: "Only the selected overdue regular queue cards were moved into dates with available capacity. Existing schedule entries were left unchanged." });
    }
    if (body.action === "update") {
      if (!Array.isArray(body.jobs) || body.jobs.length !== 1) return json(400, { ok: false, error: "Update one scheduled card at a time." });
      let job = safeJob(body.jobs[0]);
      const key = "job-" + job.id;
      const existing = await store.get(key, { type: "json" });
      if (!existing || !["scheduled", "retry"].includes(existing.status)) return json(409, { ok: false, error: "This listing has already started publishing or is no longer editable." });
      const { blobs = [] } = await store.list({ prefix: "job-" });
      const records = [];
      for (const entry of blobs) {
        if (entry.key === key) continue;
        const record = await store.get(entry.key, { type: "json" });
        if (record && ["scheduled", "retry"].includes(record.status)) records.push(record);
      }
      const dailyLimit = Math.max(1, Math.min(10, Number(body.dailyLimit) || 8));
      if (job.scheduleType === "sunday") job = await applySundayPriority(store, job, records, dailyLimit, body.allowSundayOverflow === true);
      else if (job.scheduleType === "queue") {
        const count = records.filter(record => (record.scheduleType || "queue") === "queue" && (record.scheduledDate || String(record.scheduledAt || "").slice(0,10)) === job.scheduledDate).length;
        if (count >= dailyLimit) return json(409, { ok: false, error: "The daily limit of " + dailyLimit + " queued listings would be exceeded on " + job.scheduledDate + "." });
      }
      await store.setJSON(key, { ...job, status: "scheduled", attempts: existing.attempts || 0, createdAt: existing.createdAt, updatedAt: new Date().toISOString() });
      return json(200, { ok: true, updated: true, scheduledAt: job.scheduledAt, scheduledDate: job.scheduledDate, message: "Your schedule was updated. No eBay listing has been created yet." });
    }
    if (body.action === "cancel") {
      const ids = Array.isArray(body.ids) ? body.ids.slice(0, 40) : [];
      let cancelled = 0;
      let notCancelled = 0;
      for (const id of ids) {
        const key = "job-" + clean(id, 100);
        const record = await store.get(key, { type: "json" });
        if (record && ["scheduled", "retry"].includes(record.status)) {
          await store.setJSON(key, { ...record, status: "cancelled", cancelledAt: new Date().toISOString() });
          cancelled++;
        } else if (record) notCancelled++;
      }
      return json(200, { ok: true, cancelled, notCancelled });
    }
    if (!Array.isArray(body.jobs) || !body.jobs.length || body.jobs.length > 40) return json(400, { ok: false, error: "Confirm between 1 and 40 cards at a time." });

    const dailyLimit = Math.max(1, Math.min(10, Number(body.dailyLimit) || 8));
    const jobs = body.jobs.map(safeJob);
    if (new Set(jobs.map(job => job.id)).size !== jobs.length) return json(400, { ok: false, error: "The bulk order contains duplicate card IDs." });

    const all = await store.list();
    const records = [];
    for (const entry of all.blobs || []) {
      const record = await store.get(entry.key, { type: "json" });
      if (record && !["cancelled", "published", "failed"].includes(record.status)) records.push(record);
    }
    const counts = new Map();
    for (const record of records) {
      const date = record.scheduledDate || String(record.scheduledAt || "").slice(0, 10);
      if (date && (record.scheduleType || "queue") === "queue") counts.set(date, (counts.get(date) || 0) + 1);
    }
    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i];
      const existing = await store.get("job-" + job.id, { type: "json" });
      if (existing) return json(409, { ok: false, error: "Card " + job.id + " already has a server-side publishing record. Refresh the schedule before retrying." });
      if (job.scheduleType === "sunday") {
        jobs[i] = await applySundayPriority(store, job, records, dailyLimit, body.allowSundayOverflow === true);
        records.push(jobs[i]);
      } else if (job.scheduleType === "queue") {
        const count = counts.get(job.scheduledDate) || 0;
        if (count >= dailyLimit) return json(409, { ok: false, error: "The daily limit of " + dailyLimit + " queued listings would be exceeded on " + job.scheduledDate + ". Adjust the schedule and confirm again." });
        counts.set(job.scheduledDate, count + 1);
        records.push(job);
      } else {
        // Immediate publish and other non-queue modes do not consume daily queue capacity.
        records.push(job);
      }
    }

    // Save the schedule in DoerfDugout only. Do not create an eBay inventory item
    // or offer until the scheduled publisher claims this job at its due time.
    for (const job of jobs) {
      await store.setJSON("job-" + job.id, job, { onlyIfNew: true });
    }
    return json(201, {
      ok: true, queued: jobs.length,
      jobs: jobs.map(job => ({ id: job.id, status: job.status, scheduledAt: job.scheduledAt, scheduledDate: job.scheduledDate })),
      message: "Cards are saved in your DoerfDugout schedule. Nothing has been created in eBay yet."
    });
  } catch (error) {
    return json(400, { ok: false, error: error.message || "Could not save the publishing schedule." });
  }
};
