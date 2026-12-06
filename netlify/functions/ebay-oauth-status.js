import { getStore } from "@netlify/blobs";

export const handler = async () => {
  try {
    const store = getStore("doerfdugout-secrets");
    const saved = await store.get("ebay-oauth", { type: "json" });
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      body: JSON.stringify({ connected: Boolean(saved?.refresh_token), savedAt: saved?.saved_at || null, refreshTokenExpiresIn: saved?.refresh_token_expires_in || null }),
    };
  } catch {
    return { statusCode: 500, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ connected: false, error: "Storage unavailable" }) };
  }
};