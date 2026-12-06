import { getStore } from "@netlify/blobs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const merchantLocationKey = "doerfdugout-home-77316";

async function readJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; } catch { return { raw: raw.slice(0, 300) }; }
}

export default async (request) => {
  if (request.method === "GET") {
    return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>DoerfDugout location setup</title></head><body style="font:16px system-ui;background:#0b1020;color:#f8fafc;padding:32px"><main style="max-width:620px;margin:auto"><h1>Create DoerfDugout shipping location?</h1><p>This adds one enabled warehouse location to your eBay seller account using ZIP code 77316, United States. It does not publish a listing or change your existing policies.</p><form method="post"><button style="padding:12px 18px;font-size:16px">Create shipping location</button></form></main></body></html>`, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ ok: false, error: "Method not allowed" }), { status: 405, headers });
  }

  try {
    const store = getStore("doerfdugout-secrets");
    const saved = await store.get("ebay-oauth", { type: "json" });
    if (!saved?.refresh_token) {
      return new Response(JSON.stringify({ ok: false, error: "No saved eBay authorization" }), { status: 409, headers });
    }
    const { EBAY_CLIENT_ID, EBAY_CLIENT_SECRET } = process.env;
    const basic = Buffer.from(EBAY_CLIENT_ID + ":" + EBAY_CLIENT_SECRET).toString("base64");
    const tokenResponse = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
      method: "POST",
      headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: saved.refresh_token })
    });
    const token = await readJson(tokenResponse);
    if (!tokenResponse.ok || !token.access_token) {
      return new Response(JSON.stringify({ ok: false, stage: "token", status: tokenResponse.status, error: token.error || "token_refresh_failed" }), { status: 502, headers });
    }

    const auth = { Authorization: "Bearer " + token.access_token, Accept: "application/json" };
    const listResponse = await fetch("https://api.ebay.com/sell/inventory/v1/location", { headers: auth });
    const listData = await readJson(listResponse);
    if (!listResponse.ok) {
      return new Response(JSON.stringify({ ok: false, stage: "list_locations", status: listResponse.status, error: listData.errors?.[0]?.message || "request_failed" }), { status: 502, headers });
    }

    const existing = (listData.locations || []).find(x => x.merchantLocationKey === merchantLocationKey);
    if (existing) {
      return new Response(JSON.stringify({ ok: true, created: false, merchantLocationKey, message: "DoerfDugout shipping location already exists." }), { status: 200, headers });
    }

    const body = {
      name: "DoerfDugout Shipping Location",
      location: { address: { postalCode: "77316", country: "US" } },
      locationTypes: ["WAREHOUSE"],
      merchantLocationStatus: "ENABLED"
    };
    const createResponse = await fetch("https://api.ebay.com/sell/inventory/v1/location/" + encodeURIComponent(merchantLocationKey), {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const createData = await readJson(createResponse);
    if (!createResponse.ok && createResponse.status !== 204) {
      return new Response(JSON.stringify({ ok: false, stage: "create_location", status: createResponse.status, errors: createData.errors || createData }), { status: 502, headers });
    }

    return new Response(JSON.stringify({ ok: true, created: true, merchantLocationKey, postalCode: "77316", country: "US", locationType: "WAREHOUSE", message: "DoerfDugout shipping location created." }), { status: 200, headers });
  } catch (error) {
    console.error("eBay location setup failed", String(error?.name || "Error"));
    return new Response(JSON.stringify({ ok: false, error: "Unexpected location setup failure" }), { status: 500, headers });
  }
};
