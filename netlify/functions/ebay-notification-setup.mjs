import crypto from "node:crypto";
import { getStore } from "@netlify/blobs";

const API = "https://api.ebay.com/commerce/notification/v1";
const AUTH = "https://api.ebay.com/identity/v1/oauth2/token";
const EMAIL = "jordendoerflinger@gmail.com";
const TOPIC = "ORDER_INQUIRY_ACTIVITY";
const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };

function json(status, body) { return new Response(JSON.stringify(body), { status, headers }); }
async function parse(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; } catch { return { message: raw.slice(0, 500) }; }
}
async function call(path, token, method = "GET", body) {
  const response = await fetch(API + path, {
    method,
    headers: { Authorization: "Bearer " + token, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await parse(response);
  if (!response.ok) {
    const detail = data.errors?.map(e => [e.errorId, e.domain, e.category, e.message, e.longMessage].filter(Boolean).join(" | ")).join("; ")
      || data.error_description || data.error || data.message || JSON.stringify(data).slice(0, 700)
      || ("HTTP " + response.status);
    throw new Error("eBay Notification API " + method + " " + path + " failed (HTTP " + response.status + "): " + detail);
  }
  return data;
}
async function appToken() {
  const basic = Buffer.from(process.env.EBAY_CLIENT_ID + ":" + process.env.EBAY_CLIENT_SECRET).toString("base64");
  const response = await fetch(AUTH, {
    method: "POST",
    headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "https://api.ebay.com/oauth/api_scope" })
  });
  const data = await parse(response);
  if (!response.ok || !data.access_token) throw new Error("Could not obtain eBay application token.");
  return data.access_token;
}
async function userToken(saved) {
  const basic = Buffer.from(process.env.EBAY_CLIENT_ID + ":" + process.env.EBAY_CLIENT_SECRET).toString("base64");
  const response = await fetch(AUTH, {
    method: "POST",
    headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: saved.refresh_token,
      scope: saved.scopes || "https://api.ebay.com/oauth/api_scope https://api.ebay.com/oauth/api_scope/sell.inquiry https://api.ebay.com/oauth/api_scope/sell.inquiry.read https://api.ebay.com/oauth/api_scope/commerce.notification.subscription"
    })
  });
  const data = await parse(response);
  if (!response.ok || !data.access_token) throw new Error("Could not refresh eBay seller authorization. Reconnect eBay and try again.");
  return data.access_token;
}
function safeError(error) { return String(error?.message || error).replace(/[\r\n]/g, " ").slice(0, 500); }

