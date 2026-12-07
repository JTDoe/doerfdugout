import crypto from "node:crypto";
import { getStore } from "@netlify/blobs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const API_BASE = "https://api.ebay.com";

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers });
}
async function readJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; } catch { return { raw: raw.slice(0, 300) }; }
}
async function challengeResponse(request) {
  const url = new URL(request.url);
  const challengeCode = url.searchParams.get("challenge_code");
  let config = {};
  try {
    config = await getStore("doerfdugout-notification-config").get("setup", { type: "json" }) || {};
  } catch {}
  const endpoint = config.endpoint || process.env.EBAY_NOTIFICATION_ENDPOINT || (url.origin + url.pathname);
  const verificationToken = config.verificationToken || "";
  if (!challengeCode || !verificationToken) {
    console.error("eBay challenge setup missing", JSON.stringify({ hasChallenge: Boolean(challengeCode), hasSavedToken: Boolean(verificationToken), hasSavedEndpoint: Boolean(config.endpoint) }));
    return json(400, { error: "Notification endpoint verification is not configured." });
  }
  const challengeResponse = crypto.createHash("sha256")
    .update(challengeCode + verificationToken + endpoint)
    .digest("hex");
  return json(200, { challengeResponse });
}
async function appAccessToken() {
  const { EBAY_CLIENT_ID, EBAY_CLIENT_SECRET } = process.env;
  if (!EBAY_CLIENT_ID || !EBAY_CLIENT_SECRET) throw new Error("eBay app credentials are not configured.");
  const basic = Buffer.from(EBAY_CLIENT_ID + ":" + EBAY_CLIENT_SECRET).toString("base64");
  const response = await fetch(API_BASE + "/identity/v1/oauth2/token", {
    method: "POST",
    headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "https://api.ebay.com/oauth/api_scope" })
  });
  const data = await readJson(response);
  if (!response.ok || !data.access_token) throw new Error("Could not obtain eBay application token.");
  return data.access_token;
}
async function verifyNotification(notificationBody, signatureHeader) {
  if (!signatureHeader) return false;
  let signature;
  try { signature = JSON.parse(Buffer.from(signatureHeader, "base64").toString("ascii")); }
  catch { return false; }
  if (!signature?.kid || !signature?.signature) return false;

  const token = await appAccessToken();
  const keyResponse = await fetch(API_BASE + "/commerce/notification/v1/public_key/" + encodeURIComponent(signature.kid), {
    headers: { Authorization: "Bearer " + token, Accept: "application/json" }
  });
  const keyData = await readJson(keyResponse);
  if (!keyResponse.ok || !keyData.key) {
    throw new Error("eBay public-key lookup failed (HTTP " + keyResponse.status + ").");
  }

  // eBay's signature header identifies ECC with SHA256. The legacy Node SDK
  // uses the retired OpenSSL alias "ssl3-sha1", which is unsupported by the
  // current Netlify Node/OpenSSL runtime. Normalize the returned SPKI key and
  // verify using the declared SHA256 digest instead.
  const returnedKey = String(keyData.key).trim();
  const keyBody = returnedKey
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\\s+/g, "");
  if (!keyBody || !/^[A-Za-z0-9+/=]+$/.test(keyBody)) {
    throw new Error("eBay public key response was not a valid PEM public key.");
  }
  const pem = "-----BEGIN PUBLIC KEY-----\\n" + keyBody + "\\n-----END PUBLIC KEY-----";
  const verifier = crypto.createVerify("sha256");
  verifier.update(JSON.stringify(notificationBody), "utf8");
  verifier.end();
  return verifier.verify(pem, signature.signature, "base64");
}
function firstString(...values) {
  return values.find(value => typeof value === "string" && value.trim()) || "";
}
function datePlusDays(value, days) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString();
}
async function saveRefundInquiry(inquiry, notification) {
  if (inquiry?.type !== "ITEM_NOT_RECEIVED" || inquiry?.initiator !== "BUYER" || !inquiry?.inquiryRefund) return { saved: 0, ignored: true };
  const lineItems = Array.isArray(inquiry.inquiryLineItems) ? inquiry.inquiryLineItems : [];
  if (!lineItems.length) return { saved: 0, ignored: true };
  const salesStore = getStore("doerfdugout-sales");
  const claimsStore = getStore("doerfdugout-claims");
  let saved = 0;
  for (const item of lineItems) {
    const orderId = firstString(item.orderId, item.order?.orderId);
    const lineItemId = firstString(item.orderLineItemId, item.inquiryLineItemId, item.lineItemId, item.orderLineItem?.lineItemId);
    if (!orderId || !lineItemId) continue;
    const saleKey = orderId + "_" + lineItemId;
    const sale = await salesStore.get(saleKey, { type: "json" });
    const shipping = Array.isArray(sale?.shippingFulfillments) ? sale.shippingFulfillments : [];
    const fulfillment = shipping.find(entry =>
      entry.lineItems?.some(line => String(line.lineItemId) === lineItemId) &&
      /standard.?envelope|ebay.?envelope/i.test([entry.shippingServiceCode, entry.shippingServiceName, entry.carrierCode].filter(Boolean).join(" "))
    ) || null;
    const shippedDate = firstString(fulfillment?.shippedDate, sale?.shippedDate);
    const claim = {
      id: String(inquiry.inquiryId) + "_" + lineItemId,
      inquiryId: String(inquiry.inquiryId),
      inquiryStatus: inquiry.inquiryStatus || "OPEN",
      orderId,
      lineItemId,
      title: sale?.title || item.title || "eBay card sale",
      sku: sale?.sku || "",
      saleAmount: sale?.lineItemTotal || null,
      shippingService: firstString(fulfillment?.shippingServiceCode, fulfillment?.shippingServiceName, sale?.shippingService),
      trackingNumber: firstString(fulfillment?.trackingNumber, sale?.trackingNumber),
      shippedDate: shippedDate || null,
      claimEligibleAt: datePlusDays(shippedDate, 30),
      claimDeadlineAt: datePlusDays(shippedDate, 90),
      refundStatus: inquiry.inquiryRefund?.status || "REFUND_EXPECTED",
      status: "Needs review",
      needsShipmentReview: !fulfillment || !shippedDate,
      confirmLabelCreationDate: Boolean(shippedDate),
      dateBasis: "eBay shippedDate; confirm exact label creation date before filing",
      notificationId: notification?.notificationId || "",
      detectedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    const prior = await claimsStore.get(claim.id, { type: "json" });
    await claimsStore.setJSON(claim.id, { ...(prior || {}), ...claim, status: prior?.status || claim.status, claimedAmount: prior?.claimedAmount || null, recoveredAmount: prior?.recoveredAmount || null, notes: prior?.notes || "", updatedAt: new Date().toISOString() });
    saved++;
  }
  return { saved, ignored: false };
}

export default async request => {
  if (request.method === "GET") {
    const url = new URL(request.url);
    if (url.searchParams.has("challenge_code")) return challengeResponse(request);
    const suppliedCode = request.headers.get("x-dd-access-code") || "";
    if (!process.env.DD_APP_ACCESS_CODE || suppliedCode !== process.env.DD_APP_ACCESS_CODE) return json(401, { ok: false, error: "Enter your DoerfDugout workspace access code to view claims." });
    try {
      const store = getStore("doerfdugout-claims");
      const list = await store.list();
      const claims = [];
      for (const entry of (list.blobs || []).filter(item => !String(item.key).startsWith("_"))) {
        const record = await store.get(entry.key, { type: "json" });
        if (record) claims.push(record);
      }
      claims.sort((a,b) => String(a.claimEligibleAt || a.detectedAt || "").localeCompare(String(b.claimEligibleAt || b.detectedAt || "")));
      const notificationHealth = await store.get("_notification-health", { type: "json" });
      return json(200, { ok: true, claims, count: claims.length, notificationHealth: notificationHealth || null });
    } catch { return json(500, { ok: false, error: "Could not load claim records." }); }
  }
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  try {
    const rawBody = await request.text();
    let body;
    try { body = JSON.parse(rawBody); } catch { return json(400, { ok: false, error: "Invalid notification JSON." }); }
    const signature = request.headers.get("x-ebay-signature");
    const healthStore = getStore("doerfdugout-claims");
    const arrival = {
      requestReceivedAt: new Date().toISOString(),
      topic: body?.metadata?.topic || "",
      notificationId: body?.notification?.notificationId || "",
      publishAttemptCount: body?.notification?.publishAttemptCount ?? null,
      signaturePresent: Boolean(signature),
      signatureValid: false,
      processingStatus: "received_unverified"
    };
    // Record endpoint arrival before signature verification so a rejected test
    // notification is distinguishable from no delivery at all.
    await healthStore.setJSON("_notification-health", arrival);
    let signatureValid = false;
    try {
      signatureValid = await verifyNotification(body, signature);
    } catch (verificationError) {
      await healthStore.setJSON("_notification-health", {
        ...arrival,
        verificationError: String(verificationError?.message || verificationError).slice(0, 240),
        processingStatus: "signature_check_error"
      });
      throw verificationError;
    }
    if (!signatureValid) {
      await healthStore.setJSON("_notification-health", {
        ...arrival,
        processingStatus: "signature_rejected"
      });
      return json(412, { ok: false, error: "Notification signature validation failed." });
    }
    await healthStore.setJSON("_notification-health", {
      ...arrival,
      receivedAt: new Date().toISOString(),
      signatureValid: true,
      processingStatus: "verified"
    });
    if (body?.metadata?.topic !== "ORDER_INQUIRY_ACTIVITY") return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    const data = body?.notification?.data || {};
    const inquiry = data.orderInquiry || {};
    const result = await saveRefundInquiry(inquiry, body.notification);
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("eBay inquiry notification processing failed", String(error?.message || error).slice(0, 180));
    return json(500, { ok: false, error: "Could not process inquiry notification." });
  }
};
