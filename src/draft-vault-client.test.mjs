import test from "node:test";
import assert from "node:assert/strict";
import { saveDraftToVault, listVaultDrafts, downloadVaultDraft, saveRecordToVault } from "./draft-vault-client.js";

test("Vault client sends original Blob directly to signed Supabase upload and finalizes metadata",async()=>{\n const prior=globalThis.fetch;const calls=[];\n globalThis.fetch=async(url,options)=>{calls.push({url,options});if(String(url).includes("/.netlify/functions/draft-vault")){const body=JSON.parse(options.body);if(body.action==="prepare")return new Response(JSON.stringify({ok:true,uploads:body.photos.map((p,i)=>({id:p.id,saveId:"save1",path:"drafts/card1/save1/"+p.id,side:p.side,mimeType:p.type,bytes:p.bytes,uploadUrl:"https://signed.supabase/upload/"+i}))}),{status:200});return new Response(JSON.stringify({ok:true,saved:true,photoCount:2}),{status:201});}return new Response(null,{status:200});};\n try{const photos=[{id:"pfront",side:"front",blob:new Blob(["frontbytes"],{type:"image/jpeg"})},{id:"pback",side:"back",blob:new Blob(["backbytes"],{type:"image/png"})}];const result=await saveDraftToVault({card:{id:"card-1",player:"test"},photos,accessCode:"test-code"});assert.equal(result.saved,true);assert.equal(calls.length,4);assert.equal(calls[0].options.headers["x-dd-access-code"],"test-code");assert.equal(JSON.parse(calls[0].options.body).action,"prepare");assert.equal(calls[1].options.body.size,10);assert.equal(calls[1].options.body.type,"image/jpeg");assert.equal(calls[2].options.body.type,"image/png");assert.equal(JSON.parse(calls[3].options.body).action,"finalize");assert.equal(calls[3].options.headers["x-dd-access-code"],"test-code");}finally{globalThis.fetch=prior;}\n});\ntest("Vault client reports server rejection without marking the draft saved", async()=>{
  const prior=globalThis.fetch;
  globalThis.fetch=async()=>new Response(JSON.stringify({ok:false,error:"Vault is unavailable"}),{status:503});
  try {
    await assert.rejects(()=>saveDraftToVault({card:{id:"x"},photos:[{blob:new Blob(["x"],{type:"image/jpeg"})}],accessCode:"x"}),/Vault is unavailable/);
  } finally {globalThis.fetch=prior;}
});

test("Vault list retrieves records using the workspace header",async()=>{
  const prior=globalThis.fetch;let headers;
  globalThis.fetch=async(_url,options)=>{headers=options.headers;return new Response(JSON.stringify({ok:true,cards:[{id:"a"}]}),{status:200});};
  try {assert.deepEqual(await listVaultDrafts("secret"),[{id:"a"}]);assert.equal(headers["x-dd-access-code"],"secret");}
  finally{globalThis.fetch=prior;}
});

test("restore downloads signed binary photo URLs and returns Blobs with metadata",async()=>{
 const prior=globalThis.fetch;let calls=0;
 globalThis.fetch=async(url,options)=>{calls++;if(String(url).includes("draft-vault?cardId="))return new Response(JSON.stringify({ok:true,card:{id:"card2",card_data:{name:"Rookie"}},photos:[{id:"front",side:"front",url:"https://signed/photo"}]}),{status:200});return new Response(new Blob(["photo-bytes"],{type:"image/jpeg"}),{status:200});};
 try{const result=await downloadVaultDraft("card2","code");assert.equal(result.record.id,"card2");assert.equal(result.photos.length,1);assert.equal(await result.photos[0].blob.text(),"photo-bytes");assert.equal(calls,2);}finally{globalThis.fetch=prior;}
});
test("existing record adapter converts stored photo data URLs to Blob for direct upload",async()=>{\n const prior=globalThis.fetch;let uploaded;globalThis.fetch=async(url,options)=>{if(String(url).includes("/.netlify/functions/draft-vault")){const body=JSON.parse(options.body);if(body.action==="prepare")return new Response(JSON.stringify({ok:true,uploads:[{id:"photo-0",saveId:"s",path:"p",side:"front",mimeType:"image/jpeg",bytes:3,uploadUrl:"https://signed/upload"}]}),{status:200});return new Response(JSON.stringify({ok:true,saved:true,photoCount:1}),{status:201});}uploaded=options.body;return new Response(null,{status:200});};\n try{await saveRecordToVault({id:"record-1",card:{player:"sample"},photos:[{role:"front",dataUrl:"data:image/jpeg;base64,ZmFrZQ=="}]},"code");assert.equal(uploaded.size,3);assert.equal(uploaded.type,"image/jpeg");}finally{globalThis.fetch=prior;}\n});ort test from "node:test";
import assert from "node:assert/strict";
import { saveDraftToVault, listVaultDrafts, downloadVaultDraft, saveRecordToVault } from "./draft-vault-client.js";

