import { getStore } from "@netlify/blobs";

const API = "https://api.ebay.com/commerce/notification/v1";
const AUTH = "https://api.ebay.com/identity/v1/oauth2/token";
const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
function json(status, body) { return new Response(JSON.stringify(body), { status, headers }); }
async function parse(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; } catch { return { message: raw.slice(0, 500) }; }
}
async function userToken(saved) {
  const basic = Buffer.from(process.env.EBAY_CLIENT_ID + ":" + process.env.EBAY_CLIENT_SECRET).toString("base64");
  const response = await fetch(AUTH, {
    method: "POST",
    headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: saved.refresh_token,
      scope: saved.scopes || "https://api.ebay.com/oauth/api_scope/commerce.notification.subscription"
    })
  });
  const data = await parse(response);
  if (!response.ok || !data.access_token) throw new Error("Could not refresh eBay authorization. Reconnect eBay if necessary.");
  return data.access_token;
}
export default async request => {
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed." });
  if ((request.headers.get("x-dd-access-code") || "") !== process.env.DD_APP_ACCESS_CODE || !process.env.DD_APP_ACCESS_CODE) return json(401, { ok: false, error: "Enter your DoerfDugout workspace access code." });
  try {
    const configStore = getStore("doerfdugout-notification-config");
    const config = await configStore.get("setup", { type: "json" }) || {};
    const saved = await getStore("doerfdugout-secrets").get("ebay-oauth", { type: "json" });
    if (!saved?.refresh_token) throw new Error("eBay is not connected.");
    const token = await userToken(saved);
    let subscriptionId = config.subscriptionId || "";
    if (!subscriptionId && config.destinationId) {
      const listResponse = await fetch(API + "/subscription", {
        headers: { Authorization: "Bearer " + token, Accept: "application/json" }
      });
      const listData = await parse(listResponse);
      if (!listResponse.ok) throw new Error("Could not look up the active eBay subscription: " + (listData.message || "HTTP " + listResponse.status));
      const subscriptions = Array.isArray(listData.subscriptions) ? listData.subscriptions : [];
      const found = subscriptions.find(item => item.topicId === "ORDER_INQUIRY_ACTIVITY" && item.destinationId === config.destinationId && item.status === "ENABLED");
      subscriptionId = found?.subscriptionId || "";
      if (subscriptionId) await configStore.setJSON("setup", { ...config, subscriptionId, subscriptionStatus: "ENABLED", recoveredAt: new Date().toISOString() });
    }
    if (!subscriptionId) throw new Error("The app has no saved subscription ID, and eBay's subscription list did not return an enabled ORDER_INQUIRY_ACTIVITY subscription for this destination. Run Connect eBay claim alerts again; if it still fails, the setup function must be corrected.");
    const response = await fetch(API + "/subscription/" + encodeURIComponent(subscriptionId) + "/test", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, Accept: "application/json" }
    });
    const data = await parse(response);
    if (!response.ok) {
      const detail = data.errors?.map(e => [e.errorId,e.message,e.longMessage].filter(Boolean).join(" | ")).join("; ") || data.message || "HTTP " + response.status;
      throw new Error("eBay test notification failed: " + detail);
    }
    return json(200, { ok: true, message: "eBay accepted the test notification request. Refresh claims in a moment to confirm delivery.", requestedAt: new Date().toISOString() });
  } catch (error) {
    console.error("eBay notification test failed", String(error?.message || error).slice(0, 300));
    return json(502, { ok: false, error: String(error?.message || error).slice(0, 500) });
  }
};
