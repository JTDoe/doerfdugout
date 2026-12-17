import { createClient } from "@supabase/supabase-js";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers });
const cleanId = (value) => String(value || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 100);
const env = () => {
  const url = String(process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!url || !key) throw new Error("Draft Vault Supabase settings are missing in Netlify.");
  return { url, key, client: createClient(url, key, { auth: { persistSession: false } }) };
};
const authorized = (request) => !!process.env.DD_APP_ACCESS_CODE &&
  request.headers.get("x-dd-access-code") === process.env.DD_APP_ACCESS_CODE;
const pathFor = (cardId, photoId, ext) => `drafts/${cardId}/${photoId}.${ext}`;
const extFor = (type) => ({ "image/jpeg":"jpg", "image/png":"png", "image/webp":"webp" }[type] || "jpg");

export default async (request) => {
  if (!authorized(request)) return reply(process.env.DD_APP_ACCESS_CODE ? 401 : 503, { ok:false, error: process.env.DD_APP_ACCESS_CODE ? "Workspace access code is incorrect." : "Workspace access is not configured." });
  try {
    const { url, key, client } = env();
    if (request.method === "GET") {
      const cards = await client.from("dd_draft_vault_cards").select("id,card_data,photo_refs,status,created_at,updated_at").order("updated_at", { ascending:false }).limit(500);
      if (cards.error) throw cards.error;
      return reply(200, { ok:true, cards:cards.data || [] });
    }
    if (request.method !== "POST") return reply(405, { ok:false, error:"Use GET to list drafts or POST to save a draft." });
    const form = await request.formData();
    let card;
    try { card = JSON.parse(String(form.get("card") || "{}")); } catch { return reply(400, {ok:false,error:"Draft card JSON is invalid."}); }
    const cardId = cleanId(card.id);
    if (!cardId) return reply(400, {ok:false,error:"Draft ID is required."});
    const files = [...form.entries()].filter(([name, value]) => name.startsWith("photo:") && value instanceof File);
    if (!files.length || files.length > 12) return reply(400, {ok:false,error:"Attach between 1 and 12 photo files."});
    const storage = client.storage.from("dd-draft-vault");
    const refs = [];
    for (const [name, file] of files) {
      if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 1 || file.size > 8*1024*1024)
        return reply(413, {ok:false,error:"Each photo must be a JPEG, PNG, or WebP under 8 MB."});
      const photoId = cleanId(name.slice(6)) || crypto.randomUUID();
      const objectPath = pathFor(cardId, photoId, extFor(file.type));
      const { error } = await storage.upload(objectPath, file, { contentType:file.type, upsert:true, cacheControl:"3600" });
      if (error) throw error;
      refs.push({ id:photoId, path:objectPath, side:String(form.get("side:"+photoId)||"detail"), mimeType:file.type, bytes:file.size });
    }
    const row = { id:cardId, card_data:card, photo_refs:refs, status:String(card.status||"draft"), updated_at:new Date().toISOString() };
    const { error:dbError } = await client.from("dd_draft_vault_cards").upsert(row, { onConflict:"id" });
    if (dbError) {
      await storage.remove(refs.map(x=>x.path));
      throw dbError;
    }
    return reply(201, {ok:true, saved:true, cardId, photoCount:refs.length, photoRefs:refs, updatedAt:row.updated_at});
  } catch (error) {
    return reply(500, {ok:false,error:error?.message || "Draft Vault save failed."});
  }
};