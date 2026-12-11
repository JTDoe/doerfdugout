import { getStore } from "@netlify/blobs";
const headers={"Content-Type":"application/json","Cache-Control":"no-store"};
const json=(status,body)=>new Response(JSON.stringify(body),{status,headers});
export default async(request)=>{
 if(request.method!=="POST")return json(405,{ok:false,error:"Method not allowed"});
 try{
  const body=await request.json();
  if(!process.env.DD_APP_ACCESS_CODE)return json(503,{ok:false,error:"Workspace access is not configured."});
  if(body.accessCode!==process.env.DD_APP_ACCESS_CODE)return json(401,{ok:false,error:"Workspace access code is incorrect."});
  const id=String(body.cardId||"").replace(/[^A-Za-z0-9_-]/g,"").slice(0,100);
  if(!id||!body.photos?.front||!body.photos?.back)return json(400,{ok:false,error:"Both card photos are required."});
  const store=getStore("doerfdugout-card-photos");
  const refs={};
  for(const side of ["front","back"]){
   const encoded=String(body.photos[side].imageBase64||"");
   const type=String(body.photos[side].contentType||"image/jpeg");
   if(!/^image\/(jpeg|png|webp)$/.test(type)||!encoded||encoded.length>4_300_000||!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded))return json(400,{ok:false,error:"A card photo is invalid or larger than 3 MB."});
   const bytes=Buffer.from(encoded,"base64");
   if(!bytes.length||bytes.length>3*1024*1024)return json(413,{ok:false,error:"Each compressed photo must be no larger than 3 MB."});
   const key="card-"+id+"-"+side;
   await store.setJSON(key,{imageBase64:encoded,contentType:type,cardId:id,side});
   const saved=await store.get(key,{type:"json"});
   if(!saved||saved.cardId!==id||saved.side!==side||saved.imageBase64!==encoded||saved.contentType!==type){
    return json(500,{ok:false,error:"The "+side+" photo was uploaded but could not be verified in secure storage. The listing was not scheduled."});
   }
   refs[side]=key;
  }
  return json(201,{ok:true,verified:true,photoRefs:refs,verifiedSides:["front","back"]});
 }catch(error){return json(500,{ok:false,error:error.message||"Could not save card photos securely."});}
};