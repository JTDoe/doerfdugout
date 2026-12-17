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
    let input;try{input=await request.json();}catch{return reply(400,{ok:false,error:"Draft Vault JSON request is invalid."});}
    const action=String(input.action||"prepare");
    if(action==="prepare"){
      const card=input.card,cardId=cleanId(card?.id),photos=input.photos||[];
      if(!cardId)return reply(400,{ok:false,error:"Draft ID is required."});
      if(!Array.isArray(photos)||!photos.length||photos.length>12)return reply(400,{ok:false,error:"Attach between 1 and 12 photo descriptors."});
      const saveId=crypto.randomUUID();
      const prepared=await Promise.all(photos.map(async photo=>{
        if(!/^image\/(jpeg|png|webp)$/.test(photo.type||"")||!Number.isFinite(photo.bytes)||photo.bytes<1||photo.bytes>15*1024*1024)
          throw new Error("Each photo must be JPEG, PNG, or WebP under 15 MB.");
        const photoId=cleanId(photo.id)||crypto.randomUUID(),objectPath=pathFor(cardId,saveId,photoId,extFor(photo.type));
        const encodedPath=objectPath.split("/").map(encodeURIComponent).join("/");
        const signed=await supa(url,key,`/storage/v1/object/upload/sign/dd-draft-vault/${encodedPath}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({expiresIn:300})});
        if(!signed.token)throw new Error("Supabase did not return a signed upload token.");
        return {id:photoId,saveId,path:objectPath,side:photo.side||"detail",mimeType:photo.type,bytes:photo.bytes,uploadUrl:url+`/storage/v1/object/upload/sign/dd-draft-vault/${encodedPath}?token=`+encodeURIComponent(signed.token)};
      }));
      return reply(200,{ok:true,cardId,saveId,uploads:prepared});
    }
    if(action==="abort"){
      const cardId=cleanId(input.cardId),refs=input.photoRefs||[];
      if(!cardId||!Array.isArray(refs)||!refs.length||refs.length>12)return reply(400,{ok:false,error:"Card ID and upload references are required to abort."});
      const valid=refs.every(ref=>{const refId=cleanId(ref?.id),saveId=cleanId(ref?.saveId);return ref?.id===refId&&ref?.saveId===saveId&&refId&&saveId&&["front","back","detail"].includes(ref?.side)&&ref.path===pathFor(cardId,saveId,refId,extFor(ref?.mimeType))&&["image/jpeg","image/png","image/webp"].includes(ref?.mimeType);});
      if(!valid)return reply(400,{ok:false,error:"Abort photo references are invalid."});
      await supa(url,key,"/storage/v1/object/dd-draft-vault",{method:"DELETE",headers:{"Content-Type":"application/json"},body:JSON.stringify({prefixes:refs.map(ref=>ref.path)})});
      return reply(200,{ok:true,aborted:true,photoCount:refs.length});
    }
    if(action==="finalize"){
      const card=input.card,cardId=cleanId(card?.id),refs=input.photoRefs||[];
      if(!cardId||!Array.isArray(refs)||!refs.length||refs.length>12)return reply(400,{ok:false,error:"Card metadata and between 1 and 12 uploaded photo references are required."});
      const validRefs=refs.every(ref=>{
        const refId=cleanId(ref?.id),saveId=cleanId(ref?.saveId),path=String(ref?.path||"");
        return ref?.id===refId&&ref?.saveId===saveId&&refId&&saveId&&["front","back","detail"].includes(ref?.side)&&path===pathFor(cardId,saveId,refId,extFor(ref?.mimeType))&&["image/jpeg","image/png","image/webp"].includes(ref?.mimeType)&&Number.isFinite(ref?.bytes)&&ref.bytes>0&&ref.bytes<=15*1024*1024;
      });
      if(!validRefs||new Set(refs.map(ref=>ref.id)).size!==refs.length)return reply(400,{ok:false,error:"Photo references are invalid, duplicated, or do not belong to this card."});
      // Read the prior references before replacement so only obsolete objects are removed after the new row commits.
      let priorRefs=[];
      try{const prior=await supa(url,key,table+"?id=eq."+encodeURIComponent(cardId)+"&select=photo_refs&limit=1");priorRefs=prior?.[0]?.photo_refs||[];}catch(error){throw new Error("Could not safely read the existing Vault photo references; refusing to replace this draft.");}
      const now=new Date().toISOString(),row={id:cardId,card_data:card,photo_refs:refs,status:String(card.status||"draft"),updated_at:now};
      try{await supa(url,key,table+"?on_conflict=id",{method:"POST",headers:{"Content-Type":"application/json","Prefer":"resolution=merge-duplicates,return=minimal"},body:JSON.stringify(row)});}catch(error){
        // New uploads have a unique saveId; remove only this failed attempt, never the prior saved card photos.
        try{await supa(url,key,"/storage/v1/object/dd-draft-vault",{method:"DELETE",headers:{"Content-Type":"application/json"},body:JSON.stringify({prefixes:refs.map(ref=>ref.path)})});}catch{}
        throw error;
      }
      const newPaths=new Set(refs.map(ref=>ref.path)),obsolete=priorRefs.map(ref=>ref?.path).filter(path=>typeof path==="string"&&path.startsWith(`drafts/${cardId}/`)&&!newPaths.has(path));
      if(obsolete.length){try{await supa(url,key,"/storage/v1/object/dd-draft-vault",{method:"DELETE",headers:{"Content-Type":"application/json"},body:JSON.stringify({prefixes:obsolete})});}catch{/* Metadata is safely saved; orphan cleanup can be retried later. */}}
      return reply(201,{ok:true,saved:true,cardId,photoCount:refs.length,photoRefs:refs,updatedAt:now});
    }
    return reply(400,{ok:false,error:"Unknown Draft Vault action."});
  }catch(error){return reply(500,{ok:false,error:error?.message||"Draft Vault save failed."});}
};