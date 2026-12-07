import { getStore } from "@netlify/blobs";

export default async () => {
  try {
    const store = getStore("doerfdugout-secrets");
    const saved = await store.get("ebay-oauth", { type: "json" });
    return new Response(JSON.stringify({
      connected: Boolean(saved?.refresh_token),
      savedAt: saved?.saved_at || null,
      refreshTokenExpiresIn: saved?.refresh_token_expires_in || null,
      fulfillmentAuthorized: String(saved?.scopes || "").includes("sell.fulfillment"),
      inquiryAuthorized: String(saved?.scopes || "").includes("sell.inquiry.read") && String(saved?.scopes || "").includes("sell.inquiry")
    }), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  } catch {
    return new Response(JSON.stringify({ connected: false, error: "Storage unavailable" }), {
      status: 500,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
};