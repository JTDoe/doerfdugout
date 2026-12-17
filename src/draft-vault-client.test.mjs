import test from "node:test";
import assert from "node:assert/strict";
import { saveDraftToVault, listVaultDrafts } from "./draft-vault-client.js";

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
