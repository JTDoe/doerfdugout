const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
function json(status, body) { return new Response(JSON.stringify(body), { status, headers }); }
function median(values) { const a=[...values].sort((x,y)=>x-y); if(!a.length)return null; const m=Math.floor(a.length/2); return a.length%2?a[m]:(a[m-1]+a[m])/2; }

export default async (request) => {
  if (request.method !== "POST") return json(405, { ok:false, error:"Method not allowed" });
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
    url.searchParams.set("details","1");
    const response=await fetch(url,{headers:{"x-api-key":process.env.TRAWL_API_KEY,Accept:"application/json"}});
    const data=await response.json();
    if(!response.ok){
      console.error("Trawl sold comps failed",response.status);
      return json(response.status===429?429:502,{ok:false,error:response.status===429?"The free sold-comps allowance or request rate has been reached.":"Sold comps provider returned an error. Try again later."});
    }
    const results=Array.isArray(data.results)?data.results:[];
    const effectivePrice = x => x.details?.best_offer_accepted === true && Number(x.details?.sale_price) > 0 ? Number(x.details.sale_price) : Number(x.sale_price);
    const prices=results.map(effectivePrice).filter(x=>Number.isFinite(x)&&x>0);
    return json(200,{ok:true,query,windowDays:90,dateFrom:from,dateTo:to,resultCount:results.length,creditsCharged:data.credits_charged??null,providerRemaining:data.rate_limit_remaining??null,summary:{median:median(prices),average:prices.length?prices.reduce((a,b)=>a+b,0)/prices.length:null,low:prices.length?Math.min(...prices):null,high:prices.length?Math.max(...prices):null,priceCount:prices.length},results:results.slice(0,50).map(x=>({title:x.title||"",price:effectivePrice(x)||null,listedPrice:Number(x.sale_price)||null,bestOfferAccepted:x.details?.best_offer_accepted===true,shipping:Number(x.shipping_price)||0,currency:data.currency||"USD",soldAt:x.date_sold||null,condition:x.condition_raw||x.condition||"",format:x.buying_format||"",link:x.item_link||"",itemId:x.item_id||"",image:x.image_url||""}))});
  } catch(error) {
    console.error("DoerfDugout comps failed",String(error?.name||"Error"));
    return json(500,{ok:false,error:"Unexpected sold-comps error."});
  }
};
