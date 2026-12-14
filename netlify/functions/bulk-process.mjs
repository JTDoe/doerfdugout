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

    // Long-running image analysis must not hold open a browser-facing Netlify request.
    // Stage the images in Blobs, then invoke a background worker with only a small job ID.
    if (!body.__runJob) {
      const photos = body.photos;
      if (!Array.isArray(photos) || photos.length < 1 || photos.length > 6) {
        return json(400, { ok: false, error: "Select between 1 and 6 photos for one identification group." });
      }
      const jobId = crypto.randomUUID();
      const store = getStore("doerfdugout-usage");
      await store.setJSON("bulk-job-" + jobId, { status: "queued", accessCode: body.accessCode, photos, createdAt: new Date().toISOString() });
      const workerUrl = new URL("/.netlify/functions/bulk-process-background", request.url);
      let invoked;
      try {
        invoked = await fetch(workerUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jobId, accessCode: body.accessCode }) });
      } catch (error) {
        await store.setJSON("bulk-job-" + jobId, { status: "failed", error: "Could not start background card identification. Please try again." });
        return json(502, { ok: false, error: "Could not start background card identification. Please try again." });
      }
      if (!invoked.ok && invoked.status !== 202) {
        await store.setJSON("bulk-job-" + jobId, { status: "failed", error: "The background card-identification service could not be started (HTTP " + invoked.status + ")." });
        return json(502, { ok: false, error: "The background card-identification service could not be started (HTTP " + invoked.status + ")." });
      }
      return json(202, { ok: true, jobId, status: "queued" });
    }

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
    const limit = Math.max(100, Number(process.env.DD_MONTHLY_BULK_PROCESS_LIMIT || 100));
    const before = await store.get(monthKey, { type: "json" }) || { calls: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
    if (before.calls >= limit) return json(429, { ok: false, error: "The monthly bulk AI processing limit of " + limit + " runs has been reached. This protects your API budget and resets next month." });

    const prompt = `You are the combined photo-grouping and baseball-card identification assistant for DoerfDugout. The input contains numbered photos in the order captured. The seller normally photographs all views of one physical card before moving to the next card, but filenames are generic and must not be used as identity evidence.

TASK A — GROUP PHOTOS:
Group views of the SAME physical card. Assign each photo exactly one role: "front", "back", or "detail". A card may have one or more photos. Do not combine different physical cards just because they show the same player or design. Use visual identity, player, card number, design, and sequence context. If uncertain, create a separate low-confidence group and flag it for review. Every photo must appear exactly once.

TASK B — PRODUCT-FIRST IDENTIFICATION (HIGHEST PRIORITY):
Use all photos in each group. Establish the product before attempting to name inserts, parallels, or rarity. Inspect the physical card itself, prioritizing the back: manufacturer/product logo, exact product wording, copyright year, card-number prefix/format, legal line, and product-specific design. Then inspect the front for matching branding and design. Treat paper flagship Update, Chrome flagship, and Chrome Update as three distinct products; never substitute one for another based on appearance or a shiny finish. Read year from the card, not the upload date or assumed release year. Record the visible evidence supporting the product choice. If the product cannot be established from the photos, leave the set uncertain rather than guessing.
After product identification, read the player, team, card number, insert name, rookie designation, and serial numbering from the images. Only assign a named parallel when supported by visible text, clearly legible numbering, or reliable product-specific evidence. Never infer a parallel from color, shine, foil, border, or pattern alone. A clearly unnumbered base card may be labeled "Base". Do not treat a serial fraction (for example /99) as the parallel name.
Use separate confidence values for the set, player, card number, insert, and parallel. Confidence must reflect evidence for that field, not confidence in the card overall. A strong player match must not make an uncertain set appear confirmed. The overall card confidence should be limited by the confidence in the exact product/set.
TASK B1 — TARGETED CHECKLIST VERIFICATION (CONDITIONAL, NOT BLANKET):
Do NOT search a checklist for every ordinary card. First use the photos to identify the exact product. If product/set, insert name, or card identity remains uncertain after visual inspection, use web search in this same request to find the most likely checklist candidates using sport + printed year + player + exact card number. Also search when the card has a potential value signal: rookie, notable player, insert, numbered card, possible variation/SP/SSP, autograph, case hit, or unusual design. For a clearly identified ordinary base/common card with no value signal, skip checklist search and set checklistResearch.status to "not_checked" with a brief reason. Search targeted likely products first when visual evidence gives clues; broaden across plausible products only when needed. A card number is unique only within a set, so compare candidate entries against player, team, number, product wording, and design. Retain multiple candidates when evidence does not distinguish them. Prefer manufacturer/publisher sources, then established checklist databases. Never claim a checklist was checked unless search results actually support it. Save source URLs and concise evidence. If no reliable result is found, mark not_found; do not fabricate a match.
TASK B2 — TARGETED ODDS CHECK (CONDITIONAL):
Search published pack odds only when checklist evidence or card appearance indicates a possible SP/SSP, image variation, case hit, or other scarce insert, or when exact odds would materially help identify the card. Do not search odds for ordinary base/common cards or routine low-value cards. Record exact odds only when an authoritative source supports them; include the exact product configuration (Hobby, Jumbo, Mega, Blaster, etc.) and source URL. Never transfer odds between configurations or products. If unavailable, say unavailable. Pack odds are not a print run.
Use checklist evidence to resolve uncertain product, insert name, and card number only when supported. Keep uncertainty in one field from contaminating confidence in other fields. If the product is uncertain, preserve the visible manufacturer/year/player/number facts and clearly flag only the unresolved set identity. For parallel identification, never infer a parallel from color, shine, foil, border, or pattern alone. If the card is clearly an unnumbered base card, set parallel to "Base". If a numbered card's parallel name cannot be established, leave it blank and record that specific uncertainty.
Read only facts actually legible or supported by the images: player/card name, year, exact set/insert, card number, team, rookie status, parallel, serial fraction. Never infer a parallel from shine, foil, color, border, pattern, or design. Only report serial numbering when the stamped fraction is clearly legible. Do not invent missing fields. Provide a concise condition observation based only on visible corners, edges, surface, centering, print lines, glare, or obstructions; never assign a numeric grade. Draft an eBay title under 80 characters from verified facts. Also write a complete buyer-facing description in a short, readable 2-4 sentence format: identify the card using only verified facts (year, set/insert, player, card number, team, and parallel only when confirmed); say the exact card pictured is the one the buyer will receive; invite buyers to inspect the front and back photos for corners, edges, surface and centering; and state the card is sold as pictured. Do not include AI uncertainty, confidence, missing-field notes, condition warnings, grading claims, or internal instructions in the buyer description. Do not use generic filler as the entire description. Give a useful sold-search query.

TASK C — CONSERVATIVE RESEARCH ROUTING:
Return researchTier:
- "skip": ONLY when it is clearly an ordinary, unnumbered base/common card with no obvious rookie, star-player, insert, parallel, variation, autograph, or other value signal. This means no automatic Trawl search; it is a conservative screening heuristic, NOT a price estimate.
- "basic": a recognizable rookie, notable player, insert, or other card worth one basic sold-search credit to check its market.
- "detailed": clearly numbered, autograph, rare/short-print/variation, or another strong premium indicator where detailed accepted-offer data may matter. This is a two-credit detailed sold search.
- "review": identity or key details are too uncertain to choose safely. Do not spend Trawl credits automatically.
Do not label a card valuable merely because it is shiny. When uncertain, choose "review", not "skip". Do not estimate a dollar value.

Return ONLY valid JSON:
{"groups":[{"photos":[{"index":1,"role":"front"},{"index":2,"role":"back"}],"confidence":"high","reason":"Same player, card number, and design","card":{"cardName":"","year":"","set":"","number":"","team":"","parallel":"","rookie":"","serialNumber":"","fieldConfidence":{"set":"high|medium|low","player":"high|medium|low","number":"high|medium|low","insert":"high|medium|low","parallel":"high|medium|low"},"conditionRecommendation":"Needs review","conditionNotes":"","title":"","description":"","compsQuery":"","confidence":"high","uncertainties":[]},"checklistResearch":{"status":"matched|multiple_candidates|not_found|not_checked","verifiedSet":"","verifiedCardName":"","candidateMatches":[{"set":"","number":"","player":"","evidence":""}],"sources":[{"title":"","url":"","type":"checklist"}],"odds":{"status":"found|unavailable|not_applicable","value":"","configuration":"","sourceUrl":""},"notes":[]},"researchTier":"basic","researchReason":"Rookie card; verify market"}]}
Use empty strings for unknown text fields. Card confidence must be high, medium, or low. Group confidence must be high, medium, or low. Every input photo index must appear exactly once. Do not return markdown or extra commentary.`;
    const content = [{ type: "input_text", text: prompt }];
    photos.forEach((image_url, index) => {
      content.push({ type: "input_text", text: "PHOTO " + (index + 1) });
      content.push({ type: "input_image", image_url, detail: "high" });
    });
    let response;
    try {
      response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-6.1-terra", tools: [{ type: "web_search" }], tool_choice: "auto", input: [{ role: "user", content }], max_output_tokens: 9000 }),
        signal: AbortSignal.timeout(12 * 60 * 1000)
      });
    } catch (error) {
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      console.error("OpenAI bulk request transport failure", error?.name || "Error", timedOut ? "timeout" : "network");
      return json(502, { ok: false, error: timedOut
        ? "Card identification timed out while the AI was processing this photo group. Your photos are still selected; try identifying a smaller batch."
        : "Could not connect to the AI card-identification service. Your photos are still selected; try again shortly.",
        diagnostic: { stage: "connection", type: error?.name || "network_error" } });
    }
    let result;
    const responseText = await response.text();
    try { result = JSON.parse(responseText); } catch {
      console.error("OpenAI bulk response was not JSON", response.status, responseText.slice(0, 300));
      return json(502, { ok: false, error: "The AI service returned an unreadable response (HTTP " + response.status + "). Your photos are still selected; try again shortly.",
        diagnostic: { stage: "response", httpStatus: response.status, type: "invalid_json" } });
    }
    if (!response.ok) {
      const apiError = result?.error || {};
      const errorType = String(apiError.type || apiError.code || "api_error").slice(0, 80);
      const errorMessage = String(apiError.message || "No additional details were provided by the AI service.").replace(/[\\r\\n]+/g, " ").slice(0, 360);
      const parameter = String(apiError.param || "").slice(0, 80);
      const requestId = String(response.headers.get("x-request-id") || "").slice(0, 100);
      console.error("OpenAI bulk processing failed", response.status, errorType, errorMessage, parameter, requestId);
      let message = "AI card identification failed (HTTP " + response.status + ", " + errorType + "): " + errorMessage + (parameter ? " [parameter: " + parameter + "]" : "");
      if (response.status === 401) message = "The AI service rejected its API credentials (HTTP 401). The site administrator needs to check the OpenAI API key.";
      else if (response.status === 429) message = "The AI service rate limit or API spending quota was reached (HTTP 429). Check OpenAI API billing/limits before trying again.";
      else if (response.status === 400 && /image|size|payload|token/i.test(String(apiError.message || ""))) message = "The AI service rejected this photo group's image payload (HTTP 400). Try fewer or smaller photos.";
      else if (response.status >= 500) message = "The AI service had a temporary server error (HTTP " + response.status + "). Your photos are still selected; try again shortly.";
      return json(502, { ok: false, error: message, diagnostic: { stage: "openai_api", httpStatus: response.status, type: errorType, parameter, requestId } });
    }
    const outputItems = Array.isArray(result.output) ? result.output : [];
    const outputText = outputItems.flatMap(item => item.content || []).filter(item => item.type === "output_text").map(item => item.text).join("\n");
    if (!outputText.trim()) {
      const incomplete = result.status === "incomplete";
      const reason = String(result.incomplete_details?.reason || "no_output").slice(0, 80);
      console.error("OpenAI bulk response contained no output text", result.status || "unknown", reason, result.usage?.output_tokens || 0);
      return json(502, { ok: false, error: incomplete && reason === "max_output_tokens"
        ? "The AI ran out of response space while identifying this photo group. Try a smaller batch of cards."
        : "The AI finished without returning a usable identification result. Your photos are still selected; try a smaller batch.",
        diagnostic: { stage: "model_output", status: result.status || "unknown", reason, outputTokens: Number(result.usage?.output_tokens || 0) } });
    }
    let processed;
    try { processed = JSON.parse(outputText); } catch {
      const incomplete = result.status === "incomplete";
      const reason = String(result.incomplete_details?.reason || "invalid_json").slice(0, 80);
      console.error("OpenAI bulk output was not valid JSON", result.status || "unknown", reason, result.usage?.output_tokens || 0);
      return json(502, { ok: false, error: incomplete && reason === "max_output_tokens"
        ? "The AI response was cut off because this photo group needed more response space. Try a smaller batch."
        : "The AI returned an incomplete identification result. Your photos are still selected; try a smaller batch.",
        diagnostic: { stage: "model_output", status: result.status || "unknown", reason, outputTokens: Number(result.usage?.output_tokens || 0) } });
    }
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
