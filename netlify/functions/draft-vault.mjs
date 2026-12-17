const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers });
const cleanId = (value) => String(value || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 100);
const env = () => {
  const url = String(process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!url || !key) throw new Error("Draft Vault Supabase settings are missing in Netlify.");
  return { url, key };
};
const authHeaders = (key) => ({ apikey:key, Authorization:`Bearer ${key}` });
const pathFor = (cardId, saveId, photoId, ext) => `drafts/${cardId}/${saveId}/${photoId}.${ext}`;
const extFor = (type) => ({ "image/jpeg":"jpg", "image/png":"png", "image/webp":"webp" }[type] || "jpg");
async function supa(url,key,path,options={}) {
  const response = await fetch(url+path,{...options,headers:{...authHeaders(key),...(options.headers||{})}});
  const body = await response.text();
  let parsed; try { parsed=body?JSON.parse(body):null; } catch { parsed=body; }
  if(!response.ok) throw new Error(parsed?.message||parsed?.error||`Supabase request failed (${response.status}).`);
  return parsed;
}
export default async (request) => {
  if (!process.env.DD_APP_ACCESS_CODE || request.headers.get("x-dd-access-code") !== process.env.DD_APP_ACCESS_CODE)
    return reply(process.env.DD_APP_ACCESS_CODE ? 401 : 503, { ok:false, error: process.env.DD_APP_ACCESS_CODE ? "Workspace access code is incorrect." : "Workspace access is not configured." });
  try {
    const { url, key } = env();
    const table="/rest/v1/dd_draft_vault_cards";
    if (request.method === "GET") {
      const cardId=cleanId(new URL(request.url).searchParams.get("cardId"));
      if(cardId){
        const rows=await supa(url,key,table+"?id=eq."+encodeURIComponent(cardId)+"&select=id,card_data,photo_refs,status,created_at,updated_at&limit=1");
        if(!rows.length)return reply(404,{ok:false,error:"Draft not found in Vault."});
        const row=rows[0], photos=[];
        for(const ref of row.photo_refs||[]){
          const signed=await supa(url,key,"/storage/v1/object/sign/dd-draft-vault/"+ref.path.split("/").map(encodeURIComponent).join("/"),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({expiresIn:300})});
          photos.push({...ref,url:url+"/storage/v1"+signed.signedURL});
        }
        return reply(200,{ok:true,card:row,photos});
      }
      const cards=await supa(url,key,table+"?select=id,card_data,photo_refs,status,created_at,updated_at&order=updated_at.desc&limit=500");
      return reply(200,{ok:true,cards});
    }
    if(request.method!=="POST") return reply(405,{ok:false,error:"Use GET to list drafts or POST to save a draft."});
    const form=await request.formData();
    let card; try{card=JSON.parse(String(form.get("card")||"{}"));}catch{return reply(400,{ok:false,error:"Draft card JSON is invalid."});}
    const cardId=cleanId(card.id);
    if(!cardId)return reply(400,{ok:false,error:"Draft ID is required."});
    const files=[...form.entries()].filter(([name,value])=>name.startsWith("photo:")&&value instanceof File);
    if(!files.length||files.length>12)return reply(400,{ok:false,error:"Attach between 1 and 12 photo files."});
    const refs=[];
    const saveId=crypto.randomUUID();
    for(const [name,file] of files){
      if(!/^image\/(jpeg|png|webp)$/.test(file.type)||file.size<1||file.size>8*1024*1024)
        return reply(413,{ok:false,error:"Each photo must be a JPEG, PNG, or WebP under 8 MB."});
      const photoId=cleanId(name.slice(6))||crypto.randomUUID();
      const objectPath=pathFor(cardId,saveId,photoId,extFor(file.type));
      const encodedPath=objectPath.split("/").map(encodeURIComponent).join("/");
      await supa(url,key,`/storage/v1/object/dd-draft-vault/${encodedPath}`,{method:"POST",headers:{"Content-Type":file.type,"x-upsert":"true"},body:file});
      refs.push({id:photoId,saveId,path:objectPath,side:String(form.get("side:"+photoId)||"detail"),mimeType:file.type,bytes:file.size});
    }
    const now=new Date().toISOString();
    const row={id:cardId,card_data:card,photo_refs:refs,status:String(card.status||"draft"),updated_at:now};
    // Each save gets a unique photo object prefix. A failed metadata upsert leaves\n    // the old record and old photos intact; new unreferenced objects can be cleaned\n    // up later without risking data loss.\n    await supa(url,key,table+"?on_conflict=id",{method:"POST",headers:{"Content-Type":"application/json","Prefer":"resolution=merge-duplicates,return=minimal"},body:JSON.stringify(row)});\n    return reply(201,{ok:true,saved:true,cardId,photoCount:refs.length,photoRefs:refs,updatedAt:now});
  }catch(error){return reply(500,{ok:false,error:error?.message||"Draft Vault save failed."});}
};