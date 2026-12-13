import { getStore } from "@netlify/blobs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
function json(status, body) { return new Response(JSON.stringify(body), { status, headers }); }

export default async (request) => {
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  try {
    if (!process.env.OPENAI_API_KEY || !process.env.DD_APP_ACCESS_CODE) {
      return json(503, { ok: false, error: "Bulk AI processing is not configured. Check the secure Netlify environment variables." });
    }
    const body = await request.json();
    if (body.accessCode !== process.env.DD_APP_ACCESS_CODE) return json(401, { ok: false, error: "Workspace access code is incorrect." });
    const photos = body.photos;
    if (!Array.isArray(photos) || photos.length < 1 || photos.length > 40) {
      return json(400, { ok: false, error: "Select between 1 and 40 photos for one bulk processing run." });
    }
    const totalBytes = photos.reduce((sum, photo) => sum + (typeof photo === "string" ? photo.length : 0), 0);
    if (totalBytes > 5_400_000 || photos.some(photo => typeof photo !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(photo) || photo.length > 900_000)) {
      return json(413, { ok: false, error: "The compressed photo batch is too large. Try fewer photos or lower-resolution copies." });
    }

    const store = getStore("doerfdugout-usage");
    const monthKey = "bulk-process-" + new Date().toISOString().slice(0, 7);
    const limit = Math.max(1, Number(process.env.DD_MONTHLY_BULK_PROCESS_LIMIT || 20));
    const before = await store.get(monthKey, { type: "json" }) || { calls: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
    if (before.calls >= limit) return json(429, { ok: false, error: "The monthly bulk AI processing limit of " + limit + " runs has been reached. This protects your API budget and resets next month." });
    await store.setJSON(monthKey, { ...before, calls: before.calls + 1, updatedAt: new Date().toISOString() });

    const prompt = `You are the combined photo-grouping and baseball-card identification assistant for DoerfDugout. The input contains numbered photos in the order captured. The seller normally photographs all views of one physical card before moving to the next card, but filenames are generic and must not be used as identity evidence.

TASK A — GROUP PHOTOS:
Group views of the SAME physical card. Assign each photo exactly one role: "front", "back", or "detail". A card may have one or more photos. Do not combine different physical cards just because they show the same player or design. Use visual identity, player, card number, design, and sequence context. If uncertain, create a separate low-confidence group and flag it for review. Every photo must appear exactly once.

TASK B — IDENTIFY EACH GROUP:
Use all photos in each group. First identify only what the images reliably show: sport, year (read copyright/year from the back), player, team, card number, manufacturer, visible product wording and visual clues. Do NOT guess the set if uncertain.
TASK B1 — AUTOMATIC CHECKLIST LOOKUP (REQUIRED ON EVERY CARD):
Use the web search tool in this same identification request. Search available checklists broadly using the sport + year + exact card number + player name. Do not assume a set name. Search across all plausible products/checklists for that sport and year, including manufacturer checklists and reputable checklist databases. A card number is only unique within its own set; treat it as a candidate key, not a globally unique ID. Compare candidate checklist entries against player/team/card number and visible design/product wording. If multiple sets share that number, retain multiple candidates and explain what distinguishes them. Prefer manufacturer/publisher sources, then established checklist databases. Never claim a checklist was checked unless search results actually support it. Record the best verified match, alternative candidates, source URLs and a concise evidence note. If no reliable checklist result is found, mark not_found; do not fabricate a match.
TASK B2 — SHORT PRINT / ODDS CHECK:
If checklist results or images suggest an insert, image variation, SP/SSP, case hit, numbered parallel or other scarce card, search published odds for the identified product and configuration. Record exact odds only when an authoritative source supports them; include product configuration (Hobby, Jumbo, Mega, Blaster, etc.) and source URL. Do not infer odds from another configuration or product. If odds cannot be verified, say unavailable. Distinguish published pack odds from print run and do not assign rarity solely from appearance.
Use the checklist evidence to correct the set, insert name and card number only when supported. Keep uncertain parallel identification separate from checklist identity. Carefully inspect the front and back for the Topps product logo, product wording, card-number prefix/format, design, copyright line, and any other visible set clues. In particular, distinguish these as separate products and NEVER use them interchangeably: "Topps Update" (paper flagship Update), "Topps Chrome" (Chrome flagship), and "Topps Chrome Update" (Chrome Update). If the evidence supports Chrome Update, the set field must say "Topps Chrome Update" (with the correct year); do not shorten it to "Topps Update" or "Topps Chrome". Also distinguish Chrome Update from regular Topps Update, Chrome flagship, Chrome Update variations/inserts, and other Chrome products. Use the back/card number and visible product marks together where possible; do not decide from a shiny finish alone. If the exact product cannot be established from the photos, leave the set uncertain, lower confidence, and add a specific uncertainty asking for set confirmation rather than silently guessing or substituting a different Topps product. For parallel identification, never infer a parallel from color, shine, foil, border, or pattern alone. If the card is clearly an unnumbered base card, set parallel to "Base". If a named parallel is clearly supported by visible text or reliable set-specific evidence, use its exact name. If the card is numbered but the parallel name cannot be established, leave parallel blank and add a specific uncertainty such as "Parallel name is not confirmed; seller must confirm before sold-price research." Do not treat the serial fraction (for example /99) as the parallel name. The comps research control requires a confirmed parallel value; "Base" is an explicit confirmation for unnumbered base cards.
Read only facts actually legible or supported by the images: player/card name, year, exact set/insert, card number, team, rookie status, parallel, serial fraction. Never infer a parallel from shine, foil, color, border, pattern, or design. Only report serial numbering when the stamped fraction is clearly legible. Do not invent missing fields. Provide a concise condition observation based only on visible corners, edges, surface, centering, print lines, glare, or obstructions; never assign a numeric grade. Draft an eBay title under 80 characters from verified facts. Also write a complete buyer-facing description in a short, readable 2-4 sentence format: identify the card using only verified facts (year, set/insert, player, card number, team, and parallel only when confirmed); say the exact card pictured is the one the buyer will receive; invite buyers to inspect the front and back photos for corners, edges, surface and centering; and state the card is sold as pictured. Do not include AI uncertainty, confidence, missing-field notes, condition warnings, grading claims, or internal instructions in the buyer description. Do not use generic filler as the entire description. Give a useful sold-search query.

TASK C — CONSERVATIVE RESEARCH ROUTING:
Return researchTier:
- "skip": ONLY when it is clearly an ordinary, unnumbered base/common card with no obvious rookie, star-player, insert, parallel, variation, autograph, or other value signal. This means no automatic Trawl search; it is a conservative screening heuristic, NOT a price estimate.
- "basic": a recognizable rookie, notable player, insert, or other card worth one basic sold-search credit to check its market.
- "detailed": clearly numbered, autograph, rare/short-print/variation, or another strong premium indicator where detailed accepted-offer data may matter. This is a two-credit detailed sold search.
- "review": identity or key details are too uncertain to choose safely. Do not spend Trawl credits automatically.
Do not label a card valuable merely because it is shiny. When uncertain, choose "review", not "skip". Do not estimate a dollar value.

Return ONLY valid JSON:
{"groups":[{"photos":[{"index":1,"role":"front"},{"index":2,"role":"back"}],"confidence":"high","reason":"Same player, card number, and design","card":{"cardName":"","year":"","set":"","number":"","team":"","parallel":"","rookie":"","serialNumber":"","conditionRecommendation":"Needs review","conditionNotes":"","title":"","description":"","compsQuery":"","confidence":"high","uncertainties":[]},"checklistResearch":{"status":"matched|multiple_candidates|not_found|not_checked","verifiedSet":"","verifiedCardName":"","candidateMatches":[{"set":"","number":"","player":"","evidence":""}],"sources":[{"title":"","url":"","type":"checklist"}],"odds":{"status":"found|unavailable|not_applicable","value":"","configuration":"","sourceUrl":""},"notes":[]},"researchTier":"basic","researchReason":"Rookie card; verify market"}]}
Use empty strings for unknown text fields. Card confidence must be high, medium, or low. Group confidence must be high, medium, or low. Every input photo index must appear exactly once. Do not return markdown or extra commentary.`;
    const content = [{ type: "input_text", text: prompt }];
    photos.forEach((image_url, index) => {
      content.push({ type: "input_text", text: "PHOTO " + (index + 1) });
      content.push({ type: "input_image", image_url, detail: "high" });
    });
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.1-terra", tools: [{ type: "web_search" }], tool_choice: "auto", input: [{ role: "user", content }], text: { format: { type: "json_object" } }, max_output_tokens: 9000 })
    });
    const result = await response.json();
    if (!response.ok) {
      console.error("OpenAI bulk processing failed", response.status, result?.error?.type || "api_error");
      return json(502, { ok: false, error: response.status === 429 ? "OpenAI rate limit or account quota reached. Check API billing and try again later." : "Bulk photo identification could not be completed." });
    }
    const outputText = (result.output || []).flatMap(item => item.content || []).filter(item => item.type === "output_text").map(item => item.text).join("\n");
    let processed;
    try { processed = JSON.parse(outputText); } catch { return json(502, { ok: false, error: "The AI returned an unreadable bulk result. Your intake was not changed." }); }
    if (!Array.isArray(processed.groups) || !processed.groups.length) return json(502, { ok: false, error: "The AI did not return any card groups." });
    const seen = [];
    for (const group of processed.groups) {
      if (!Array.isArray(group.photos) || !group.photos.length || !group.card || typeof group.card !== "object") return json(502, { ok: false, error: "The AI returned an incomplete card group." });
      if (!["high", "medium", "low"].includes(group.confidence)) group.confidence = "low";
      if (!["high", "medium", "low"].includes(group.card.confidence)) group.card.confidence = "low";
      if (!["skip", "basic", "detailed", "review"].includes(group.researchTier)) group.researchTier = "review";
      if (!Array.isArray(group.card.uncertainties)) group.card.uncertainties = [];if(!group.checklistResearch||typeof group.checklistResearch!=="object")group.checklistResearch={status:"not_checked",verifiedSet:"",verifiedCardName:"",candidateMatches:[],sources:[],odds:{status:"unavailable",value:"",configuration:"",sourceUrl:""},notes:["Checklist lookup was not returned."]};if(!["matched","multiple_candidates","not_found","not_checked"].includes(group.checklistResearch.status))group.checklistResearch.status="not_checked";if(!Array.isArray(group.checklistResearch.candidateMatches))group.checklistResearch.candidateMatches=[];if(!Array.isArray(group.checklistResearch.sources))group.checklistResearch.sources=[];if(!Array.isArray(group.checklistResearch.notes))group.checklistResearch.notes=[];
      for (const photo of group.photos) {
        if (!Number.isInteger(photo.index) || photo.index < 1 || photo.index > photos.length || !["front", "back", "detail"].includes(photo.role)) return json(502, { ok: false, error: "The AI returned an invalid photo assignment." });
        seen.push(photo.index);
      }
    }
    if (seen.length !== photos.length || new Set(seen).size !== photos.length) return json(502, { ok: false, error: "The AI could not account for every photo exactly once. Your intake was not changed." });
    const inputTokens = Number(result.usage?.input_tokens || 0);
    const outputTokens = Number(result.usage?.output_tokens || 0);
    const estimatedCostUsd = inputTokens * 1 / 1000000 + outputTokens * 5 / 1000000;
    const usageAfter = {
      calls: before.calls + 1,
      inputTokens: before.inputTokens + inputTokens,
      outputTokens: before.outputTokens + outputTokens,
      estimatedCostUsd: Number((before.estimatedCostUsd + estimatedCostUsd).toFixed(6)),
      updatedAt: new Date().toISOString()
    };
    await store.setJSON(monthKey, usageAfter);
    return json(200, { ok: true, groups: processed.groups, usage: result.usage || null, estimatedCostUsd, monthlyUsage: usageAfter, monthlyCallLimit: limit });
  } catch (error) {
    console.error("DoerfDugout bulk processing failed", String(error?.name || "Error"));
    return json(500, { ok: false, error: "Unexpected bulk AI processing error." });
  }
};
