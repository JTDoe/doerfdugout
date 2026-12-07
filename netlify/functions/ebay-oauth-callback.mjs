import crypto from "node:crypto";
import { getStore } from "@netlify/blobs";

function page(title, message, ok = false) {
  const color = ok ? "#86efac" : "#fca5a5";
  return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title></head><body style="background:#0b1020;color:#f8fafc;font:16px system-ui;padding:40px"><main style="max-width:640px;margin:auto"><h1>${title}</h1><p style="color:${color};line-height:1.6">${message}</p><p>You can close this tab and return to DoerfDugout.</p></main></body></html>`, { status: ok ? 200 : 400, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

function validState(state) {
  if (!state || !process.env.EBAY_CLIENT_SECRET) return false;
  const parts = state.split(".");
  if (parts.length !== 3) return false;
  const [issued, nonce, signature] = parts;
  if (!/^\d{13}$/.test(issued) || !/^[a-f0-9]{48}$/.test(nonce)) return false;
  if (Date.now() - Number(issued) > 10 * 60 * 1000 || Number(issued) > Date.now() + 60_000) return false;
  const payload = issued + "." + nonce;
  const expected = crypto.createHmac("sha256", process.env.EBAY_CLIENT_SECRET).update(payload).digest("hex");
  const a = Buffer.from(signature, "hex");
  const b = Buffer.from(expected, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export default async (request, context) => {
  const params = new URL(request.url).searchParams;
  if (params.has("error")) return page("eBay connection not completed", "eBay did not grant access. Return to DoerfDugout and try again.");
  const code = params.get("code");
  if (!code || !validState(params.get("state"))) return page("Connection could not be verified", "The authorization response was missing a valid code or state. Start again from DoerfDugout.");
  const { EBAY_CLIENT_ID, EBAY_CLIENT_SECRET, EBAY_RUNAME } = process.env;
  if (!EBAY_CLIENT_ID || !EBAY_CLIENT_SECRET || !EBAY_RUNAME) return page("Server configuration incomplete", "One or more required eBay OAuth environment variables are missing.");
  let stage = "eBay token exchange";
  try {
    const basic = Buffer.from(EBAY_CLIENT_ID + ":" + EBAY_CLIENT_SECRET).toString("base64");
    const response = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
      method: "POST",
      headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: EBAY_RUNAME }),
    });
    const raw = await response.text();
    let data = {};
    try { data = JSON.parse(raw); } catch {}
    if (!response.ok || !data.refresh_token) {
      const errorCode = String(data.error || "missing_refresh_token").replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 80);
      console.error("OAuth diagnostic", JSON.stringify({ stage, httpStatus: response.status, errorCode, hasAccessToken: Boolean(data.access_token), hasRefreshToken: Boolean(data.refresh_token) }));
      return page("eBay token exchange failed", `eBay rejected the token exchange (HTTP ${response.status}; error: ${errorCode || "unknown"}). Check that the Production Client ID, Client Secret, and RuName all belong to the same Production keyset. No token values were logged or displayed.`);
    }
    stage = "secure token storage";
    const store = getStore("doerfdugout-secrets");
    await store.set("ebay-oauth", JSON.stringify({
      refresh_token: data.refresh_token,
      refresh_token_expires_in: data.refresh_token_expires_in,
      saved_at: new Date().toISOString(),
      scopes: "https://api.ebay.com/oauth/api_scope https://api.ebay.com/oauth/api_scope/sell.inventory https://api.ebay.com/oauth/api_scope/sell.account https://api.ebay.com/oauth/api_scope/sell.fulfillment.readonly https://api.ebay.com/oauth/api_scope/sell.inquiry https://api.ebay.com/oauth/api_scope/sell.inquiry.read https://api.ebay.com/oauth/api_scope/commerce.notification.subscription",
    }));
    return page("eBay connected successfully", "Your eBay authorization was exchanged and the refresh token was saved securely in Netlify Blobs. The token was not displayed in this page.", true);
  } catch (error) {
    const safeMessage = String(error?.message || "unknown error").replace(/https?:\/\/\S+/g, "[URL]").replace(/[\r\n]/g, " ").slice(0, 180);
    console.error("OAuth diagnostic", JSON.stringify({ stage, errorName: String(error?.name || "Error").slice(0, 60), errorMessage: safeMessage }));
    return page("Connection error", stage === "secure token storage"
      ? "eBay issued the authorization tokens, but secure storage failed. Check the Netlify function logs for the safe storage diagnostic."
      : "The server could not complete the eBay token exchange. Check the Netlify function logs for the safe exchange diagnostic.");
  }
};