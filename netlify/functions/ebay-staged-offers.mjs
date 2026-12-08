import { getStore } from "@netlify/blobs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };

export default async (request) => {
  if (request.method !== "GET") return new Response(JSON.stringify({ ok: false, error: "Method not allowed" }), { status: 405, headers });
  try {
    const store = getStore("doerfdugout-ebay-offers");
    const list = await store.list();
    const offers = [];
    for (const entry of (list.blobs || [])) {
      const record = await store.get(entry.key, { type: "json" });
      if (!record?.offerId) continue;
      offers.push({
        sku: entry.key,
        offerId: record.offerId,
        createdAt: record.createdAt || null,
        cardId: record.cardId || null,
        title: record.title || null,
        format: record.format || null,
        price: record.price ?? null,
        status: record.status || "UNVERIFIED",
        listingId: record.listingId || null,
        publishedAt: record.publishedAt || null,
        lastError: record.lastError || null,
        lastErrorStage: record.lastErrorStage || null,
        lastErrorStatus: record.lastErrorStatus || null,
        lastErrorDetails: Array.isArray(record.lastErrorDetails) ? record.lastErrorDetails : [],
        lastAttemptAt: record.lastAttemptAt || null
      });
    }
    offers.sort((a,b)=>String(b.createdAt||"").localeCompare(String(a.createdAt||"")));
    return new Response(JSON.stringify({ ok: true, offers }), { status: 200, headers });
  } catch (error) {
    console.error("Could not load staged eBay offers", String(error?.name || "Error"));
    return new Response(JSON.stringify({ ok: false, error: "Could not load staged eBay offers." }), { status: 500, headers });
  }
};