test("Vault client sends original Blob directly to signed Supabase upload and finalizes metadata",async()=>{\n const prior=globalThis.fetch;const calls=[];\n globalThis.fetch=async(url,options)=>{calls.push({url,options});if(String(url).includes("/.netlify/functions/draft-vault")){const body=JSON.parse(options.body);if(body.action==="prepare")return new Response(JSON.stringify({ok:true,uploads:body.photos.map((p,i)=>({id:p.id,saveId:"save1",path:"drafts/card1/save1/"+p.id,side:p.side,mimeType:p.type,bytes:p.bytes,uploadUrl:"https://signed.supabase/upload/"+i}))}),{status:200});return new Response(JSON.stringify({ok:true,saved:true,photoCount:2}),{status:201});}return new Response(null,{status:200});};\n try{const photos=[{id:"pfront",side:"front",blob:new Blob(["frontbytes"],{type:"image/jpeg"})},{id:"pback",side:"back",blob:new Blob(["backbytes"],{type:"image/png"})}];const result=await saveDraftToVault({card:{id:"card-1",player:"test"},photos,accessCode:"test-code"});assert.equal(result.saved,true);assert.equal(calls.length,4);assert.equal(calls[0].options.headers["x-dd-access-code"],"test-code");assert.equal(JSON.parse(calls[0].options.body).action,"prepare");assert.equal(calls[1].options.body.size,10);assert.equal(calls[1].options.body.type,"image/jpeg");assert.equal(calls[2].options.body.type,"image/png");assert.equal(JSON.parse(calls[3].options.body).action,"finalize");assert.equal(calls[3].options.headers["x-dd-access-code"],"test-code");}finally{globalThis.fetch=prior;}\n});\ntest("Vault client reports server rejection without marking the draft saved", async()=>{
  const prior=globalThis.fetch;
  globalThis.fetch=async()=>new Response(JSON.stringify({ok:false,error:"Vault is unavailable"}),{status:503});
  try {
    await assert.rejects(()=>saveDraftToVault({card:{id:"x"},photos:[{blob:new Blob(["x"],{type:"image/jpeg"})}],accessCode:"x"}),/Vault is unavailable/);
  } finally {globalThis.fetch=prior;}
});

test("Vault list retrieves records using the workspace header",async()=>{
  const prior=globalThis.fetch;let headers;
  globalThis.fetch=async(_url,options)=>{headers=options.headers;return new Response(JSON.stringify({ok:true,cards:[{id:"a"}]}),{status:200});};
  try {assert.deepEqual(await listVaultDrafts("secret"),[{id:"a"}]);assert.equal(headers["x-dd-access-code"],"secret");}
  finally{globalThis.fetch=prior;}
});

test("restore downloads signed binary photo URLs and returns Blobs with metadata",async()=>{
 const prior=globalThis.fetch;let calls=0;
 globalThis.fetch=async(url,options)=>{calls++;if(String(url).includes("draft-vault?cardId="))return new Response(JSON.stringify({ok:true,card:{id:"card2",card_data:{name:"Rookie"}},photos:[{id:"front",side:"front",url:"https://signed/photo"}]}),{status:200});return new Response(new Blob(["photo-bytes"],{type:"image/jpeg"}),{status:200});};
 try{const result=await downloadVaultDraft("card2","code");assert.equal(result.record.id,"card2");assert.equal(result.photos.length,1);assert.equal(await result.photos[0].blob.text(),"photo-bytes");assert.equal(calls,2);}finally{globalThis.fetch=prior;}
});
test("existing record adapter converts stored photo data URLs to multipart Blob save",async()=>{
 const prior=globalThis.fetch;let captured;
 globalThis.fetch=async(_url,options)=>{captured=options.body;return new Response(JSON.stringify({ok:true,saved:true,photoCount:1}),{status:201});};
 try{await saveRecordToVault({id:"record-1",card:{player:"sample"},photos:[{role:"front",dataUrl:"data:image/jpeg;base64,ZmFrZQ=="}]},"code");assert.equal(captured.get("photo:photo-0").size,3);assert.equal(captured.get("side:photo-0"),"front");}finally{globalThis.fetch=prior;}
});

test("failed signed photo upload stops before metadata finalize",async()=>{const prior=globalThis.fetch;let finalized=false;globalThis.fetch=async(url,options)=>{if(String(url).includes("/.netlify/functions/draft-vault")){const body=JSON.parse(options.body);if(body.action==="prepare")return new Response(JSON.stringify({ok:true,uploads:[{id:"p",path:"p",saveId:"s",side:"front",mimeType:"image/jpeg",bytes:1,uploadUrl:"https://signed/upload"}]}),{status:200});finalized=true;return new Response(JSON.stringify({ok:true}),{status:201});}return new Response("upload rejected",{status:403});};try{await assert.rejects(()=>saveDraftToVault({card:{id:"card-fail"},photos:[{blob:new Blob(["x"],{type:"image/jpeg"})}],accessCode:"code"}),/Photo 1 upload failed/);assert.equal(finalized,false);}finally{globalThis.fetch=prior;}});
