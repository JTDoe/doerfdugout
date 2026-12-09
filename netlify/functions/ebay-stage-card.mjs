import { getStore } from "@netlify/blobs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const MARKETPLACE = "EBAY_US";
const CATEGORY_ID = "261328";
const MERCHANT_LOCATION_KEY = "doerfdugout-home-77316";
const LISTING_POLICIES = {
  fulfillmentPolicyId: "405963247023",
  paymentPolicyId: "405963249023",
  returnPolicyId: "405963248023"
};

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers });
}

async function readJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; }
  catch { return { raw: raw.slice(0, 500) }; }
}

function clean(value, max = 5000) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function ebayImageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "ebayimg.com" || url.hostname.endsWith(".ebayimg.com"));
  } catch { return false; }
}

async function resolveListingPolicies(auth) {
  const definitions = [
    ["fulfillmentPolicyId", "https://api.ebay.com/sell/account/v1/fulfillment_policy?marketplace_id=" + MARKETPLACE, "fulfillmentPolicies", LISTING_POLICIES.fulfillmentPolicyId],
    ["paymentPolicyId", "https://api.ebay.com/sell/account/v1/payment_policy?marketplace_id=" + MARKETPLACE, "paymentPolicies", LISTING_POLICIES.paymentPolicyId],
    ["returnPolicyId", "https://api.ebay.com/sell/account/v1/return_policy?marketplace_id=" + MARKETPLACE, "returnPolicies", LISTING_POLICIES.returnPolicyId]
  ];
  const resolved = {};
  for (const [field, url, collection, preferredId] of definitions) {
    const response = await fetch(url, { headers: auth });
    const data = await readJson(response);
    if (!response.ok) {
      throw new Error("Could not retrieve your eBay " + field.replace("PolicyId", "") + " policies (" + response.status + "): " + (data.errors?.[0]?.message || data.error || "request failed"));
    }
    const policies = Array.isArray(data[collection]) ? data[collection] : [];
    const match = policies.find(policy => String(policy[field] || "") === String(preferredId));
    const selected = match || policies.find(policy => policy.default === true || policy.isDefault === true) || (policies.length === 1 ? policies[0] : null);
    if (!selected?.[field]) {
      throw new Error("No unambiguous active eBay " + field.replace("PolicyId", "") + " policy was found. Check Business Policies in Seller Hub; no listing was published.");
    }
    resolved[field] = String(selected[field]);
  }
  return resolved;
}

function makeAspects(card) {
  const aspects = {
    "Sport": ["Baseball"],
    "Player/Athlete": [card.name],
    "Season": [card.year],
    "Set": [card.set],
    "Team": [card.team],
    "Type": ["Sports Trading Card"],
    "Year Manufactured": [card.year]
  };
  if (card.number) aspects["Card Number"] = [card.number];
  if (card.parallel) aspects["Parallel/Variety"] = [card.parallel];
  if (/\b(RC|rookie)\b/i.test(card.title)) aspects["Features"] = ["Rookie"];
  return Object.fromEntries(Object.entries(aspects).filter(([, values]) => values.every(Boolean)));
}

