import crypto from "node:crypto";

function sign(value) {
  return crypto.createHmac("sha256", process.env.EBAY_CLIENT_SECRET).update(value).digest("hex");
}

export const handler = async () => {
  const { EBAY_CLIENT_ID, EBAY_CLIENT_SECRET, EBAY_RUNAME, EBAY_SCOPES } = process.env;
  if (!EBAY_CLIENT_ID || !EBAY_CLIENT_SECRET || !EBAY_RUNAME || !EBAY_SCOPES) {
    return { statusCode: 500, body: "Missing OAuth configuration. Check EBAY_CLIENT_ID, EBAY_CLIENT_SECRET, EBAY_RUNAME and EBAY_SCOPES." };
  }
  const nonce = crypto.randomBytes(24).toString("hex");
  const issued = String(Date.now());
  const payload = issued + "." + nonce;
  const state = payload + "." + sign(payload);
  const url = new URL("https://auth.ebay.com/oauth2/authorize");
  url.searchParams.set("client_id", EBAY_CLIENT_ID);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", EBAY_RUNAME);
  url.searchParams.set("scope", "https://api.ebay.com/oauth/api_scope https://api.ebay.com/oauth/api_scope/sell.inventory https://api.ebay.com/oauth/api_scope/sell.account https://api.ebay.com/oauth/api_scope/sell.fulfillment.readonly https://api.ebay.com/oauth/api_scope/sell.inquiry https://api.ebay.com/oauth/api_scope/sell.inquiry.read https://api.ebay.com/oauth/api_scope/commerce.notification.subscription");
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "login");
  return { statusCode: 302, headers: { Location: url.toString(), "Cache-Control": "no-store" }, body: "" };
};