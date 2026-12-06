import { getStore } from "@netlify/blobs";
import https from "node:https";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const sku = "DD-OKAMOTO-BG4-TEST";
const merchantLocationKey = "doerfdugout-home-77316";
const imageUrls = [
  "https://i.imgur.com/yA9t6nM.jpg",
  "https://i.imgur.com/a0lh5D8.jpg"
];


function rawHttpsJson(urlString, method, headers, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = https.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method,
      headers: {
        ...headers,
        ...(payload ? { "Content-Length": String(payload.length) } : {})
      }
    }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", chunk => raw += chunk);
      res.on("end", () => {
        let data = {};
        try { data = raw ? JSON.parse(raw) : {}; } catch { data = { raw: raw.slice(0, 500) }; }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data, responseHeaders: res.headers });
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function readJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; } catch { return { raw: raw.slice(0, 500) }; }
}

export default async (request) => {
  if (request.method === "GET") {
    return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Stage Okamoto auction offer</title></head><body style="font:16px system-ui;background:#0b1020;color:#f8fafc;padding:32px"><main style="max-width:680px;margin:auto"><h1>Stage Kazuma Okamoto offer?</h1><p>This will create or replace the inventory record and stage an unpublished 7-day auction offer for the 2026 Topps Black Gold Kazuma Okamoto BG-4 card.</p><ul><li>Starting bid: $1.49</li><li>Photos: front and back from the supplied Imgur links</li><li>Shipping policy: Standard Envelope</li><li>Return policy: No Returns</li><li>Payment policy: Managed Payments</li><li>Inventory location: Montgomery-area ZIP 77316</li></ul><p><strong>This does not publish the listing.</strong> No publishOffer call is made.</p><form method="post"><button style="padding:12px 18px;font-size:16px">Create unpublished offer</button></form></main></body></html>`, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ ok: false, error: "Method not allowed" }), { status: 405, headers });
  }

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

    const auth = { Authorization: "Bearer " + token.access_token, Accept: "application/json" };
    const item = {
      availability: { shipToLocationAvailability: { quantity: 1 } },
      condition: "USED_EXCELLENT",
      product: {
        title: "2026 Topps Black Gold Kazuma Okamoto #BG-4 Blue Jays RC",
        description: "2026 Topps Black Gold Kazuma Okamoto insert, card #BG-4. Toronto Blue Jays. Near Mint or Better. Please review photos for card condition and details. Card pictured is the exact card you will receive.",
        imageUrls,
        aspects: {
          "Sport": ["Baseball"],
          "Player/Athlete": ["Kazuma Okamoto"],
          "Season": ["2026"],
          "Manufacturer": ["Topps"],
          "Set": ["Topps Black Gold"],
          "Team": ["Toronto Blue Jays"],
          "League": ["Major League Baseball (MLB)"],
          "Features": ["Insert", "Rookie"],
          "Card Number": ["BG-4"],
          "Type": ["Sports Trading Card"],
          "Year Manufactured": ["2026"],
          "Card Size": ["Standard"],
          "Language": ["English"],
          "Autographed": ["No"],
          "Original/Licensed Reprint": ["Original"]
        }
      }
    };
    const itemResponse = await rawHttpsJson(
      "https://api.ebay.com/sell/inventory/v1/inventory_item/" + encodeURIComponent(sku),
      "PUT",
      {
        ...auth,
        "Content-Type": "application/json",
        "Accept-Language": "en-US",
        "Content-Language": "en-US",
        "X-EBAY-C-MARKETPLACE-ID": "EBAY_US"
      },
      item
    );
    const itemData = itemResponse.data;
    if (!itemResponse.ok && itemResponse.status !== 204) return new Response(JSON.stringify({ ok: false, stage: "inventory_item", status: itemResponse.status, errors: itemData.errors || itemData }), { status: 502, headers });

    const offer = {
      sku,
      marketplaceId: "EBAY_US",
      format: "AUCTION",
      categoryId: "261328",
      listingDescription: item.product.description,
      listingDuration: "DAYS_7",
      pricingSummary: {
        auctionStartPrice: { value: "1.49", currency: "USD" }
      },
      merchantLocationKey,
      listingPolicies: {
        fulfillmentPolicyId: "405963247023",
        paymentPolicyId: "405963492023",
        returnPolicyId: "405963248023"
      }
    };
    const offerResponse = await fetch("https://api.ebay.com/sell/inventory/v1/offer", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json", "Accept-Language": "en-US", "Content-Language": "en-US" },
      body: JSON.stringify(offer)
    });
    const offerData = await readJson(offerResponse);
    if (!offerResponse.ok) return new Response(JSON.stringify({ ok: false, stage: "create_offer", status: offerResponse.status, errors: offerData.errors || offerData, inventoryItemSaved: true, sku }), { status: 502, headers });

    return new Response(JSON.stringify({
      ok: true,
      staged: true,
      published: false,
      sku,
      offerId: offerData.offerId || null,
      startingBid: "$1.49",
      duration: "7 days",
      imageCount: imageUrls.length,
      message: "Unpublished auction offer staged. No publish action was performed."
    }), { status: 201, headers });
  } catch (error) {
    console.error("eBay offer staging failed", String(error?.name || "Error"));
    return new Response(JSON.stringify({ ok: false, error: "Unexpected offer staging failure" }), { status: 500, headers });
  }
};