export default async (request) => {
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });

  try {
    const body = await request.json();

    const card = {
      id: clean(body.card?.id, 100),
      name: clean(body.card?.name, 120),
      year: clean(body.card?.year, 10),
      set: clean(body.card?.set, 120),
      number: clean(body.card?.number, 40),
      team: clean(body.card?.team, 100),
      parallel: clean(body.card?.parallel, 100),
      title: clean(body.card?.title, 80),
      description: clean(body.card?.description, 4000),
      condition: clean(body.card?.condition, 40),
      format: clean(body.card?.format, 20),
      price: Number(body.card?.price),
      duration: clean(body.card?.duration, 20),
      weight: clean(body.card?.weight, 30) || "3 oz",
      photoUrls: body.card?.photoUrls || {}
    };

    if (!card.id || !card.name || !card.title || !card.description) {
      return json(400, { ok: false, error: "Card ID, player/card name, title, and description are required." });
    }
    if (!card.year || !card.set || !card.team || !card.number) {
      return json(400, { ok: false, error: "Complete the year, set, team, and card number before staging the offer." });
    }
    if (!["AUCTION", "FIXED_PRICE"].includes(card.format) || !Number.isFinite(card.price) || card.price <= 0) {
      return json(400, { ok: false, error: "Choose a valid listing format and price." });
    }
    if (card.format === "AUCTION" && !["DAYS_1", "DAYS_3", "DAYS_5", "DAYS_7", "DAYS_10"].includes(card.duration)) {
      return json(400, { ok: false, error: "Choose a supported auction duration." });
    }
    // eBay trading-card categories require the trading-card condition descriptor.
    // Inventory condition stays USED_VERY_GOOD; the descriptor carries the actual grade.
    const conditionDescriptorMap = {
      "Near Mint or Better": "400010",
      "Excellent": "400011",
      "Very Good": "400012",
      "Poor": "400013"
    };
    const tradingCardCondition = {
      condition: "USED_VERY_GOOD",
      conditionDescriptors: [{ name: "40001", values: [conditionDescriptorMap[card.condition]] }]
    };
    const weightMatch = card.weight.match(/(\\d+(?:\\.\\d+)?)\\s*(oz|ounce|ounces|lb|lbs|pound|pounds|g|gram|grams|kg|kilogram|kilograms)?/i);
    const weightValue = weightMatch ? Number(weightMatch[1]) : 3;
    const weightUnitRaw = (weightMatch?.[2] || "oz").toLowerCase();
    const weightUnit = ["lb","lbs","pound","pounds"].includes(weightUnitRaw) ? "POUND"
      : ["g","gram","grams"].includes(weightUnitRaw) ? "GRAM"
      : ["kg","kilogram","kilograms"].includes(weightUnitRaw) ? "KILOGRAM"
      : "OUNCE";
    if (!Number.isFinite(weightValue) || weightValue <= 0) return json(400, { ok: false, error: "Enter a valid package weight, such as 3 oz." });
    const packageWeightAndSize = { weight: { value: weightValue, unit: weightUnit } };
    const imageUrls = [card.photoUrls.front, card.photoUrls.back].filter(Boolean);
    if (!ebayImageUrl(card.photoUrls.front) || !ebayImageUrl(card.photoUrls.back)) {
      return json(400, { ok: false, error: "Upload both the front and back photos to eBay first. Only eBay-hosted image URLs can be used." });
    }
    if (!Object.hasOwn(conditionDescriptorMap, card.condition)) {
      return json(400, { ok: false, error: "Confirm the card condition before publishing." });
    }
    const controlStore = getStore("doerfdugout-publish-control");
    const publishControl = await controlStore.get("settings", { type: "json" });
    if (body.manualApproval !== true && publishControl?.enabled !== true) return json(423, { ok: false, error: "Automatic publishing is disabled. For a manual listing, use Send to eBay from your review screen." });

    const skuSuffix = card.id.replace(/[^A-Za-z0-9-]/g, "").slice(-32);
    const sku = "DD-" + (skuSuffix || Date.now().toString());
    const store = getStore("doerfdugout-secrets");
    const saved = await store.get("ebay-oauth", { type: "json" });
    if (!saved?.refresh_token) return json(409, { ok: false, error: "No saved eBay authorization." });
    const { EBAY_CLIENT_ID, EBAY_CLIENT_SECRET } = process.env;
    if (!EBAY_CLIENT_ID || !EBAY_CLIENT_SECRET) return json(503, { ok: false, error: "eBay credentials are not configured." });

    const basic = Buffer.from(EBAY_CLIENT_ID + ":" + EBAY_CLIENT_SECRET).toString("base64");
    const tokenResponse = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
      method: "POST",
      headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: saved.refresh_token })
    });
    const token = await readJson(tokenResponse);
    if (!tokenResponse.ok || !token.access_token) {
      return json(502, { ok: false, stage: "token", error: token.error || "eBay authorization refresh failed." });
    }

    const auth = { Authorization: "Bearer " + token.access_token, Accept: "application/json", "Accept-Language": "en-US", "Content-Language": "en-US" };
    const listingPolicies = await resolveListingPolicies(auth);
    const offerStore = getStore("doerfdugout-ebay-offers");
    const priorOffer = await offerStore.get(sku, { type: "json" });
    // Query eBay by SKU to find every existing offer before any retry.
    const offersUrl = "https://api.ebay.com/sell/inventory/v1/offer?sku=" + encodeURIComponent(sku) + "&marketplace_id=" + MARKETPLACE;
    const offersResponse = await fetch(offersUrl, { headers: auth });
    const offersData = await readJson(offersResponse);
    if (!offersResponse.ok) {
      return json(502, {
        ok: false, stage: "search_offers_by_sku", status: offersResponse.status,
        ebayErrors: offersData.errors || offersData, sku,
        recordedOfferId: priorOffer?.offerId || null,
        error: "eBay could not search offers for this SKU. No new offer was created."
      });
    }
    const matchingOffers = Array.isArray(offersData.offers) ? offersData.offers : [];
    if (matchingOffers.length) {
      const found = matchingOffers.find(item => priorOffer?.offerId && item.offerId === priorOffer.offerId) || (matchingOffers.length === 1 ? matchingOffers[0] : null);
      if (!found) return json(409, { ok: false, stage: "multiple_offers", sku, error: "Multiple offers exist for this SKU. Manual review is required; no new offer was created." });
      if (priorOffer?.offerId && found.offerId !== priorOffer.offerId) return json(409, { ok: false, stage: "offer_mismatch", sku, error: "A different offer was found for this SKU. Manual review is required." });
      const createdAt = priorOffer?.createdAt || new Date().toISOString();
      const inventoryDescription = card.description + "\\n\\nPlease review all photos for the exact card and its condition.";
      const inventoryItem = {
        availability: { shipToLocationAvailability: { quantity: 1 } },
        packageWeightAndSize,
        ...tradingCardCondition,
        product: { title: card.title, description: inventoryDescription, imageUrls, aspects: makeAspects(card) }
      };
      const itemResponse = await fetch("https://api.ebay.com/sell/inventory/v1/inventory_item/" + encodeURIComponent(sku), {
        method: "PUT",
        headers: { ...auth, "Content-Type": "application/json", "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE },
        body: JSON.stringify(inventoryItem)
      });
      const itemData = await readJson(itemResponse);
      if (!itemResponse.ok && itemResponse.status !== 204) {
        return json(502, { ok: false, stage: "update_inventory_item", status: itemResponse.status, sku, offerId: found.offerId, errors: itemData.errors || itemData, error: itemData.errors?.[0]?.message || "eBay could not update the existing card details. The offer was not republished." });
      }
      let finalStatus = found.status;
      let listingId = found.listingId || priorOffer?.listingId || null;
      if (finalStatus !== "PUBLISHED") {
        const currentOfferResponse = await fetch("https://api.ebay.com/sell/inventory/v1/offer/" + encodeURIComponent(found.offerId), {
          headers: { ...auth, "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE }
        });
        const currentOffer = await readJson(currentOfferResponse);
        if (!currentOfferResponse.ok) {
          return json(502, { ok: false, stage: "get_existing_offer", status: currentOfferResponse.status, offerId: found.offerId, errors: currentOffer.errors || currentOffer, error: "Could not load the existing eBay offer to refresh its business policies. Nothing was republished." });
        }
        const offerUpdate = {
          sku: currentOffer.sku || sku,
          marketplaceId: currentOffer.marketplaceId || MARKETPLACE,
          format: currentOffer.format || card.format,
          ...((currentOffer.format || card.format) === "FIXED_PRICE" ? { availableQuantity: currentOffer.availableQuantity || 1 } : {}),
          categoryId: currentOffer.categoryId || CATEGORY_ID,
          listingDescription: currentOffer.listingDescription || inventoryDescription,
          listingDuration: currentOffer.listingDuration || (card.format === "AUCTION" ? card.duration : "GTC"),
          pricingSummary: currentOffer.pricingSummary,
          merchantLocationKey: currentOffer.merchantLocationKey || MERCHANT_LOCATION_KEY,
          listingPolicies
        };
        const updateOfferResponse = await fetch("https://api.ebay.com/sell/inventory/v1/offer/" + encodeURIComponent(found.offerId), {
          method: "PUT",
          headers: { ...auth, "Content-Type": "application/json", "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE },
          body: JSON.stringify(offerUpdate)
        });
        const updateOfferData = await readJson(updateOfferResponse);
        if (!updateOfferResponse.ok && updateOfferResponse.status !== 204) {
          return json(502, { ok: false, stage: "update_existing_offer_policies", status: updateOfferResponse.status, offerId: found.offerId, errors: updateOfferData.errors || updateOfferData, error: updateOfferData.errors?.[0]?.message || "eBay rejected the refreshed business policies. The existing offer was not republished." });
        }
        const publishResponse = await fetch("https://api.ebay.com/sell/inventory/v1/offer/" + encodeURIComponent(found.offerId) + "/publish", {
          method: "POST", headers: { ...auth, "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE }
        });
        const publishData = await readJson(publishResponse);
        if (!publishResponse.ok) {
          const lastError = publishData.errors?.[0]?.message || "Offer exists on eBay, but publication was not confirmed. It was not recreated.";
          await offerStore.setJSON(sku, { ...priorOffer, offerId: found.offerId, createdAt, cardId: card.id, title: card.title, format: card.format, price: card.price, status: found.status || "UNPUBLISHED", lastError, lastErrorStage: "publish_offer", lastErrorStatus: publishResponse.status, lastErrorDetails: publishData.errors || [], lastAttemptAt: new Date().toISOString() });
          return json(502, { ok: false, stage: "publish_offer", status: publishResponse.status, sku, offerId: found.offerId, offerCreated: true, errors: publishData.errors || publishData, error: lastError });
        }
        finalStatus = "PUBLISHED";
        listingId = publishData.listingId || listingId;
      }
      await offerStore.setJSON(sku, { offerId: found.offerId, createdAt, cardId: card.id, title: card.title, format: card.format, price: card.price, status: finalStatus, listingId, publishedAt: finalStatus === "PUBLISHED" ? new Date().toISOString() : null });
      return json(200, {
        ok: true, staged: false, published: finalStatus === "PUBLISHED",
        verified: true, reused: true, sku, offerId: found.offerId, listingId, status: finalStatus,
        format: found.format, marketplaceId: found.marketplaceId,
        listingDuration: found.listingDuration || null,
        price: found.pricingSummary?.auctionStartPrice || found.pricingSummary?.price || null,
        imageCount: imageUrls.length, createdAt,
        message: "Existing offer was located safely and publication was confirmed. No duplicate offer was created."
      });
    }
    if (priorOffer?.offerId) {
      return json(409, {
        ok: false, stage: "offer_not_found_by_sku", status: offersResponse.status,
        sku, recordedOfferId: priorOffer.offerId,
        error: "No offer was returned for this SKU, although a prior Offer ID is recorded. No new offer was created; investigate before retrying."
      });
    }
    const inventoryDescription = card.description + "\\n\\nPlease review all photos for the exact card and its condition.";
    const inventoryItem = {
      availability: { shipToLocationAvailability: { quantity: 1 } },
      packageWeightAndSize,
      ...tradingCardCondition,
      product: {
        title: card.title,
        description: inventoryDescription,
        imageUrls,
        aspects: makeAspects(card)
      }
    };

    const itemResponse = await fetch("https://api.ebay.com/sell/inventory/v1/inventory_item/" + encodeURIComponent(sku), {
      method: "PUT",
      headers: { ...auth, "Content-Type": "application/json", "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE },
      body: JSON.stringify(inventoryItem)
    });
    const itemData = await readJson(itemResponse);
    if (!itemResponse.ok && itemResponse.status !== 204) {
      return json(502, { ok: false, stage: "inventory_item", status: itemResponse.status, errors: itemData.errors || itemData, sku });
    }

    const pricingSummary = card.format === "AUCTION"
      ? { auctionStartPrice: { value: card.price.toFixed(2), currency: "USD" } }
      : { price: { value: card.price.toFixed(2), currency: "USD" } };
    const offer = {
      sku,
      marketplaceId: MARKETPLACE,
      format: card.format,
      categoryId: CATEGORY_ID,
      listingDescription: inventoryDescription,
      listingDuration: card.format === "AUCTION" ? card.duration : "GTC",
      pricingSummary,
      merchantLocationKey: MERCHANT_LOCATION_KEY,
      listingPolicies
    };
    const offerResponse = await fetch("https://api.ebay.com/sell/inventory/v1/offer", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json", "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE },
      body: JSON.stringify(offer)
    });
    const offerData = await readJson(offerResponse);
    if (!offerResponse.ok || !offerData.offerId) {
      return json(502, { ok: false, stage: "create_offer", status: offerResponse.status, errors: offerData.errors || offerData, inventoryItemSaved: true, sku });
    }

    const createdAt = new Date().toISOString();
    await offerStore.setJSON(sku, { offerId: offerData.offerId, createdAt, cardId: card.id, title: card.title, format: card.format, price: card.price });
    const verifyResponse = await fetch("https://api.ebay.com/sell/inventory/v1/offer/" + encodeURIComponent(offerData.offerId), { headers: { ...auth, "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE } });
    const verified = await readJson(verifyResponse);
    if (!verifyResponse.ok) {
      return json(502, { ok: false, stage: "verify_offer", status: verifyResponse.status, offerId: offerData.offerId, sku, error: verified.errors?.[0]?.message || "Offer was created but could not be verified." });
    }
    let finalStatus = verified.status;
    let listingId = verified.listingId || null;
    if (finalStatus !== "PUBLISHED") {
      const publishResponse = await fetch("https://api.ebay.com/sell/inventory/v1/offer/" + encodeURIComponent(verified.offerId) + "/publish", {
        method: "POST", headers: { ...auth, "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE }
      });
      const publishData = await readJson(publishResponse);
      if (!publishResponse.ok) {
        const lastError = publishData.errors?.[0]?.message || "Offer was created, but eBay did not confirm publication. Do not recreate it.";
        await offerStore.setJSON(sku, { offerId: verified.offerId, createdAt, cardId: card.id, title: card.title, format: card.format, price: card.price, status: verified.status || "UNPUBLISHED", lastError, lastErrorStage: "publish_offer", lastErrorStatus: publishResponse.status, lastErrorDetails: publishData.errors || [], lastAttemptAt: new Date().toISOString() });
        return json(502, { ok: false, stage: "publish_offer", status: publishResponse.status, sku, offerId: verified.offerId, offerCreated: true, errors: publishData.errors || publishData, error: lastError });
      }
      finalStatus = "PUBLISHED";
      listingId = publishData.listingId || listingId;
    }
    const publishedAt = finalStatus === "PUBLISHED" ? new Date().toISOString() : null;
    await offerStore.setJSON(sku, { offerId: verified.offerId, createdAt, cardId: card.id, title: card.title, format: card.format, price: card.price, status: finalStatus, listingId, publishedAt });

    return json(201, {
      ok: true, staged: false, published: finalStatus === "PUBLISHED", verified: true,
      sku, offerId: verified.offerId, listingId, status: finalStatus,
      format: verified.format, marketplaceId: verified.marketplaceId,
      listingDuration: verified.listingDuration || null,
      price: verified.pricingSummary?.auctionStartPrice || verified.pricingSummary?.price || null,
      imageCount: imageUrls.length, createdAt, publishedAt,
      message: finalStatus === "PUBLISHED" ? "eBay confirmed that the listing is live." : "Offer is not published yet; no duplicate was created."
    });
  } catch (error) {
    const safeMessage = String(error?.message || "Unknown error").replace(/https?:\/\/\S+/g, "[URL]").replace(/[\r\n]/g, " ").slice(0, 220);
    console.error("Generic eBay offer staging failed", JSON.stringify({ errorName: String(error?.name || "Error"), errorMessage: safeMessage }));
    return json(500, { ok: false, error: "Unexpected offer staging failure: " + safeMessage });
  }
};
