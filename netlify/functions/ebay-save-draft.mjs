import { getStore } from "@netlify/blobs";
import { buildInventoryItem, buildOfferPayload, isSupportedCardCondition, resolveListingPolicies } from "./lib/ebay-listing.js";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const MARKETPLACE = "EBAY_US";
const IMAGE_HOST = /(^|\.)ebayimg\.com$/i;
function json(status, body) { return new Response(JSON.stringify(body), { status, headers }); }
function clean(value, max = 5000) { return typeof value === "string" ? value.trim().slice(0, max) : ""; }
async function readJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; } catch { return { raw: raw.slice(0, 500) }; }
}
function validImage(value) {
  try { const url = new URL(value); return url.protocol === "https:" && IMAGE_HOST.test(url.hostname); }
  catch { return false; }
}
async function getEbayAuth() {
  const secrets = getStore("doerfdugout-secrets");
  const saved = await secrets.get("ebay-oauth", { type: "json" });
  if (!saved?.refresh_token) throw new Error("Connect your eBay account before saving an eBay draft.");
  const { EBAY_CLIENT_ID, EBAY_CLIENT_SECRET } = process.env;
  if (!EBAY_CLIENT_ID || !EBAY_CLIENT_SECRET) throw new Error("eBay API credentials are not configured.");
  const basic = Buffer.from(EBAY_CLIENT_ID + ":" + EBAY_CLIENT_SECRET).toString("base64");
  const response = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
    method: "POST",
    headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: saved.refresh_token })
  });
  const token = await readJson(response);
  if (!response.ok || !token.access_token) throw new Error(token.error || "eBay authorization refresh failed.");
  return { Authorization: "Bearer " + token.access_token, Accept: "application/json", "Accept-Language": "en-US", "Content-Language": "en-US" };
}
async function ebayFetch(url, auth, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...auth, ...(options.headers || {}) } });
  return { response, data: await readJson(response) };
}

