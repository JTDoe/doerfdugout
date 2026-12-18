import { getStore } from "@netlify/blobs";

async function readJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; }
  catch { return { raw: raw.slice(0, 300) }; }
}

function money(amount) {
  const value = Number(amount?.value);
  return Number.isFinite(value) ? { value: value.toFixed(2), currency: amount.currency || "USD" } : null;
}
async function fetchShippingFulfillments(auth, order) {
  if (!order?.orderId || order.orderFulfillmentStatus !== "FULFILLED") return [];
  const response = await fetch("https://api.ebay.com/sell/fulfillment/v1/order/" + encodeURIComponent(order.orderId) + "/shipping_fulfillment", { headers: auth });
  const data = await readJson(response);
  if (!response.ok) return [];
  const serviceCode = (Array.isArray(order.fulfillmentStartInstructions) ? order.fulfillmentStartInstructions : [])
    .map(item => item.shippingStep?.shippingServiceCode)
    .find(Boolean) || "";
  return (Array.isArray(data.fulfillments) ? data.fulfillments : []).map(item => ({
    fulfillmentId: item.fulfillmentId || "",
    shippedDate: item.shippedDate || null,
    shippingServiceCode: serviceCode,
    shippingServiceName: serviceCode,
    carrierCode: item.shippingCarrierCode || "",
    trackingNumber: item.shipmentTrackingNumber || "",
    lineItems: Array.isArray(item.lineItems) ? item.lineItems.map(entry => ({ lineItemId: entry.lineItemId || "", quantity: entry.quantity || 1 })) : []
  }));
}

export default async () => {
  const secrets = getStore("doerfdugout-secrets");
  const saved = await secrets.get("ebay-oauth", { type: "json" });
  if (!saved?.refresh_token || !String(saved.scopes || "").includes("sell.fulfillment")) {
    console.log("Scheduled eBay sales sync skipped: fulfillment authorization not granted.");
    return;
  }
  const { EBAY_CLIENT_ID, EBAY_CLIENT_SECRET } = process.env;
  if (!EBAY_CLIENT_ID || !EBAY_CLIENT_SECRET) return;
  try {
    const basic = Buffer.from(EBAY_CLIENT_ID + ":" + EBAY_CLIENT_SECRET).toString("base64");
    const tokenResponse = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
      method: "POST",
      headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: saved.refresh_token })
    });
    const token = await readJson(tokenResponse);
    if (!tokenResponse.ok || !token.access_token) throw new Error("eBay token refresh failed: HTTP " + tokenResponse.status);
    const auth = { Authorization: "Bearer " + token.access_token, Accept: "application/json" };
    const offerStore = getStore("doerfdugout-ebay-offers");
    const offerList = await offerStore.list();
    const skuMap = new Map();
    for (const entry of (offerList.blobs || [])) {
      const record = await offerStore.get(entry.key, { type: "json" });
      if (record?.offerId) skuMap.set(entry.key, record);
    }
    if (!skuMap.size) return;
    const salesStore = getStore("doerfdugout-sales");
    const previousSync = await salesStore.get("_sync_status", { type: "json" });
    const syncedAt = new Date().toISOString();
    const modifiedSince = previousSync?.syncedAt
      ? new Date(new Date(previousSync.syncedAt).getTime() - 120000).toISOString()
      : null;
    let processed = 0;
    for (let offset = 0; offset < 1000; offset += 200) {
      const query = new URLSearchParams({ limit: "200", offset: String(offset) });
      if (modifiedSince) query.set("filter", "lastmodifieddate:[" + modifiedSince + "..]");
      const response = await fetch("https://api.ebay.com/sell/fulfillment/v1/order?" + query.toString(), { headers: auth });
      const data = await readJson(response);
      if (!response.ok) throw new Error("eBay getOrders failed: HTTP " + response.status);
      const orders = Array.isArray(data.orders) ? data.orders : [];
      for (const order of orders) {
        const orderLines = Array.isArray(order.lineItems) ? order.lineItems : [];
        const hasKnownCard = orderLines.some(line => skuMap.has(line.sku || ""));
        const shippingFulfillments = hasKnownCard ? await fetchShippingFulfillments(auth, order) : [];
        for (const line of orderLines) {
          const sku = line.sku || "";
          const listing = skuMap.get(sku);
          if (!listing) continue;
          const payment = order.orderPaymentStatus || "UNKNOWN";
          const fulfillment = order.orderFulfillmentStatus || "NOT_STARTED";
          const cancelState = order.cancelStatus?.cancelState || "";
            const cancelStatus = order.cancelStatus?.cancelStatus || "";
          const isCancelled = ["CANCELED","CANCELLED","CANCEL_COMPLETE"].includes(cancelState) || cancelStatus.startsWith("CANCEL_CLOSED_");
          const status = isCancelled ? "Cancelled" : payment !== "PAID" ? "Sold" : fulfillment === "FULFILLED" ? "Shipped" : "Paid";
          const key = String(order.orderId || "order") + "_" + String(line.lineItemId || sku || "line");
          await salesStore.setJSON(key, {
            id: key, orderId: order.orderId || "", lineItemId: line.lineItemId || "", sku,
            cardId: listing.cardId || null, title: listing.title || line.title || "eBay sale",
            quantity: Number(line.quantity || 1), status, paymentStatus: payment,
            fulfillmentStatus: fulfillment, saleDate: order.creationDate || null,
            lastModified: order.lastModifiedDate || null,
            lineItemTotal: money(line.lineItemCost), orderTotal: money(order.pricingSummary?.total),
            shippingFulfillments: shippingFulfillments.filter(item => item.lineItems.some(entry => entry.lineItemId === String(line.lineItemId || ""))),
            syncedAt
          });
          processed++;
        }
      }
      if (orders.length < 200 || (Number(data.total || 0) && offset + orders.length >= Number(data.total))) break;
    }
    await salesStore.setJSON("_sync_status", { syncedAt, matchedLineItems: processed });
    console.log("Scheduled eBay sales sync complete", JSON.stringify({ matchedLineItems: processed, knownOffers: skuMap.size, syncedAt }));
  } catch (error) {
    console.error("Scheduled eBay sales sync failed", String(error?.message || error).slice(0, 180));
  }
};

// Every 4 hours. The on-demand sales sync function is unchanged.
export const config = { schedule: "0 */4 * * *" };
