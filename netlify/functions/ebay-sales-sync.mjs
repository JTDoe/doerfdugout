import { getStore } from "@netlify/blobs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const API = "https://api.ebay.com/sell/fulfillment/v1/order";

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers });
}

async function readJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; }
  catch { return { raw: raw.slice(0, 400) }; }
}

function money(amount) {
  const value = Number(amount?.value);
  return Number.isFinite(value) ? { value: value.toFixed(2), currency: amount.currency || "USD" } : null;
}
async function fetchShippingFulfillments(auth, order) {
  if (!order?.orderId || order.orderFulfillmentStatus !== "FULFILLED") return [];
  const response = await fetch(API + "/" + encodeURIComponent(order.orderId) + "/shipping_fulfillment", { headers: auth });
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

export default async (request) => {
  if (request.method === "GET") {
    try {
      const salesStore = getStore("doerfdugout-sales");
      const list = await salesStore.list();
      const sales = [];
      for (const entry of (list.blobs || []).filter(x => !String(x.key).startsWith("_"))) {
        const record = await salesStore.get(entry.key, { type: "json" });
        if (record) sales.push(record);
      }
      sales.sort((a,b)=>String(b.saleDate||"").localeCompare(String(a.saleDate||"")));
      const syncStatus = await salesStore.get("_sync_status", { type: "json" });
      return json(200, { ok: true, syncedAt: syncStatus?.syncedAt || null, sales: sales.slice(0,500) });
    } catch { return json(500, { ok: false, error: "Could not load saved sales." }); }
  }
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  try {
    const body = await request.json();
    const knownCards = Array.isArray(body.cards) ? body.cards.slice(0, 500) : [];
    const cardBySku = new Map(knownCards.filter(x => typeof x.ebaySku === "string" && x.ebaySku).map(x => [x.ebaySku, x]));
    const secrets = getStore("doerfdugout-secrets");
    const saved = await secrets.get("ebay-oauth", { type: "json" });
    if (!saved?.refresh_token) return json(409, { ok: false, error: "Connect eBay before syncing sales." });
    if (!String(saved.scopes || "").includes("sell.fulfillment")) {
      return json(409, { ok: false, reconnectRequired: true, error: "Reconnect eBay to grant the Fulfillment permission required for order and sale tracking." });
    }
    const { EBAY_CLIENT_ID, EBAY_CLIENT_SECRET } = process.env;
    if (!EBAY_CLIENT_ID || !EBAY_CLIENT_SECRET) return json(503, { ok: false, error: "eBay credentials are not configured." });
    const basic = Buffer.from(EBAY_CLIENT_ID + ":" + EBAY_CLIENT_SECRET).toString("base64");
    const tokenResponse = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
      method: "POST",
      headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: saved.refresh_token })
    });
    const token = await readJson(tokenResponse);
    if (!tokenResponse.ok || !token.access_token) return json(502, { ok: false, stage: "token", error: token.error || "Could not refresh eBay authorization." });

    const auth = { Authorization: "Bearer " + token.access_token, Accept: "application/json" };
    const orders = [];
    for (let offset = 0; offset < 1000; offset += 200) {
      const url = API + "?limit=200&offset=" + offset;
      const response = await fetch(url, { headers: auth });
      const data = await readJson(response);
      if (!response.ok) return json(502, { ok: false, stage: "get_orders", status: response.status, errors: data.errors || data, error: "eBay order sync failed." });
      const page = Array.isArray(data.orders) ? data.orders : [];
      orders.push(...page);
      if (page.length < 200 || orders.length >= Number(data.total || 0)) break;
    }

    const salesStore = getStore("doerfdugout-sales");
    const syncedAt = new Date().toISOString();
    let matchedCount = 0;
    let unmatchedPaidCount = 0;
    const savedSales = [];
    for (const order of orders) {
      const payment = order.orderPaymentStatus || "UNKNOWN";
      const cancelState = order.cancelStatus?.cancelState || "";
      const fulfillment = order.orderFulfillmentStatus || "NOT_STARTED";
      const orderLines = Array.isArray(order.lineItems) ? order.lineItems : [];
      const hasKnownCard = orderLines.some(line => cardBySku.has(line.sku || line.legacyItemId || ""));
      const shippingFulfillments = hasKnownCard ? await fetchShippingFulfillments(auth, order) : [];
      for (const line of orderLines) {
        const sku = line.sku || line.legacyItemId || "";
        const card = cardBySku.get(sku) || null;
        const cancelStatus = order.cancelStatus?.cancelStatus || "";
        const isCancelled = ["CANCELED","CANCELLED","CANCEL_COMPLETE"].includes(cancelState) || cancelStatus.startsWith("CANCEL_CLOSED_");
        const status = isCancelled ? "Cancelled" : payment !== "PAID" ? "Sold" : fulfillment === "FULFILLED" ? "Shipped" : "Paid";
        const key = String(order.orderId || "order") + "_" + String(line.lineItemId || sku || "line");
        const sale = {
          id: key,
          orderId: order.orderId || "",
          lineItemId: line.lineItemId || "",
          sku,
          cardId: card?.id || null,
          matched: Boolean(card),
          title: card?.title || line.title || "eBay sale",
          quantity: Number(line.quantity || 1),
          status,
          paymentStatus: payment,
          fulfillmentStatus: fulfillment,
          saleDate: order.creationDate || null,
          lastModified: order.lastModifiedDate || null,
          lineItemTotal: money(line.lineItemCost),
          orderTotal: money(order.pricingSummary?.total),
          shippingFulfillments: shippingFulfillments.filter(item => item.lineItems.some(entry => entry.lineItemId === String(line.lineItemId || ""))),
          syncedAt
        };

        // Release divider slot if this is a completed sale of a known card
        if (card && card.divider && ["Paid", "Shipped", "Sold"].includes(status) && !isCancelled) {
          try {
            const dividerStore = getStore("doerfdugout-dividers");
            const occ = (await dividerStore.get("occupancy", { type: "json" })) || {};
            const d = String(card.divider).toUpperCase();
            if ((occ[d] || 0) > 0) {
              occ[d] -= 1;
              await dividerStore.setJSON("occupancy", occ);
            }
          } catch (e) { /* non-fatal */ }
        }
        await salesStore.setJSON(key, sale);
        savedSales.push(sale);
        if (card) matchedCount++;
        else if (payment === "PAID" && !isCancelled) unmatchedPaidCount++;
      }
    }
    const all = await salesStore.list();
    const records = [];
    const listKeys = (all.blobs || []).filter(x => !String(x.key).startsWith("_"));
    for (const entry of listKeys) {
      const record = await salesStore.get(entry.key, { type: "json" });
      if (record) records.push(record);
    }
    const merged = new Map(records.map(record => [record.id, record]));
    for (const sale of savedSales) merged.set(sale.id, sale);
    const finalSales = [...merged.values()].sort((a,b)=>String(b.saleDate||"").localeCompare(String(a.saleDate||"")));
    const unmatchedSaved = finalSales.filter(sale => sale.matched === false).length;
    await salesStore.setJSON("_sync_status", {
      syncedAt, matchedLineItems: matchedCount, unmatchedPaidLineItems: unmatchedPaidCount,
      writtenLineItems: savedSales.length, listedBlobCount: listKeys.length,
      readableBlobCount: records.length, returnedUnmatchedCount: unmatchedSaved
    });
    return json(200, {
      ok: true, syncedAt, scannedOrders: orders.length,
      matchedLineItems: matchedCount, unmatchedPaidLineItems: unmatchedPaidCount,
      writtenLineItems: savedSales.length, listedBlobCount: listKeys.length,
      readableBlobCount: records.length, returnedUnmatchedCount: unmatchedSaved,
      sales: finalSales.slice(0, 500)
    });
  } catch (error) {
    const message = String(error?.message || "Unknown error").replace(/[\r\n]/g," ").slice(0,180);
    console.error("eBay sales sync failed", JSON.stringify({ name: String(error?.name || "Error"), message }));
    return json(500, { ok: false, error: "Unexpected sales sync failure: " + message });
  }
};
