import { getStore } from "@netlify/blobs";

export default async () => {
  try {
    const store = getStore("doerfdugout-secrets");
    const saved = await store.get("ebay-oauth", { type: "json" });
    if (!saved?.refresh_token) {
      return new Response(JSON.stringify({ ok: false, error: "No saved eBay refresh token" }), {
        status: 409, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
      });
    }

    const { EBAY_CLIENT_ID, EBAY_CLIENT_SECRET, EBAY_SCOPES } = process.env;
    if (!EBAY_CLIENT_ID || !EBAY_CLIENT_SECRET) {
      return new Response(JSON.stringify({ ok: false, error: "Missing eBay production credentials" }), {
        status: 500, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
      });
    }

    const basic = Buffer.from(EBAY_CLIENT_ID + ":" + EBAY_CLIENT_SECRET).toString("base64");
    const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: saved.refresh_token });
    if (EBAY_SCOPES) body.set("scope", EBAY_SCOPES);

    const response = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
      method: "POST",
      headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded" },
      body
    });
    const data = await response.json().catch(() => ({}));

    if (!response.ok || !data.access_token) {
      const error = String(data.error || "refresh_failed").replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 80);
      console.error("OAuth refresh test failed", JSON.stringify({ status: response.status, error }));
      return new Response(JSON.stringify({ ok: false, stage: "refresh", httpStatus: response.status, error }), {
        status: 502, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
      });
    }

    return new Response(JSON.stringify({
      ok: true,
      message: "Saved refresh token successfully generated a new eBay access token.",
      accessTokenExpiresIn: data.expires_in || null,
      testedAt: new Date().toISOString()
    }), {
      status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
    });
  } catch (error) {
    console.error("OAuth refresh test storage/runtime error", String(error?.name || "Error"));
    return new Response(JSON.stringify({ ok: false, error: "Storage or runtime error" }), {
      status: 500, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
    });
  }
};