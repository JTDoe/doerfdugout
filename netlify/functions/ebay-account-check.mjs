import { getStore } from "@netlify/blobs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };

async function readJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; } catch { return { raw: raw.slice(0, 300) }; }
}

export default async () => {
  try {
    const store = getStore("doerfdugout-secrets");
    const saved = await store.get("ebay-oauth", { type: "json" });
    if (!saved?.refresh_token) {
      return new Response(JSON.stringify({ ok: false, error: "No saved eBay authorization" }), { status: 409, headers });
    }

    const { EBAY_CLIENT_ID, EBAY_CLIENT_SECRET } = process.env;
    if (!EBAY_CLIENT_ID || !EBAY_CLIENT_SECRET) {
      return new Response(JSON.stringify({ ok: false, error: "Missing eBay credentials" }), { status: 500, headers });
    }

    // A refresh token inherits the scopes granted during user consent.
    // Omitting scope avoids accidentally narrowing or mismatching that grant.
    const basic = Buffer.from(EBAY_CLIENT_ID + ":" + EBAY_CLIENT_SECRET).toString("base64");
    const tokenResponse = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
      method: "POST",
      headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: saved.refresh_token
      })
    });
    const token = await readJson(tokenResponse);
    if (!tokenResponse.ok || !token.access_token) {
      return new Response(JSON.stringify({ ok: false, stage: "token", status: tokenResponse.status, error: token.error || "token_refresh_failed" }), { status: 502, headers });
    }

    const auth = { Authorization: "Bearer " + token.access_token, Accept: "application/json" };
    const endpoints = [
      ["fulfillmentPolicies", "https://api.ebay.com/sell/account/v1/fulfillment_policy?marketplace_id=EBAY_US"],
      ["paymentPolicies", "https://api.ebay.com/sell/account/v1/payment_policy?marketplace_id=EBAY_US"],
      ["returnPolicies", "https://api.ebay.com/sell/account/v1/return_policy?marketplace_id=EBAY_US"],
      ["inventoryLocations", "https://api.ebay.com/sell/inventory/v1/location"]
    ];
    const results = await Promise.all(endpoints.map(async ([key, url]) => {
      const response = await fetch(url, { headers: auth });
      const data = await readJson(response);
      if (!response.ok) {
        return { key, ok: false, status: response.status, error: data.errors?.[0]?.message || data.error || "request_failed" };
      }
      const arr = key === "fulfillmentPolicies" ? data.fulfillmentPolicies
        : key === "paymentPolicies" ? data.paymentPolicies
        : key === "returnPolicies" ? data.returnPolicies
        : data.locations;
      return {
        key, ok: true,
        count: Array.isArray(arr) ? arr.length : 0,
        items: Array.isArray(arr) ? arr.map(p => ({
          name: p.name || p.location?.name || null,
          id: p.fulfillmentPolicyId || p.paymentPolicyId || p.returnPolicyId || p.merchantLocationKey || null,
          marketplaceId: p.marketplaceId || null,
          location: p.location ? {
            city: p.location.address?.city || null,
            state: p.location.address?.stateOrProvince || null,
            postalCode: p.location.address?.postalCode || null,
            country: p.location.address?.country || null
          } : undefined
        })) : []
      };
    }));

    const ok = results.every(x => x.ok);
    return new Response(JSON.stringify({
      ok,
      checkedAt: new Date().toISOString(),
      grantedScopesStoredAtAuthorization: saved.scopes || null,
      results
    }), { status: ok ? 200 : 207, headers });
  } catch (error) {
    console.error("eBay account check failed", String(error?.name || "Error"));
    return new Response(JSON.stringify({ ok: false, error: "Unexpected account check failure" }), { status: 500, headers });
  }
};
