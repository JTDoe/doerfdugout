import { getStore } from "@netlify/blobs";
import { getEbayAuth, publishOne } from "./publish-scheduled-cards.mjs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
function json(status, body) { return new Response(JSON.stringify(body), { status, headers }); }

export default async (request) => {
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed." });
  try {
    if (!process.env.DD_APP_ACCESS_CODE) return json(503, { ok: false, error: "Publishing queue is not configured." });
    const body = await request.json();
    if (body.accessCode !== process.env.DD_APP_ACCESS_CODE) return json(401, { ok: false, error: "Workspace access code is incorrect." });
    const id = String(body.id || "").trim().slice(0, 100);
    if (!id) return json(400, { ok: false, error: "Choose a scheduled card to publish." });
    const queueStore = getStore("doerfdugout-publish-queue");
    const offerStore = getStore("doerfdugout-ebay-offers");
    const photoStore = getStore("doerfdugout-card-photos");
    const key = "job-" + id;
    const loaded = await queueStore.getWithMetadata(key, { type: "json" });
    const job = loaded?.data;
    if (!job || !["scheduled", "retry"].includes(job.status)) return json(409, { ok: false, error: "This card is not available for immediate publishing. Refresh the schedule and check its status." });
    const lockedAt = new Date().toISOString();
    const claimed = { ...job, status: "publishing", lockedAt, scheduleType: "instant", scheduledAt: lockedAt, scheduledDate: lockedAt.slice(0, 10), lastAttemptAt: lockedAt };
    try { await queueStore.setJSON(key, claimed, { onlyIfMatch: loaded.etag }); }
    catch { return json(409, { ok: false, error: "Another publishing process already claimed this card. Refresh the schedule before trying again." }); }
    try {
      const auth = await getEbayAuth();
      await publishOne(claimed, auth, offerStore, queueStore, photoStore, key);
      const result = await queueStore.get(key, { type: "json" });
      return json(200, { ok: true, status: result?.status || "published", listingId: result?.listingId || null, publishedAt: result?.publishedAt || null, message: "eBay publishing completed. Refresh the schedule to confirm the listing." });
    } catch (error) {
      const latest = await queueStore.get(key, { type: "json" }) || claimed;
      await queueStore.setJSON(key, { ...latest, status: "retry", attempts: Number(latest.attempts || 0) + 1, lastError: String(error.message || "Immediate publishing failed").slice(0, 400), nextAttemptAt: null, lastAttemptAt: new Date().toISOString(), lockedAt: null });
      return json(502, { ok: false, error: String(error.message || "eBay publishing failed").slice(0, 400), queuedForRetry: true });
    }
  } catch (error) {
    return json(400, { ok: false, error: error.message || "Could not publish this listing now." });
  }
};