export default async request => {
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed." });
  const supplied = request.headers.get("x-dd-access-code") || "";
  if (!process.env.DD_APP_ACCESS_CODE || supplied !== process.env.DD_APP_ACCESS_CODE) return json(401, { ok: false, error: "Enter your DoerfDugout workspace access code." });
  try {
    if (!process.env.EBAY_CLIENT_ID || !process.env.EBAY_CLIENT_SECRET) throw new Error("eBay app credentials are not configured in Netlify.");
    const secretStore = getStore("doerfdugout-secrets");
    const saved = await secretStore.get("ebay-oauth", { type: "json" });
    if (!saved?.refresh_token) throw new Error("eBay is not connected. Reconnect eBay first.");
    const endpoint = process.env.EBAY_NOTIFICATION_ENDPOINT || (new URL(request.url).origin + "/.netlify/functions/ebay-inquiry-notification");
    if (!endpoint.startsWith("https://")) throw new Error("The notification endpoint must use HTTPS.");
    const notificationStore = getStore("doerfdugout-notification-config");
    const prior = await notificationStore.get("setup", { type: "json" }) || {};
    const applicationToken = await appToken();
    const sellerToken = await userToken(saved);

    await call("/config", applicationToken, "PUT", { alertEmail: EMAIL });

    const destinationList = await call("/destination", applicationToken);
    let destination = (destinationList.destinations || []).find(item => item.deliveryConfig?.endpoint === endpoint && item.status === "ENABLED");
    let verificationToken = prior.endpoint === endpoint && prior.verificationToken
      ? prior.verificationToken
      : crypto.randomBytes(32).toString("hex");
    if (!destination) {
      await notificationStore.setJSON("setup", { ...prior, endpoint, verificationToken, alertEmail: EMAIL, setupStartedAt: new Date().toISOString() });
      const created = await call("/destination", applicationToken, "POST", {
        name: "DoerfDugout eBay inquiry alerts",
        status: "ENABLED",
        deliveryConfig: { endpoint, verificationToken }
      });
      // eBay's create-destination response may not include a destination resource body.
      // Re-read the destination collection after creation to obtain its assigned ID.
      const refreshed = await call("/destination", applicationToken);
      const refreshedItems = refreshed.destinations || refreshed.destination || [];
      const candidates = Array.isArray(refreshedItems) ? refreshedItems : [];
      destination = candidates.find(item => item.deliveryConfig?.endpoint === endpoint)
        || (created.destinationId || created.id ? created : null);
    }

    const topicData = await call("/topic/" + encodeURIComponent(TOPIC), applicationToken);
    const payloadOptions = topicData.supportedPayloads || [];
    // eBay's topic schema represents format as an array (for example ["JSON"]),
    // while createSubscription expects one format string.
    const payload = payloadOptions.find(item =>
      (Array.isArray(item.format) ? item.format.includes("JSON") : item.format === "JSON")
      && item.deliveryProtocol === "HTTPS"
    ) || payloadOptions.find(item => item.deliveryProtocol === "HTTPS") || payloadOptions[0];
    if (!payload) throw new Error("eBay did not return a supported payload format for ORDER_INQUIRY_ACTIVITY.");
    const supportedFormat = Array.isArray(payload.format) ? payload.format[0] : payload.format;
    const destinationId = destination?.destinationId || destination?.id || destination?.destination?.destinationId;
    if (!destinationId) {
      throw new Error("eBay accepted the destination request but the follow-up destination list did not include its ID. The destination may already exist; retrying setup will look it up again.");
    }

    const listSubscriptions = async () => {
      const result = await call("/subscription", sellerToken);
      return Array.isArray(result.subscriptions) ? result.subscriptions : [];
    };
    let subscription = (await listSubscriptions()).find(item =>
      item.topicId === TOPIC && item.destinationId === destinationId
    );
    if (!subscription) {
      const subscriptionPayload = {
        destinationId,
        topicId: TOPIC,
        status: "ENABLED",
        payload: {
          deliveryProtocol: payload.deliveryProtocol,
          format: supportedFormat,
          schemaVersion: payload.schemaVersion || topicData.schemaVersion
        }
      };
      if (!subscriptionPayload.payload.deliveryProtocol || !subscriptionPayload.payload.format || !subscriptionPayload.payload.schemaVersion) {
        throw new Error("eBay's ORDER_INQUIRY_ACTIVITY topic response did not provide a complete supported payload definition.");
      }
      const createdSubscription = await call("/subscription", sellerToken, "POST", subscriptionPayload);
      // eBay may return an empty body; use the Location header or query the subscription collection.
      const locationId = createdSubscription._locationId || null;
      subscription = createdSubscription.subscriptionId || locationId
        ? { ...createdSubscription, subscriptionId: createdSubscription.subscriptionId || locationId }
        : (await listSubscriptions()).find(item =>
            item.topicId === TOPIC && item.destinationId === destinationId
          );
    }
    const subscriptionId = subscription?.subscriptionId || subscription?.id || null;
    const subscriptionStatus = subscription?.status || null;
    if (!subscriptionId || subscriptionStatus !== "ENABLED") {
      throw new Error("eBay did not confirm an ENABLED inquiry subscription with a subscription ID. The destination is registered, but notification delivery is not yet confirmed. Retry setup after checking eBay's subscription list.");
    }
    await notificationStore.setJSON("setup", {
      endpoint, alertEmail: EMAIL, destinationId,
      verificationToken,
      subscriptionId,
      destinationStatus: destination.status || "ENABLED",
      subscriptionStatus,
      configuredAt: new Date().toISOString()
    });
    return json(200, {
      ok: true,
      alertEmail: EMAIL,
      destinationStatus: destination.status || "ENABLED",
      subscriptionStatus,
      topic: TOPIC,
      message: "eBay confirmed the enabled inquiry subscription. You can now send a test notification."
    });
  } catch (error) {
    console.error("eBay notification setup failed", safeError(error));
    return json(502, { ok: false, error: safeError(error) });
  }
};
