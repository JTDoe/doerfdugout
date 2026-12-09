export const MARKETPLACE = "EBAY_US";
export const CATEGORY_ID = "261328";
export const MERCHANT_LOCATION_KEY = "doerfdugout-home-77316";

const PREFERRED_POLICIES = {
  fulfillmentPolicyId: "405963247023",
  paymentPolicyId: "405963249023",
  returnPolicyId: "405963248023"
};

export const CONDITION_DESCRIPTOR_MAP = {
  "Near Mint or Better": "400010",
  "Excellent": "400011",
  "Very Good": "400012",
  "Poor": "400013"
};

export function isSupportedCardCondition(value) {
  return Object.hasOwn(CONDITION_DESCRIPTOR_MAP, value);
}

export async function readEbayJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; }
  catch { return { raw: raw.slice(0, 500) }; }
}

export async function resolveListingPolicies(auth) {
  const definitions = [
    ["fulfillmentPolicyId", "fulfillment_policy", "fulfillmentPolicies"],
    ["paymentPolicyId", "payment_policy", "paymentPolicies"],
    ["returnPolicyId", "return_policy", "returnPolicies"]
  ];
  const resolved = {};
  for (const [field, endpoint, collection] of definitions) {
    const response = await fetch("https://api.ebay.com/sell/account/v1/" + endpoint + "?marketplace_id=" + MARKETPLACE, { headers: auth });
    const data = await readEbayJson(response);
    if (!response.ok) throw new Error("Could not retrieve eBay " + endpoint.replace("_policy", "") + " policies (" + response.status + "): " + (data.errors?.[0]?.message || data.error || "request failed"));
    const policies = Array.isArray(data[collection]) ? data[collection] : [];
    const preferred = policies.find(policy => String(policy[field] || "") === PREFERRED_POLICIES[field]);
    const selected = preferred || policies.find(policy => policy.default === true || policy.isDefault === true) || (policies.length === 1 ? policies[0] : null);
    if (!selected?.[field]) throw new Error("No unambiguous active eBay " + endpoint.replace("_policy", "") + " policy was found. No listing was created.");
    resolved[field] = String(selected[field]);
  }
  return resolved;
}

export function makeAspects(card) {
  const aspects = {
    "Sport": ["Baseball"], "Player/Athlete": [card.name], "Season": [card.year],
    "Set": [card.set], "Team": [card.team], "Type": ["Sports Trading Card"],
    "Year Manufactured": [card.year]
  };
  if (card.number) aspects["Card Number"] = [card.number];
  if (card.parallel) aspects["Parallel/Variety"] = [card.parallel];
  if (/\\b(RC|rookie)\\b/i.test(card.title)) aspects["Features"] = ["Rookie"];
  return Object.fromEntries(Object.entries(aspects).filter(([, values]) => values.every(Boolean)));
}

export function buildInventoryItem(card) {
  if (!isSupportedCardCondition(card.condition)) throw new Error("Confirm a supported trading-card condition before publishing.");
  const weightMatch = String(card.weight || "3 oz").match(/(\\d+(?:\\.\\d+)?)\\s*(oz|ounce|ounces|lb|lbs|pound|pounds|g|gram|grams|kg|kilogram|kilograms)?/i);
  const weightValue = weightMatch ? Number(weightMatch[1]) : 3;
  const rawUnit = (weightMatch?.[2] || "oz").toLowerCase();
  const unit = ["lb","lbs","pound","pounds"].includes(rawUnit) ? "POUND"
    : ["g","gram","grams"].includes(rawUnit) ? "GRAM"
    : ["kg","kilogram","kilograms"].includes(rawUnit) ? "KILOGRAM" : "OUNCE";
  if (!Number.isFinite(weightValue) || weightValue <= 0) throw new Error("Enter a valid package weight, such as 3 oz.");
  const description = card.description + "\\n\\nPlease review all photos for the exact card and its condition.";
  return {
    description,
    inventoryItem: {
      availability: { shipToLocationAvailability: { quantity: 1 } },
      packageWeightAndSize: { weight: { value: weightValue, unit } },
      condition: "USED_VERY_GOOD",
      conditionDescriptors: [{ name: "40001", values: [CONDITION_DESCRIPTOR_MAP[card.condition]] }],
      product: { title: card.title, description, imageUrls: [card.photoUrls.front, card.photoUrls.back], aspects: makeAspects(card) }
    }
  };
}

export function buildOfferPayload(card, sku, description, listingPolicies) {
  const pricingSummary = card.format === "AUCTION"
    ? { auctionStartPrice: { value: Number(card.price).toFixed(2), currency: "USD" } }
    : { price: { value: Number(card.price).toFixed(2), currency: "USD" } };
  return {
    sku, marketplaceId: MARKETPLACE, format: card.format, categoryId: CATEGORY_ID,
    listingDescription: description,
    listingDuration: card.format === "AUCTION" ? card.duration : "GTC",
    pricingSummary, merchantLocationKey: MERCHANT_LOCATION_KEY, listingPolicies
  };
}
