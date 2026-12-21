import { getStore } from "@netlify/blobs";
import { searchExternalChecklist } from "./lib/external-checklist-search.mjs";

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
      if (!Array.isArray(photos) || photos.length < 1 || photos.length > 10) {
        return json(400, { ok: false, error: "Select between 1 and 10 photos for one identification group." });
      }
      const jobId = crypto.randomUUID();
      const store = getStore("doerfdugout-usage");
      // Keep the photo payload out of the status record so progress checks stay small and fast.
      await store.setJSON("bulk-job-photos-" + jobId, { photos });
      await store.setJSON("bulk-job-" + jobId, { status: "queued", accessCode: body.accessCode, createdAt: new Date().toISOString() });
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
    const limit = Math.max(1, Math.min(100, Number(process.env.DD_MONTHLY_BULK_PROCESS_LIMIT || 100)));
    const before = await store.get(monthKey, { type: "json" }) || { calls: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
    if (before.calls >= limit) return json(429, { ok: false, error: "The monthly bulk AI processing limit of " + limit + " runs has been reached. This protects your API budget and resets next month." });

    const prompt = `You are DoerfDugout's fast baseball-card photo grouping and listing assistant. The numbered photos are in upload order. The seller normally photographs the front and back of each physical card together before moving to the next card.

TASK 1 — GROUP PHOTOS:
Group photos of the SAME physical card. Assign every photo exactly one role: "front", "back", or "detail". Use player, card number, design, and sequence. Do not combine different cards just because they show the same player. Every photo must appear exactly once. If pairing is genuinely unclear, keep photos separate and lower confidence.

TASK 2 — IDENTIFY WHAT IS ACTUALLY PRINTED:
Use the images as the primary source. Read visible words on the FRONT and BACK carefully, including large insert names, product names, card numbers, logos, copyright year, player, team, rookie designation, and serial numbering. Printed insert wording on the card itself is strong evidence: if the card face visibly says "Chrome Rivals", identify the insert as Chrome Rivals rather than replacing it with a generic checklist candidate. Transcribe readable wording; do not overlook large text because web/checklist candidates suggest something else.
Distinguish Topps Update (paper), Topps Chrome, and Topps Chrome Update. Use the printed product wording, logos, copyright year, and card-number format. Do not guess a set if the images do not establish it; leave only that field blank or uncertain while preserving all other facts that are clear. Do not invent missing fields. CRITICAL TITLE RULE: If year, product/set, insert, or card number is not visibly supported, OMIT that element from the title. Never fill unknown set/year/number with a likely product name, generic Topps Chrome, or a guessed checklist result. A title must not be more certain than the card fields. When set is blank or uncertain, do not say Topps Chrome, Chrome Update, Update, or any other release in the title unless that exact product is visibly established. If only player/team/rookie status are verified, use those facts alone.
Keep PARALLEL and SERIAL NUMBER as two separate fields. The parallel field is the actual card version (for example Base, Refractor, X-Fractor, RayWave, Gold); the serialNumber field is the stamped print-run number (for example 26/99 or 01/10). A serial stamp does NOT by itself prove the card is a parallel: numbered base cards exist. If the card is visibly the base design with only a serial stamp, set parallel to "Base" and put the full stamped number in serialNumber. If the parallel name is visibly printed, put that name in parallel and the stamp in serialNumber. Never put "/99" or "26/99" in the parallel field. Also inspect the chrome surface, borders, and refractor pattern, not only the printed words. Name a well-known parallel when its look is clearly recognizable, even if the name is not printed. Use "Refractor" for an ordinary prism refractor, "X-Fractor" for a repeating X or crosshatch, "RayWave" for a wavy ray or ripple, "Prism" for a geometric prism that is not an X, "Atomic" for the atomic pattern, "Sepia" for a clearly sepia refractor, "Negative" for a negative-image refractor, and "Superfractor" for that distinctive finish. Use a color name such as Gold, Orange, Red, Blue, Green, Pink, Purple, or Black when that color is an obvious border or refractor color, not a small accent or photo glare. A printed parallel name still wins when it is visible. A serial number can support a color you already see, but never choose the color from the fraction alone. Do not invent a parallel from generic chrome shine, speckles, or a pattern you cannot name confidently. If two versions are plausible, leave parallel blank and explain the uncertainty without discarding a readable serial number. A clearly identified parallel is a verified fact: include it in the title and sold-search query.
CHECKLIST-GUIDED SET IDENTIFICATION (do this during this same AI pass; do not make a second AI call):
First extract manufacturer, copyright/release year, sport, player, visible card number, and any printed product/insert wording. Treat manufacturer + year as the search scope, NOT as proof of a specific set. Then actively compare the card against plausible checklist/product families for that manufacturer and year. For Topps baseball, consider that year's flagship/base release, Update, Chrome, Chrome Update, flagship/Chrome inserts, specialty releases, and any clearly indicated product family; include other plausible families when evidence warrants. Use card-number prefixes, back-side copyright/product text, logos, insert names, design, and checklist-style player/card-number combinations as discriminators. Do not assume every candidate product exists in every year, and do not claim a checklist match unless supported by a specific matching player/card number/set or printed evidence.
Return a short ranked set of plausible candidates in checklistResearch.candidateMatches, each with set, cardName/number if known, evidence, and confidence. If one candidate is clearly supported, set checklistResearch.status="matched" and verifiedSet/verifiedCardName accordingly. If multiple remain plausible, use "multiple_candidates", keep card.set uncertain rather than forcing a guess, and explain distinguishing evidence still missing. If no reliable match, use "not_found". If no checklist-level evidence is available, use "not_checked" and say so honestly in notes. Set fieldConfidence.set based on evidence. This is reasoning-based candidate matching in this pass, NOT a live external checklist/database lookup; never invent source URLs or claim you consulted a website. Sources must remain empty unless an actual source is supplied in the input. Do not research pack odds or prices here.
Do not let set uncertainty prevent identifying player, year, manufacturer, visible card number, insert wording, parallel, or serial stamp. Do not create unsupported candidate lists.

TASK 3 — LISTING:
Provide a concise condition observation based only on visible corners, edges, surface, centering, print lines, glare, or obstructions; never assign a numeric grade. Draft an eBay title under 80 characters using verified facts. Write a complete buyer-facing description in 2-4 readable sentences: identify the card using verified facts; say the exact card pictured is the one the buyer will receive; invite buyers to inspect the front and back photos for corners, edges, surface and centering; and state the card is sold as pictured. Do not include AI uncertainty, confidence, missing-field notes, or internal instructions in the buyer description. Give a useful sold-search query.

TASK 4 — RESEARCH ROUTING:
Return researchTier:
- "skip": only a clearly ordinary, unnumbered base/common card with no obvious rookie, notable player, insert, parallel, variation, autograph, or other value signal.
- "basic": recognizable rookie, notable player, insert, or other card worth a basic sold-search check.
- "detailed": clearly numbered, autograph, rare/short-print/variation, or another strong premium indicator.
- "review": identity or key details are too uncertain to choose safely.
Do not estimate a dollar value. When uncertain, choose "review", not "skip".

Return ONLY valid JSON in this shape:
{"groups":[{"photos":[{"index":1,"role":"front"},{"index":2,"role":"back"}],"confidence":"high","reason":"Same player, card number, and design","card":{"cardName":"","player":"","manufacturer":"","year":"","set":"","number":"","team":"","parallel":"","rookie":"","serialNumber":"","fieldConfidence":{"set":"high|medium|low","player":"high|medium|low","number":"high|medium|low","insert":"high|medium|low","parallel":"high|medium|low"},"conditionRecommendation":"Needs review","conditionNotes":"","title":"","description":"","compsQuery":"","confidence":"high","uncertainties":[]},"checklistResearch":{"status":"not_checked","verifiedSet":"","verifiedCardName":"","candidateMatches":[],"sources":[],"odds":{"status":"not_applicable","value":"","configuration":"","sourceUrl":""},"notes":["Checklist research is intentionally deferred until requested."]},"researchTier":"basic","researchReason":"Insert card; verify market"}]}
Use empty strings for unknown text fields. Card and group confidence must be high, medium, or low. Every input photo index must appear exactly once. Do not return markdown or extra commentary.`
    const content = [{ type: "input_text", text: prompt }];
    photos.forEach((image_url, index) => {
      content.push({ type: "input_text", text: "PHOTO " + (index + 1) });
      content.push({ type: "input_image", image_url, detail: "low" });
    });
    let response;
    let result;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        response = await fetch("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({ model: "gpt-6-luna", reasoning: { effort: "low" }, input: [{ role: "user", content }], text: { format: { type: "json_object" } }, max_output_tokens: 5000 }),
          signal: AbortSignal.timeout(12 * 60 * 1000)
        });
      } catch (error) {
        const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
        if (!timedOut && attempt < 3) {
          await new Promise(resolve => setTimeout(resolve, attempt * 2000));
          continue;
        }
        console.error("OpenAI bulk request transport failure", error?.name || "Error", timedOut ? "timeout" : "network");
        return json(502, { ok: false, error: timedOut
          ? "Card identification timed out while the AI was processing this photo group. Your photos are still selected; try identifying a smaller batch."
          : "Could not connect to the AI card-identification service. Your photos are still selected; try again shortly.",
          diagnostic: { stage: "connection", type: error?.name || "network_error" } });
      }
      const responseText = await response.text();
      try { result = JSON.parse(responseText); } catch {
        if (response.status >= 500 && attempt < 3) {
          await new Promise(resolve => setTimeout(resolve, attempt * 2000));
          continue;
        }
        console.error("OpenAI bulk response was not JSON", response.status, responseText.slice(0, 300));
        return json(502, { ok: false, error: "The AI service returned an unreadable response (HTTP " + response.status + "). Your photos are still selected; try again shortly.",
          diagnostic: { stage: "response", httpStatus: response.status, type: "invalid_json" } });
      }
      if (response.ok) break;
      const retryable = response.status === 429 || response.status >= 500;
      if (retryable && attempt < 3) {
        console.error("OpenAI bulk temporary failure, retrying", response.status, attempt);
        await new Promise(resolve => setTimeout(resolve, attempt * 2000));
        continue;
      }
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
    const blankCard = note => ({ cardName: "", player: "", manufacturer: "", year: "", set: "", number: "", team: "", parallel: "", rookie: "", serialNumber: "", conditionRecommendation: "Needs review", conditionNotes: "", title: "", description: "", compsQuery: "", confidence: "low", uncertainties: [note] });
    const blankResearch = () => ({ status: "not_checked", verifiedSet: "", verifiedCardName: "", candidateMatches: [], sources: [], odds: { status: "unavailable", value: "", configuration: "", sourceUrl: "" }, notes: ["Checklist lookup was not returned."] });
    const seen = new Set();
    const groups = [];
    for (const group of processed.groups) {
      if (!group || typeof group !== "object") continue;
      const rawPhotos = Array.isArray(group.photos) ? group.photos : (group.photos ? [group.photos] : []);
      const assigned = [];
      for (const rawPhoto of rawPhotos) {
        const photo = typeof rawPhoto === "number" || typeof rawPhoto === "string" ? { index: Number(rawPhoto), role: "detail" } : rawPhoto;
        const index = Number(photo?.index);
        if (!Number.isInteger(index) || index < 1 || index > photos.length || seen.has(index)) continue;
        seen.add(index);
        assigned.push({ index, role: ["front", "back", "detail"].includes(photo.role) ? photo.role : "detail" });
      }
      if (!assigned.length) continue;
      if (!group.card || typeof group.card !== "object" || Array.isArray(group.card)) {
        group.card = blankCard("This card came back incomplete. Please check the photos.");
        group.confidence = "low";
      }
      if (!["high", "medium", "low"].includes(group.confidence)) group.confidence = "low";
      if (!["high", "medium", "low"].includes(group.card.confidence)) group.card.confidence = "low";
      if (!["skip", "basic", "detailed", "review"].includes(group.researchTier)) group.researchTier = "review";
      if (!Array.isArray(group.card.uncertainties)) group.card.uncertainties = [];
      if (!group.checklistResearch || typeof group.checklistResearch !== "object") group.checklistResearch = blankResearch();
      if (!["matched", "multiple_candidates", "not_found", "not_checked"].includes(group.checklistResearch.status)) group.checklistResearch.status = "not_checked";
      if (!Array.isArray(group.checklistResearch.candidateMatches)) group.checklistResearch.candidateMatches = [];
      if (!Array.isArray(group.checklistResearch.sources)) group.checklistResearch.sources = [];
      if (!Array.isArray(group.checklistResearch.notes)) group.checklistResearch.notes = [];
      group.photos = assigned;
      groups.push(group);
    }
    for (let index = 1; index <= photos.length; index++) {
      if (seen.has(index)) continue;
      groups.push({ photos: [{ index, role: "detail" }], confidence: "low", reason: "This photo was not grouped.", card: blankCard("This photo was not grouped. Please check it before saving."), researchTier: "review", checklistResearch: blankResearch() });
    }
    processed.groups = groups;

    // Add real external checklist evidence after image identification. This is
    // enrichment only: lookup failures never block card results or listing saves.
    // Limit per request to protect latency and the source's rate limits.
    let checklistLookups = 0;
    for (const group of processed.groups) {
      if (checklistLookups >= 8) break;
      const card = group.card || {};
      const facts = {
        year: card.year,
        manufacturer: card.manufacturer || "",
        sport: "Baseball",
        player: card.player,
        cardNumber: card.number,
        set: card.set,
        insert: card.cardName,
        parallel: card.parallel,
      };
      if (!String(facts.year || "").match(/\d{4}/) || !facts.manufacturer || (!facts.player && !facts.cardNumber)) continue;
      checklistLookups++;
      try {
        const external = await searchExternalChecklist(facts);
        group.checklistResearch = {
          ...(group.checklistResearch || blankResearch()),
          status: external.status || "not_checked",
          verifiedSet: external.verifiedSet || "",
          verifiedCardName: external.verifiedCardName || "",
          candidateMatches: external.candidates || [],
          sources: external.sourceUrl ? [{ name: external.source, url: external.sourceUrl }] : [],
          notes: [external.note || "External checklist research returned no note."],
        };
        // Only overwrite set/card-name when the external catalog returns a
        // high-confidence exact match; candidate-only results remain suggestions.
        if (external.status === "matched" && external.verifiedSet) {
          card.set = external.verifiedSet;
          if (external.verifiedCardName) card.cardName = external.verifiedCardName;
          card.fieldConfidence = { ...(card.fieldConfidence || {}), set: "high" };
        }
      } catch (lookupError) {
        group.checklistResearch = {
          ...(group.checklistResearch || blankResearch()),
          status: "not_checked",
          notes: ["External checklist lookup failed; image identification and listing flow are unchanged."],
        };
      }
    }
    if (!processed.groups.length) return json(502, { ok: false, error: "The AI did not return any usable card groups." });
    const inputTokens = Number(result.usage?.input_tokens || 0);
    const outputTokens = Number(result.usage?.output_tokens || 0);
    const estimatedCostUsd = inputTokens * 0.10 / 1000000 + outputTokens * 0.50 / 1000000;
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
