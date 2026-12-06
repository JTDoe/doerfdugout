import { getStore } from "@netlify/blobs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };

async function readJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; } catch { return { raw: raw.slice(0, 500) }; }
}

export default async () => {
  try {
    const store = getStore("doerfdugout-secrets");
    const saved = await store.get("ebay-oauth", { type: "json" });
    if (!saved?.refresh_token) return new Response(JSON.stringify({ ok: false, error: "No saved eBay authorization" }), { status: 409, headers });

    const { EBAY_CLIENT_ID, EBAY_CLIENT_SECRET } = process.env;
    const basic = Buffer.from(EBAY_CLIENT_ID + ":" + EBAY_CLIENT_SECRET).toString("base64");
    const tokenResponse = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
      method: "POST",
      headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: saved.refresh_token })
    });
    const token = await readJson(tokenResponse);
    if (!tokenResponse.ok || !token.access_token) return new Response(JSON.stringify({ ok: false, stage: "token", status: tokenResponse.status, error: token.error || "token_refresh_failed" }), { status: 502, headers });

    const response = await fetch("https://api.ebay.com/sell/inventory/v1/offer/395306107011", {
      headers: { Authorization: "Bearer " + token.access_token, Accept: "application/json" }
    });
    const data = await readJson(response);
    if (!response.ok) return new Response(JSON.stringify({ ok: false, stage: "get_offer", status: response.status, errors: data.errors || data }), { status: 502, headers });

    return new Response(JSON.stringify({
      ok: true,
      offerId: data.offerId,
      sku: data.sku,
      status: data.status,
      format: data.format,
      marketplaceId: data.marketplaceId,
      listingDuration: data.listingDuration,
      auctionStartPrice: data.pricingSummary?.auctionStartPrice || null,
      published: data.status === "PUBLISHED",
      merchantLocationKey: data.merchantLocationKey
    }), { status: 200, headers });
  } catch (error) {
    console.error("eBay offer verification failed", String(error?.name || "Error"));
    return new Response(JSON.stringify({ ok: false, error: "Unexpected offer verification failure" }), { status: 500, headers });
  }
};
