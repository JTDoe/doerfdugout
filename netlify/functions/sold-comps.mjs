const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
function json(status, body) { return new Response(JSON.stringify(body), { status, headers }); }
function median(values) { const a=[...values].sort((x,y)=>x-y); if(!a.length)return null; const m=Math.floor(a.length/2); return a.length%2?a[m]:(a[m-1]+a[m])/2; }
function norm(value) { return String(value||"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim().replace(/\s+/g," "); }
function hasPhrase(title, phrase) {
  const t=norm(title), p=norm(phrase);
  if(!p)return true;
  if(t.includes(p))return true;
  const compactT=t.replace(/ /g,""), compactP=p.replace(/ /g,"");
  return compactP.length>=3 && compactT.includes(compactP);
}
function variantMarker(title, setName) {
  const t=norm(title), set=norm(setName);
  const markers=["pink foil","pink refractor","pink parallel","pink","blue refractor","blue foil","orange refractor","orange foil","orange parallel","orange","gold refractor","gold foil","black refractor","red refractor","green refractor","sepia","negative","mojo","prism","refractor","image variation","variation","atomic","speckle","shimmer","sonar","raywave","wave refractor","xfractor"];
  const namedMarker=markers.find(marker => t.includes(marker));
  if(namedMarker)return namedMarker==="pink"?"pink short-print parallel":namedMarker;
  // Any serial-number notation is treated as a distinct numbered parallel
  // unless the card itself has a matching parallel specified.
  // Serial numbering for this insert uses conventional short print runs; a slash followed by the year (e.g. /2026) is not a parallel indicator.
  const serialMatch=String(title||"").match(/(?:\/\s*\d{1,3}\b|\b\d{1,3}\s*\/\s*\d{1,3}\b)/);
  if(serialMatch)return "numbered parallel ("+serialMatch[0].replace(/\s+/g,"")+" )";
  if(/\bcolor match\b/i.test(title))return "color match parallel";
  return "";
}
function serialDenominator(value) {
  const match=String(value||"").match(/(?:\\/\\s*|\\b\\d{1,4}\\s*\\/\\s*)(\\d{1,4})\\b/);
  return match?match[1]:"";
}
function classify(results, card) {
  const player=String(card.player||"").trim(), year=String(card.year||"").trim(), setName=String(card.set||"").trim(), number=String(card.number||"").trim(), parallel=String(card.parallel||"").trim();
  const targetRun=serialDenominator(card.serialNumber||card.description||card.title||"");
  const exact=[], related=[], excluded=[], rejected=[];
  const disqualifiers=[/\\b(?:psa|bgs|sgc|cgc|graded|slabbed)\\b/i,/\\b(?:lot of|card lot|bundle|complete set|team set)\\b/i,/\\b(?:autograph|autographed|on card auto|relic|patch card)\\b/i];
  for(const item of results){
    const title=item.title||"";
    const playerOk=player && hasPhrase(title,player);
    if(!playerOk){rejected.push(item);continue;}
    const yearOk=year && hasPhrase(title,year);
    const setOk=setName && hasPhrase(title,setName);
    const numberOk=number && hasPhrase(title,number);
    const marker=variantMarker(title,setName);
    const itemRun=serialDenominator(title);
    const exclusion=disqualifiers.find(pattern=>pattern.test(title));
    if(exclusion){excluded.push({...item,excludeReason:"Graded, lot, autograph or memorabilia listing"});continue;}
    const parallelOk=parallel ? (hasPhrase(title,parallel) || (norm(parallel)==="x fractor" && /\\bx\\s*fractor\\b/i.test(title))) : !marker;
    const matched=[yearOk,setOk,numberOk].filter(Boolean).length;
    const serialSame=!!targetRun&&itemRun===targetRun;
    const serialDifferent=!!targetRun&&!!itemRun&&itemRun!==targetRun;
    if(yearOk&&setOk&&numberOk&&parallelOk&&(!targetRun||serialSame)) {
      exact.push({...item,matchGroup:"Exact card"});
      continue;
    }
    // Rank relevant player sales by print-run proximity first, then product and parallel similarity.
    let score=0, tier="", notes=[];
    if(targetRun&&serialSame){score+=100;tier="Same player · same print run";notes.push("Same serial-number denominator /"+targetRun);}
    else if(targetRun&&serialDifferent){score+=55;tier="Same player · other numbered parallel";notes.push("Numbered /"+itemRun+" (target is /"+targetRun+")");}
    else if(itemRun){score+=45;tier="Same player · numbered card";notes.push("Numbered /"+itemRun);}
    else {score+=5;tier="Same player · unnumbered card";notes.push("No serial numbering shown");}
    if(setOk){score+=25;notes.push("Same product");}
    else if(/\\bchrome\\b/i.test(title)&&/\\bchrome\\b/i.test(setName)){score+=15;notes.push("Other Chrome product");}
    if(parallelOk&&parallel){score+=15;notes.push("Same parallel");}
    else if(marker){score-=5;notes.push("Different/unspecified parallel: "+marker);}
    if(yearOk){score+=5;notes.push("Same year");}
    if(numberOk){score+=5;notes.push("Same card number");}
    // For a numbered target, suppress unnumbered player cards; they are not meaningful close comps.
    if(targetRun && !itemRun){rejected.push(item);continue;}
    related.push({...item,matchScore:score,matchGroup:tier,matchNotes:notes});
  }
  related.sort((a,b)=>b.matchScore-a.matchScore);
  return {exact,related,excluded,rejected};
}

export default async (request) => {
  if (request.method !== "POST") return json(405, { ok:false, error:"Method not allowed" });
  let stage="configuration";
  try {
    if (!process.env.TRAWL_API_KEY || !process.env.DD_APP_ACCESS_CODE) return json(503, { ok:false, error:"Sold-comps service is not configured yet. Add the required secure Netlify environment variables first." });
    const body=await request.json();
    if(body.accessCode!==process.env.DD_APP_ACCESS_CODE)return json(401,{ok:false,error:"Workspace access code is incorrect."});
    const query=String(body.query||"").trim();
    if(query.length<4 || query.length>180)return json(400,{ok:false,error:"Enter a more specific card search query."});
    const now=new Date();
    const from=new Date(now.getTime()-90*24*60*60*1000).toISOString().slice(0,10);
    const to=now.toISOString().slice(0,10);
    const url=new URL("https://api.trawl.dev/ebay/v1/sold");
    url.searchParams.set("query",query);
    url.searchParams.set("site","EBAY_US");
    url.searchParams.set("date_from",from);
    url.searchParams.set("date_to",to);
    url.searchParams.set("max_pages","1");
    // Details can expose accepted Best Offer amounts for collectibles; this costs 2 credits per returned page.
    const researchLevel=body.researchLevel==="basic"?"basic":"detailed";
    // Basic searches request no Best Offer detail (1 credit/page); detailed searches include accepted-offer data (2 credits/page).
    url.searchParams.set("details",researchLevel==="basic"?"0":"1");
    stage="provider request";
    const response=await fetch(url,{headers:{"x-api-key":process.env.TRAWL_API_KEY,Accept:"application/json"}});
    stage="provider response";
    const responseText=await response.text();
    let data;
    try { data=JSON.parse(responseText); } catch(parseError) {
      console.error("Trawl sold comps returned non-JSON",response.status,responseText.slice(0,300));
      return json(502,{ok:false,error:"Sold comps provider returned an unreadable response. No pricing data was calculated."});
    }
    if(!response.ok){
      console.error("Trawl sold comps failed",response.status);
      return json(response.status===429?429:502,{ok:false,error:response.status===429?"The free sold-comps allowance or request rate has been reached.":"Sold comps provider returned an error. Try again later."});
    }
    stage="classifying sold results";
    const rawResults=Array.isArray(data.results)?data.results:[];
    const effectivePrice = x => x.details?.best_offer_accepted === true && Number(x.details?.sale_price) > 0 ? Number(x.details.sale_price) : Number(x.sale_price);
    const normalized=rawResults.map(x=>({title:x.title||"",price:effectivePrice(x)||null,listedPrice:Number(x.sale_price)||null,bestOfferAccepted:x.details?.best_offer_accepted===true,shipping:Number(x.shipping_price)||0,currency:data.currency||"USD",soldAt:x.date_sold||null,condition:x.condition_raw||x.condition||"",format:x.buying_format||"",link:x.item_link||"",itemId:x.item_id||"",image:x.image_url||""}));
    const card={player:String(body.player||""),year:String(body.year||""),set:String(body.set||""),number:String(body.number||""),parallel:String(body.parallel||""),serialNumber:String(body.serialNumber||"")};
    const classified=classify(normalized,card);
    const sorted=classified.exact.filter(x=>Number.isFinite(Number(x.price))&&Number(x.price)>0).sort((a,b)=>Number(a.price)-Number(b.price));
    const vals=sorted.map(x=>Number(x.price));
    const quantile=(arr,q)=>{if(!arr.length)return null;const pos=(arr.length-1)*q,base=Math.floor(pos),rest=pos-base;return arr[base+1]!==undefined?arr[base]+rest*(arr[base+1]-arr[base]):arr[base];};
    const q1=quantile(vals,.25),q3=quantile(vals,.75),iqr=q1===null||q3===null?null:q3-q1;
    const upperFence=iqr===null?null:q3+1.5*iqr;
    const lowerFence=iqr===null?null:Math.max(0,q1-1.5*iqr);
    const outliers=sorted.length>=4?sorted.filter(x=>Number(x.price)>upperFence||Number(x.price)<lowerFence):[];
    const outlierIds=new Set(outliers.map(x=>x.itemId||x.link||x.title));
    const core=sorted.filter(x=>!outlierIds.has(x.itemId||x.link||x.title));
    const prices=core.map(x=>Number(x.price));
    return json(200,{ok:true,query,windowDays:90,dateFrom:from,dateTo:to,resultCount:rawResults.length,exactMatchCount:classified.exact.length,relatedMatchCount:classified.related.length,excludedCount:classified.excluded.length,outlierCount:outliers.length,creditsCharged:data.credits_charged??null,providerRemaining:data.rate_limit_remaining??null,summary:{median:median(prices),average:prices.length?prices.reduce((a,b)=>a+b,0)/prices.length:null,low:prices.length?Math.min(...prices):null,high:prices.length?Math.max(...prices):null,priceCount:prices.length,method:outliers.length?"Tukey IQR outlier filter":"No statistical outliers identified",upperFence},results:core.slice(0,50),outlierResults:outliers.slice(0,30),relatedResults:classified.related.slice(0,30),excludedResults:classified.excluded.slice(0,20)});
  } catch(error) {
    console.error("DoerfDugout comps failed",stage,String(error?.name||"Error"),String(error?.message||error).slice(0,500));
    return json(500,{ok:false,error:"Sold-comps failed during "+stage+". Please do not retry repeatedly; send this message so the issue can be checked."});
  }
};
