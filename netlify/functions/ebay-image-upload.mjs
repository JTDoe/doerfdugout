import { getStore } from "@netlify/blobs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
// JSON/base64 avoids Netlify runtime multipart parsing; keep payload comfortably below body limits.
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const ALLOWED_TYPES = new Set([
  "image/jpeg", "image/png", "image/gif", "image/bmp", "image/tiff",
  "image/avif", "image/heic", "image/heif", "image/webp"
]);

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers });
}

async function readJson(response) {
  const raw = await response.text();
  try { return raw ? JSON.parse(raw) : {}; }
  catch { return { raw: raw.slice(0, 400) }; }
}

export default async (request) => {
  let stage = "request_validation";
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  if (!process.env.DD_APP_ACCESS_CODE) return json(503, { ok: false, error: "Workspace access is not configured." });

  try {
    stage = "read_json_payload";
    const body = await request.json();
    if (body.accessCode !== process.env.DD_APP_ACCESS_CODE) {
      return json(401, { ok: false, error: "Workspace access code is incorrect." });
    }

    const contentType = String(body.contentType || "");
    const fileName = String(body.fileName || "card-photo").slice(0, 160);
    const encoded = String(body.imageBase64 || "");
    if (!ALLOWED_TYPES.has(contentType)) {
      return json(400, { ok: false, error: "Use a supported JPG, PNG, GIF, BMP, TIFF, AVIF, HEIC, or WEBP photo." });
    }
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || !encoded.length) {
      return json(400, { ok: false, error: "The photo data was empty or invalid. Please select the photo again." });
    }
    const bytes = Buffer.from(encoded, "base64");
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) {
      return json(413, { ok: false, error: "Each compressed photo must be no larger than 3 MB." });
    }

    stage = "load_saved_ebay_authorization";
    const store = getStore("doerfdugout-secrets");
    const saved = await store.get("ebay-oauth", { type: "json" });
    if (!saved?.refresh_token) return json(409, { ok: false, error: "No saved eBay authorization." });

    const { EBAY_CLIENT_ID, EBAY_CLIENT_SECRET } = process.env;
    if (!EBAY_CLIENT_ID || !EBAY_CLIENT_SECRET) return json(503, { ok: false, error: "eBay credentials are not configured." });

    stage = "refresh_ebay_access_token";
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

    stage = "prepare_image_multipart";
    const upload = new FormData();
    upload.append("image", new Blob([bytes], { type: contentType }), fileName);
    stage = "upload_image_to_ebay_media_api";
    const response = await fetch("https://apim.ebay.com/commerce/media/v1_beta/image/create_image_from_file", {
      method: "POST",
      headers: { Authorization: "Bearer " + token.access_token, Accept: "application/json" },
      body: upload
    });
    const data = await readJson(response);
    if (!response.ok || !data.imageUrl) {
      console.error("eBay image upload failed", response.status, data.errors?.[0]?.errorId || "media_api_error");
      return json(502, {
        ok: false,
        stage: "image_upload",
        status: response.status,
        error: data.errors?.[0]?.message || "eBay could not process this photo."
      });
    }

    return json(201, {
      ok: true,
      imageUrl: data.imageUrl,
      imageIdUri: response.headers.get("location") || null,
      expirationDate: data.expirationDate || null,
      fileName,
      size: bytes.length,
      message: "Photo uploaded to eBay Picture Services."
    });
  } catch (error) {
    const safeMessage = String(error?.message || "Unknown error").replace(/https?:\/\/\S+/g, "[URL]").replace(/[\r\n]/g, " ").slice(0, 220);
    console.error("eBay photo upload diagnostic", JSON.stringify({ stage, errorName: String(error?.name || "Error").slice(0, 60), errorMessage: safeMessage }));
    return json(500, { ok: false, stage, error: "Upload failed during " + stage + ": " + safeMessage });
  }
};
