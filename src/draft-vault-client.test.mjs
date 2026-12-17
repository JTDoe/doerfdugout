import test from "node:test";
import assert from "node:assert/strict";
import { saveDraftToVault, listVaultDrafts, downloadVaultDraft, saveRecordToVault } from "./draft-vault-client.js";

test("Vault client sends binary Blob multipart and workspace code, not Base64 data URLs", async () => {
  const prior=globalThis.fetch;
  let captured;
  globalThis.fetch=async (url,options)=>{captured={url,options};return new Response(JSON.stringify({ok:true,saved:true,photoCount:2}),{status:201,headers:{"Content-Type":"application/json"}});};
  try {
    const photos=[{id:"pfront",side:"front",blob:new Blob(["frontbytes"],{type:"image/jpeg"})},{id:"pback",side:"back",blob:new Blob(["backbytes"],{type:"image/png"})}];
    const result=await saveDraftToVault({card:{id:"card-1",player:"test"},photos,accessCode:"test-code"});
    assert.equal(result.saved,true);
    assert.equal(captured.url,"/.netlify/functions/draft-vault");
    assert.equal(captured.options.headers["x-dd-access-code"],"test-code");
    assert.equal(captured.options.body instanceof FormData,true);
    assert.equal(captured.options.body.get("photo:pfront").size,10);
    assert.equal(captured.options.body.get("photo:pback").type,"image/png");
    assert.equal(captured.options.body.get("card"),JSON.stringify({id:"card-1",player:"test"}));
    assert.equal("Content-Type" in captured.options.headers,false,"browser sets multipart boundary");
  } finally {globalThis.fetch=prior;}
});

test("Vault client reports server rejection without marking the draft saved", async()=>{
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