export default async (request) => {
  let stage = "request_validation";
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  try {
    if (!process.env.DD_APP_ACCESS_CODE) return json(503, { ok: false, error: "Workspace access is not configured." });
    const body = await request.json();
    if (body.accessCode !== process.env.DD_APP_ACCESS_CODE) return json(401, { ok: false, error: "Workspace access code is incorrect." });

    stage = "validate_card";
    const input = body.card || {};
    const card = {
      id: clean(input.id, 100), name: clean(input.name, 120), year: clean(input.year, 10),
      set: clean(input.set, 120), number: clean(input.number, 40), team: clean(input.team, 100),
      parallel: clean(input.parallel, 100), title: clean(input.title, 80),
      description: clean(input.description, 4000), condition: clean(input.condition, 40),
      format: clean(input.format, 20).toUpperCase(), price: Number(input.price),
      duration: clean(input.duration, 20), weight: clean(input.weight, 30) || "3 oz",
      divider: clean(input.divider, 10),
      photoUrls: input.photoUrls || {}
    };
    if (!card.id || !card.name || !card.title || !card.description || !card.year || !card.set || !card.number || !card.team) {
      return json(400, { ok: false, error: "Complete the player, year, set, card number, team, title, and description first." });
    }
    if (!isSupportedCardCondition(card.condition)) return json(400, { ok: false, error: "Choose a supported card condition before saving the eBay draft." });
    if (!["AUCTION", "FIXED_PRICE"].includes(card.format) || !Number.isFinite(card.price) || card.price <= 0) {
      return json(400, { ok: false, error: "Choose a valid listing format and price." });
    }
    if (card.format === "AUCTION" && !["DAYS_1", "DAYS_3", "DAYS_5", "DAYS_7", "DAYS_10"].includes(card.duration)) {
      return json(400, { ok: false, error: "Choose a supported auction duration." });
    }
    if (!validImage(card.photoUrls.front) || !validImage(card.photoUrls.back)) {
      return json(400, { ok: false, error: "Upload both the front and back photos to eBay before saving this draft." });
    }

    const suffix = card.id.replace(/[^A-Za-z0-9-]/g, "").slice(-28);
    const dividerPart = (card.divider || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const sku = dividerPart ? `DD-${dividerPart}-${suffix || Date.now().toString()}` : `DD-${suffix || Date.now().toString()}`;
    stage = "check_existing_offer";
    const offerStore = getStore("doerfdugout-ebay-offers");
    const recorded = await offerStore.get(sku, { type: "json" });
    stage = "refresh_ebay_authorization";
    const auth = await getEbayAuth();
    stage = "search_existing_offer";
    const search = await ebayFetch("https://api.ebay.com/sell/inventory/v1/offer?sku=" + encodeURIComponent(sku) + "&marketplace_id=" + MARKETPLACE, auth);
    const searchError = search.data.errors?.[0] || {};
    const noExistingOffer = search.response.status === 404 && Number(searchError.errorId) === 25713;
    if (!search.response.ok && !noExistingOffer) { const detail = searchError.message || search.data.error_description || search.data.error || search.data.raw || "No response details supplied."; return json(502, { ok: false, stage: "search_existing", ebayHttpStatus: search.response.status, ebayErrorId: searchError.errorId || null, error: "eBay offer lookup failed (HTTP " + search.response.status + "): " + String(detail).slice(0, 300) + ". No new offer was created." }); }
    if (noExistingOffer && recorded?.offerId) return json(409, { ok: false, stage: "search_existing", ebayHttpStatus: 404, error: "A previous eBay draft is recorded but eBay could not find its offer. No replacement was created; manual review is required." });
    const matches = Array.isArray(search.data.offers) ? search.data.offers : [];
    let offer = matches.find(item => recorded?.offerId && item.offerId === recorded.offerId) || (matches.length === 1 ? matches[0] : null);
    if (matches.length > 1 && !offer) return json(409, { ok: false, error: "More than one eBay offer exists for this card. Please review it in eBay before trying again." });
    if (recorded?.offerId && !offer) return json(409, { ok: false, error: "A previous eBay draft is recorded but could not be found. No replacement was created." });
    if (recorded?.offerId && offer && offer.offerId !== recorded.offerId) return json(409, { ok: false, error: "The eBay offer does not match the saved record. Manual review is required." });

    if (offer) {
      const verifiedExisting = await ebayFetch("https://api.ebay.com/sell/inventory/v1/offer/" + encodeURIComponent(offer.offerId), auth, {
        headers: { "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE }
      });
      if (!verifiedExisting.response.ok) return json(502, { ok: false, stage: "verify_existing_offer", offerId: offer.offerId, error: "An eBay offer already exists, but its status could not be verified. Check eBay before retrying." });
      if (verifiedExisting.data.status === "PUBLISHED") {
        await offerStore.setJSON(sku, { ...(recorded || {}), offerId: offer.offerId, cardId: card.id, title: recorded?.title || card.title, format: verifiedExisting.data.format || recorded?.format || card.format, price: card.price, status: "PUBLISHED", listingId: verifiedExisting.data.listingId || recorded?.listingId || null });
        return json(409, { ok: false, published: true, offerId: offer.offerId, error: "This eBay offer is already published. It was not changed." });
      }
      if (verifiedExisting.data.status !== "UNPUBLISHED") return json(409, { ok: false, offerId: offer.offerId, status: verifiedExisting.data.status || "UNKNOWN", error: "An existing eBay offer has an unexpected status. Manual review is required." });
      if (!recorded?.offerId) return json(409, { ok: false, existing: true, offerId: offer.offerId, status: "UNPUBLISHED", error: "An unpublished eBay offer already exists for this card. No changes were made. Check your eBay drafts before trying again." });
    }

    if (!offer) {
      stage = "load_listing_policies";
      const shippingMethod = body.card?.shippingMethod === "PARCEL" ? "PARCEL" : body.card?.shippingMethod === "ENVELOPE" ? "ENVELOPE" : "";
      if (!shippingMethod) throw new Error("Choose a shipping method before saving the draft.");
      const listingPolicies = await resolveListingPolicies(auth, shippingMethod);
      const { description, inventoryItem } = buildInventoryItem(card);
      stage = "save_inventory_item";
      const item = await ebayFetch("https://api.ebay.com/sell/inventory/v1/inventory_item/" + encodeURIComponent(sku), auth, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE },
        body: JSON.stringify(inventoryItem)
      });
      if (!item.response.ok && item.response.status !== 204) return json(502, { ok: false, stage: "inventory_item", error: item.data.errors?.[0]?.message || "eBay could not save the card details." });
      stage = "create_offer";
      const payload = buildOfferPayload(card, sku, description, listingPolicies);
      const created = await ebayFetch("https://api.ebay.com/sell/inventory/v1/offer", auth, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE },
        body: JSON.stringify(payload)
      });
      if (!created.response.ok || !created.data.offerId) return json(502, { ok: false, stage: "create_offer", inventoryItemSaved: true, error: created.data.errors?.[0]?.message || "eBay could not create the draft offer." });
      offer = { offerId: created.data.offerId };
    }

    stage = "verify_unpublished_offer";
    const verified = await ebayFetch("https://api.ebay.com/sell/inventory/v1/offer/" + encodeURIComponent(offer.offerId), auth, {
      headers: { "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE }
    });
    if (!verified.response.ok) return json(502, { ok: false, stage: "verify_offer", offerId: offer.offerId, error: "eBay returned an offer, but its status could not be verified. Do not retry blindly." });
    if (verified.data.status === "PUBLISHED") {
      await offerStore.setJSON(sku, { ...(recorded || {}), offerId: offer.offerId, cardId: card.id, title: card.title, format: card.format, price: card.price, status: "PUBLISHED", listingId: verified.data.listingId || recorded?.listingId || null });
      return json(409, { ok: false, published: true, offerId: offer.offerId, error: "This eBay offer is already published. It was not changed." });
    }
    if (verified.data.status !== "UNPUBLISHED") return json(409, { ok: false, offerId: offer.offerId, status: verified.data.status || "UNKNOWN", error: "eBay returned an unexpected offer status. Manual review is required." });

    const createdAt = recorded?.createdAt || new Date().toISOString();
    await offerStore.setJSON(sku, {
      offerId: offer.offerId, createdAt, cardId: card.id, title: card.title,
      format: card.format, price: card.price, status: "UNPUBLISHED", sku
    });
    return json(201, {
      ok: true, saved: true, published: false, status: "UNPUBLISHED",
      offerId: offer.offerId, sku, createdAt,
      message: "Your eBay draft was saved and verified as unpublished. It is not live."
    });
  } catch (error) {
    return json(400, { ok: false, stage, error: String(error?.message || "Could not save the eBay draft.").slice(0, 400) });
  }
};
