import test from "node:test";
import assert from "node:assert/strict";
import handler from "./draft-vault.mjs";

const oldEnv={code:process.env.DD_APP_ACCESS_CODE,url:process.env.SUPABASE_URL,key:process.env.SUPABASE_SERVICE_ROLE_KEY};
function setEnv(){process.env.DD_APP_ACCESS_CODE="vault-test";process.env.SUPABASE_URL="https://example.supabase.co";process.env.SUPABASE_SERVICE_ROLE_KEY="server-secret";}
function restoreEnv(){for(const [k,v] of [["DD_APP_ACCESS_CODE",oldEnv.code],["SUPABASE_URL",oldEnv.url],["SUPABASE_SERVICE_ROLE_KEY",oldEnv.key]])if(v===undefined)delete process.env[k];else process.env[k]=v;}
test("endpoint refuses missing or incorrect workspace access",async()=>{setEnv();try{const r=await handler(new Request("https://local/.netlify/functions/draft-vault",{method:"GET"}));assert.equal(r.status,401);}finally{restoreEnv();}});
test("POST uploads photo Blob then upserts card metadata; never exposes service key",async()=>{
 setEnv();const prior=globalThis.fetch;const calls=[];
 globalThis.fetch=async(url,opts)=>{calls.push({url,opts});if(String(url).includes("/storage/v1/object/"))return new Response(JSON.stringify({Key:"ok"}),{status:200});if(String(url).includes("/rest/v1/dd_draft_vault_cards"))return new Response(null,{status:201});return new Response("not found",{status:404});};
 try{
  const form=new FormData();form.append("card",JSON.stringify({id:"card1",name:"Test"}));form.append("photo:front",new Blob(["binary-photo"],{type:"image/jpeg"}),"front.jpg");form.append("side:front","front");
  const request=new Request("https://local/.netlify/functions/draft-vault",{method:"POST",headers:{"x-dd-access-code":"vault-test"},body:form});
  const response=await handler(request);const body=await response.json();assert.equal(response.status,201,JSON.stringify(body));assert.equal(body.saved,true);assert.equal(body.photoCount,1);
  assert.equal(calls.length,2);assert.match(calls[0].url,/storage\/v1\/object\/dd-draft-vault\/drafts\/card1\/front\.jpg$/);assert.equal(calls[0].opts.body.size,12);assert.equal(calls[0].opts.headers.Authorization,"Bearer server-secret");
  assert.match(calls[1].url,/rest\/v1\/dd_draft_vault_cards\?on_conflict=id$/);assert.equal(JSON.parse(calls[1].opts.body).id,"card1");
 }finally{globalThis.fetch=prior;restoreEnv();}
});
test("GET lists vault rows through Supabase server-side credentials",async()=>{
 setEnv();const prior=globalThis.fetch;globalThis.fetch=async(url,opts)=>{assert.match(url,/dd_draft_vault_cards\?select=/);assert.equal(opts.headers.apikey,"server-secret");return new Response(JSON.stringify([{id:"card1"}]),{status:200});};
 try{const response=await handler(new Request("https://local/.netlify/functions/draft-vault",{headers:{"x-dd-access-code":"vault-test"}}));assert.deepEqual((await response.json()).cards,[{id:"card1"}]);}finally{globalThis.fetch=prior;restoreEnv();}
});

test("failed metadata write never deletes or overwrites prior versioned photo objects",async()=>{
 setEnv();const prior=globalThis.fetch;const calls=[];
 globalThis.fetch=async(url,opts)=>{calls.push({url,opts});if(String(url).includes("/storage/v1/object/"))return new Response(JSON.stringify({Key:"uploaded"}),{status:200});return new Response(JSON.stringify({message:"simulated DB outage"}),{status:503});};
 try{
  const form=new FormData();form.append("card",JSON.stringify({id:"existing-card"}));form.append("photo:front",new Blob(["newphoto"],{type:"image/jpeg"}),"front.jpg");
  const response=await handler(new Request("https://local/.netlify/functions/draft-vault",{method:"POST",headers:{"x-dd-access-code":"vault-test"},body:form}));
  assert.equal(response.status,500);assert.equal(calls.length,2);assert.match(calls[0].url,/drafts\/existing-card\/[a-f0-9-]+\/front\.jpg$/);assert.equal(calls.some(c=>String(c.url).includes("/storage/v1/object/dd-draft-vault")&&c.opts.method==="DELETE"),false);
 }finally{globalThis.fetch=prior;restoreEnv();}
});
