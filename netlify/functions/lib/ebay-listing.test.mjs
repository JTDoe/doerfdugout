import test from "node:test";
import assert from "node:assert/strict";
import { buildInventoryItem, buildOfferPayload, isSupportedCardCondition } from "./ebay-listing.js";

const card = (overrides = {}) => ({
  id: "card-1", name: "Test Player", year: "2026", set: "Topps Chrome",
  number: "1", team: "Seattle Mariners", parallel: "Base", title: "2026 Topps Chrome Test Player #1",
  description: "Front and back shown.", condition: "Near Mint or Better",
  format: "AUCTION", price: 1.49, duration: "DAYS_7", weight: "3 oz",
  photoUrls: { front: "https://i.ebayimg.com/front.jpg", back: "https://i.ebayimg.com/back.jpg" },
  ...overrides
});

test("supports only the trading-card conditions configured for eBay", () => {
  assert.equal(isSupportedCardCondition("Near Mint or Better"), true);
  assert.equal(isSupportedCardCondition("Poor"), true);
  assert.equal(isSupportedCardCondition("Good"), false);
  assert.equal(isSupportedCardCondition("Acceptable"), false);
});

test("builds the shared trading-card inventory payload with condition descriptors and 3 oz", () => {
  const { inventoryItem, description } = buildInventoryItem(card());
  assert.equal(inventoryItem.condition, "USED_VERY_GOOD");
  assert.deepEqual(inventoryItem.conditionDescriptors, [{ name: "40001", values: ["400010"] }]);
  assert.deepEqual(inventoryItem.packageWeightAndSize, { weight: { value: 3, unit: "OUNCE" }, dimensions: { length: 6, width: 4, height: 0.25, unit: "INCH" } });
  assert.equal(inventoryItem.product.imageUrls.length, 2);
  assert.equal(inventoryItem.product.description, description);
});

test("parses a saved non-ounce package weight", () => {
  const { inventoryItem } = buildInventoryItem(card({ weight: "1.5 lb" }));
  assert.deepEqual(inventoryItem.packageWeightAndSize, { weight: { value: 1.5, unit: "POUND" }, dimensions: { length: 6, width: 4, height: 0.25, unit: "INCH" } });
});

test("builds auction and fixed-price offers from the same shared rules", () => {
  const policies = { fulfillmentPolicyId: "f", paymentPolicyId: "p", returnPolicyId: "r" };
  const auction = buildOfferPayload(card(), "DD-1", "Description", policies);
  assert.equal(auction.format, "AUCTION");
  assert.equal(auction.listingDuration, "DAYS_7");
  assert.deepEqual(auction.pricingSummary, { auctionStartPrice: { value: "1.49", currency: "USD" } });
  assert.deepEqual(auction.listingPolicies, policies);
  const fixed = buildOfferPayload(card({ format: "FIXED_PRICE", price: 24.5 }), "DD-2", "Description", policies);
  assert.equal(fixed.listingDuration, "GTC");
  assert.deepEqual(fixed.pricingSummary, { price: { value: "24.50", currency: "USD" } });
});
