// Client-side transport for the Supabase-backed Draft Vault.
// Sends photo Blobs as multipart files: no Base64 conversion or browser DB writes.
export async function saveDraftToVault({ card, photos, accessCode, onTiming }) {\n  const timing=typeof onTiming==="function"?onTiming:()=>{};\n  let stageStart=performance.now();\n  const mark=stage=>timing(stage,Math.round((performance.now()-stageStart)*10)/10);
  if (!card?.id || !Array.isArray(photos) || !photos.length) throw new Error("Card and photo files are required.");
  const descriptors=photos.map((photo,index)=>{
    if(!(photo?.blob instanceof Blob))throw new TypeError("Every Vault photo must be a Blob or File.");
    return {id:String(photo.id||`photo-${index}`).replace(/[^A-Za-z0-9_-]/g,""),side:photo.side||(index===0?"front":index===1?"back":"detail"),type:photo.blob.type,bytes:photo.blob.size};
  });
  const prepare=await fetch("/.netlify/functions/draft-vault",{method:"POST",headers:{"Content-Type":"application/json","x-dd-access-code":accessCode},body:JSON.stringify({action:"prepare",card,photos:descriptors})});
  const prepared=await prepare.json().catch(()=>({}));\n  mark("Vault prepare API + response");stageStart=performance.now();
  if(!prepare.ok||!prepared.ok)throw new Error(prepared.error||`Vault upload preparation failed (HTTP ${prepare.status}).`);
  let refs;
  try{refs=await Promise.all(photos.map(async(photo,index)=>{
    const upload=prepared.uploads[index];
    const response=await fetch(upload.uploadUrl,{method:"PUT",headers:{"Content-Type":photo.blob.type},body:photo.blob});
    if(!response.ok)throw new Error(`Photo ${index+1} upload failed (HTTP ${response.status}). Draft metadata was not committed.`);
    const {uploadUrl,...ref}=upload;return ref;
  }));mark("parallel photo PUT uploads ("+photos.length+" files)");stageStart=performance.now();}catch(error){
    // Best-effort remove partial objects from this upload attempt; prior saved photos are on different save IDs.
    await fetch("/.netlify/functions/draft-vault",{method:"POST",headers:{"Content-Type":"application/json","x-dd-access-code":accessCode},body:JSON.stringify({action:"abort",cardId:prepared.cardId,photoRefs:prepared.uploads})}).catch(()=>{});
    throw error;
  }
  const finalize=await fetch("/.netlify/functions/draft-vault",{method:"POST",headers:{"Content-Type":"application/json","x-dd-access-code":accessCode},body:JSON.stringify({action:"finalize",card,photoRefs:refs})});
  const result=await finalize.json().catch(()=>({}));
  mark("Vault finalize API + response");\n  if(!finalize.ok||!result.ok)throw new Error(result.error||`Vault metadata save failed (HTTP ${finalize.status}). Photos are uploaded but draft metadata is not committed.`);
  return result;
}
export async function listVaultDrafts(accessCode) {
  const response = await fetch("/.netlify/functions/draft-vault", {headers:{"x-dd-access-code":accessCode}});
  const result = await response.json().catch(()=>({}));
  if (!response.ok || !result.ok) throw new Error(result.error || `Draft Vault list failed (HTTP ${response.status}).`);
  return result.cards || [];
}

export async function downloadVaultDraft(cardId, accessCode) {
  const response=await fetch("/.netlify/functions/draft-vault?cardId="+encodeURIComponent(cardId),{headers:{"x-dd-access-code":accessCode}});
  const result=await response.json().catch(()=>({}));
  if(!response.ok||!result.ok)throw new Error(result.error||`Vault restore failed (HTTP ${response.status}).`);
  const photos=[];
  for(const ref of result.photos||[]){
    const image=await fetch(ref.url);
    if(!image.ok)throw new Error("Could not download Vault photo "+ref.id+".");
    photos.push({...ref,blob:await image.blob()});
  }
  return {record:result.card,photos};
}
export async function saveRecordToVault(record, accessCode) {
  const photos=[];
  for(let index=0;index<(record?.photos||[]).length;index++){
    const photo=record.photos[index];
    let blob=photo.blob;
    if(!(blob instanceof Blob)){
      const dataUrl=photo.dataUrl||photo.dataURL;
      if(typeof dataUrl!=="string"||!dataUrl.startsWith("data:"))throw new Error("Saved card photo "+(index+1)+" has no supported binary or data URL.");
      const response=await fetch(dataUrl);
      blob=await response.blob();
    }
    photos.push({id:String(photo.id||"photo-"+index),side:photo.role||photo.side||(index===0?"front":index===1?"back":"detail"),name:photo.name||"card-photo-"+index,blob});
  }
  return saveDraftToVault({card:record,photos,accessCode});
}
