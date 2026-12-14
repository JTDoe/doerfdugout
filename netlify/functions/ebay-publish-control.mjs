import { getStore } from "@netlify/blobs";
import { resolveListingPolicies } from "./lib/ebay-listing.js";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const MARKETPLACE = "EBAY_US";
const LOCATION = "doerfdugout-home-77316";
function json(status, body) { return new Response(JSON.stringify(body), { status, headers }); }
async function readJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; } catch { return { raw: raw.slice(0, 300) }; }
}
async function getAuth() {
  const store = getStore("doerfdugout-secrets");
  const saved = await store.get("ebay-oauth", { type: "json" });
  if (!saved?.refresh_token) throw new Error("No saved eBay authorization. Connect eBay first.");
  const { EBAY_CLIENT_ID, EBAY_CLIENT_SECRET } = process.env;
  if (!EBAY_CLIENT_ID || !EBAY_CLIENT_SECRET) throw new Error("eBay API credentials are not configured in Netlify.");
  const basic = Buffer.from(EBAY_CLIENT_ID + ":" + EBAY_CLIENT_SECRET).toString("base64");
  const response = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
    method: "POST",
    headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: saved.refresh_token })
  });
  const token = await readJson(response);
  if (!response.ok || !token.access_token) throw new Error(token.error || "eBay authorization refresh failed.");
  return { Authorization: "Bearer " + token.access_token, Accept: "application/json" };
}
async function check(auth, label, url, id) {
  const response = await fetch(url, { headers: auth });
  const data = await readJson(response);
  if (!response.ok) return { name: label, ok: false, status: response.status, detail: data.errors?.[0]?.message || data.error || "eBay check failed." };
  if (id) {
    const collectionKey = Object.keys(data).find(key => Array.isArray(data[key]));
    const rows = collectionKey ? data[collectionKey] : [];
    const idField = label === "Payment policy" ? "paymentPolicyId" : label === "Fulfillment policy" ? "fulfillmentPolicyId" : "returnPolicyId";
    const found = rows.some(row => String(row[idField] || row.policyId || "") === id);
    const available = rows.map(row => ({
      id: String(row[idField] || row.policyId || ""),
      name: String(row.name || row.policyName || "Unnamed policy")
    })).filter(row => row.id);
    return {
      name: label, ok: found,
      detail: found ? "Configured policy found." : "Configured policy ID was not returned by eBay.",
      ...(found ? {} : { available })
    };
  }
  return { name: label, ok: true, detail: "eBay returned this resource successfully." };
}
export default async (request) => {
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  try {
    if (!process.env.DD_APP_ACCESS_CODE) return json(503, { ok: false, error: "DD_APP_ACCESS_CODE is not configured." });
    const body = await request.json();
    if (body.accessCode !== process.env.DD_APP_ACCESS_CODE) return json(401, { ok: false, error: "Workspace access code is incorrect." });
    const store = getStore("doerfdugout-publish-control");
    const current = await store.get("settings", { type: "json" }) || { enabled: false };
    if (body.action === "status") return json(200, { ok: true, enabled: current.enabled === true, updatedAt: current.updatedAt || null, lastSchedulerRunAt: current.lastSchedulerRunAt || null, lastSchedulerStatus: current.lastSchedulerStatus || null, lastSchedulerMessage: current.lastSchedulerMessage || null, lastSchedulerDueCount: Number.isFinite(Number(current.lastSchedulerDueCount)) ? Number(current.lastSchedulerDueCount) : null, preflightPassed: current.preflightPassed === true, preflightAt: current.preflightAt || null });
    if (body.action === "disable") {
      await store.setJSON("settings", { ...current, enabled: false, updatedAt: new Date().toISOString(), changedBy: "workspace" });
      return json(200, { ok: true, enabled: false, message: "Automatic publishing is disabled. Existing scheduled jobs are retained." });
    }
    if (body.action === "enable") {
      if (current.preflightPassed !== true) return json(409, { ok: false, error: "Run a successful eBay preflight before enabling publishing." });
      await store.setJSON("settings", { ...current, enabled: true, updatedAt: new Date().toISOString() });
      return json(200, { ok: true, enabled: true, message: "Automatic publishing is enabled." });
    }
    if (body.action !== "preflight") return json(400, { ok: false, error: "Choose preflight, enable, disable, or status." });
    const auth = await getAuth();
    let policyCheck;
    try {
      const envelopePolicies = await resolveListingPolicies(auth, "ENVELOPE");
      const parcelPolicies = await resolveListingPolicies(auth, "PARCEL");
      policyCheck = { name: "Business policies", ok: true, detail: "Active payment, Standard Envelope, Ground Advantage, and return policies resolved from your eBay account.", policies: { envelope: envelopePolicies, parcel: parcelPolicies } };
    } catch (error) {
      policyCheck = { name: "Business policies", ok: false, detail: error.message };
    }
    const locationCheck = await check(auth, "Merchant location", "https://api.ebay.com/sell/inventory/v1/location/" + encodeURIComponent(LOCATION));
    const checks = [policyCheck, locationCheck];
    const passed = checks.every(item => item.ok);
    await store.setJSON("settings", { ...current, enabled: current.enabled === true && passed, preflightPassed: passed, checks, preflightAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    return json(200, { ok: true, passed, enabled: current.enabled === true && passed, checks, message: passed ? (current.enabled === true ? "Account-level checks passed. Automatic publishing remains enabled." : "Account-level checks passed. Turn automatic publishing on when you are ready.") : "One or more account-level checks failed. Publishing remains disabled." });
  } catch (error) {
    return json(502, { ok: false, enabled: false, error: String(error.message || "eBay preflight failed.").slice(0, 300) });
  }
};
