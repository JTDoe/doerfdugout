import crypto from "node:crypto";

const TOKEN_URL = "https://api.ebay.com/identity/v1/oauth2/token";
const PUBLIC_KEY_URL = "https://api.ebay.com/commerce/notification/v1/public_key/";
const APP_SCOPE = "https://api.ebay.com/oauth/api_scope";
const CACHE_MS = 60 * 60 * 1000;

let appTokenCache = { value: null, expiresAt: 0 };
const publicKeyCache = new Map();

function json(statusCode, body) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

async function getApplicationToken() {
  const now = Date.now();
  if (appTokenCache.value && appTokenCache.expiresAt > now + 60_000) {
    return appTokenCache.value;
  }

  const clientId = process.env.EBAY_CLIENT_ID;
  const clientSecret = process.env.EBAY_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("Missing eBay production application credentials");
  }

  const basic = Buffer.from(clientId + ":" + clientSecret).toString("base64");
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: "Basic " + basic,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      scope: APP_SCOPE,
    }),
  });

  if (!response.ok) {
    throw new Error("eBay application token request failed: HTTP " + response.status);
  }

  const data = await response.json();
  if (!data.access_token || !data.expires_in) {
    throw new Error("eBay application token response was incomplete");
  }

  appTokenCache = {
    value: data.access_token,
    expiresAt: now + Number(data.expires_in) * 1000,
  };
  return appTokenCache.value;
}

async function getPublicKey(keyId) {
  const cached = publicKeyCache.get(keyId);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const accessToken = await getApplicationToken();
  const response = await fetch(PUBLIC_KEY_URL + encodeURIComponent(keyId), {
    headers: { Authorization: "Bearer " + accessToken },
  });

  if (!response.ok) {
    throw new Error("eBay public-key request failed: HTTP " + response.status);
  }

  const key = await response.json();
  if (!key.key || !key.digest || !key.algorithm) {
    throw new Error("eBay public-key response was incomplete");
  }

  publicKeyCache.set(keyId, {
    value: key,
    expiresAt: Date.now() + CACHE_MS,
  });
  return key;
}

async function verifyNotification(payload, signatureHeader) {
  if (!signatureHeader) return false;

  let signatureData;
  try {
    signatureData = JSON.parse(Buffer.from(signatureHeader, "base64").toString("utf8"));
  } catch {
    return false;
  }

  if (!signatureData.kid || !signatureData.signature) return false;

  const publicKey = await getPublicKey(signatureData.kid);
  if (!/^ECDSA$/i.test(publicKey.algorithm)) {
    throw new Error("Unsupported eBay notification signature algorithm");
  }

  const digest = String(publicKey.digest).toLowerCase();
  if (!/^sha(1|256|384|512)$/.test(digest)) {
    throw new Error("Unsupported eBay notification signature digest");
  }

  const verifier = crypto.createVerify(digest);
  verifier.update(JSON.stringify(payload), "utf8");
  verifier.end();
  return verifier.verify(publicKey.key, signatureData.signature, "base64");
}

export const handler = async (event) => {
  const method = (event.httpMethod || "").toUpperCase();

  if (method === "GET") {
    const challengeCode = event.queryStringParameters?.challenge_code;
    const verificationToken = process.env.EBAY_DELETION_VERIFICATION_TOKEN;
    const endpoint = process.env.EBAY_DELETION_ENDPOINT;

    if (!challengeCode || !verificationToken || !endpoint) {
      return { statusCode: 400, body: "Missing challenge configuration" };
    }

    const challengeResponse = crypto
      .createHash("sha256")
      .update(challengeCode, "utf8")
      .update(verificationToken, "utf8")
      .update(endpoint, "utf8")
      .digest("hex");

    return json(200, { challengeResponse });
  }

  if (method === "POST") {
    let payload;
    try {
      payload = JSON.parse(event.body || "");
    } catch {
      return { statusCode: 400, body: "Invalid JSON" };
    }

    if (payload?.metadata?.topic !== "MARKETPLACE_ACCOUNT_DELETION") {
      return { statusCode: 400, body: "Unsupported notification topic" };
    }

    try {
      const signatureHeader =
        event.headers?.["x-ebay-signature"] ||
        event.headers?.["X-EBAY-SIGNATURE"];
      const valid = await verifyNotification(payload, signatureHeader);
      if (!valid) return { statusCode: 412, body: "Invalid eBay notification signature" };

      // This private listing tool does not store buyer accounts or buyer
      // personal data. Do not log or persist notification payloads.
      // If persistent eBay-user records are added later, implement deletion
      // of those records here before acknowledging the notification.
      return { statusCode: 204, body: "" };
    } catch {
      // Avoid logging notification contents or credentials.
      return { statusCode: 500, body: "Notification verification unavailable" };
    }
  }

  return {
    statusCode: 405,
    headers: { Allow: "GET, POST" },
    body: "Method not allowed",
  };
};
