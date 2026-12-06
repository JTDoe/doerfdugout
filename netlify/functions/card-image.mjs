import { getStore } from "@netlify/blobs";

const uploadKey = "dd-upload-2026-12-06-8f4d7c2a91b63e5f";
const storeName = "doerfdugout-card-images";

export default async (request) => {
  const url = new URL(request.url);
  const store = getStore(storeName);

  if (request.method === "POST" && url.pathname.endsWith("/card-image-upload")) {
    if (request.headers.get("x-upload-key") !== uploadKey) {
      return new Response("Unauthorized", { status: 401 });
    }
    let body;
    try { body = await request.json(); } catch { return new Response("Invalid JSON", { status: 400 }); }
    const allowed = new Set(["okamoto-front.jpg", "okamoto-back.jpg"]);
    if (!allowed.has(body.name) || typeof body.base64 !== "string") {
      return new Response("Invalid image payload", { status: 400 });
    }
    const bytes = Buffer.from(body.base64, "base64");
    if (bytes.length < 1000 || bytes.length > 5_000_000) {
      return new Response("Invalid image size", { status: 400 });
    }
    await store.set(body.name, bytes, { metadata: { contentType: "image/jpeg" } });
    return Response.json({ ok: true, name: body.name, bytes: bytes.length });
  }

  if (request.method === "GET") {
    const name = url.searchParams.get("name");
    if (!new Set(["okamoto-front.jpg", "okamoto-back.jpg"]).has(name)) {
      return new Response("Not found", { status: 404 });
    }
    const blob = await store.get(name, { type: "arrayBuffer" });
    if (!blob) return new Response("Not found", { status: 404 });
    return new Response(blob, {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "public, max-age=86400",
        "X-Content-Type-Options": "nosniff"
      }
    });
  }
  return new Response("Not found", { status: 404 });
};
