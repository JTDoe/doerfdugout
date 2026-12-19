import { getStore } from "@netlify/blobs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
function json(status, body) { return new Response(JSON.stringify(body), { status, headers }); }

export default async (request) => {
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  if (!process.env.OPENAI_API_KEY || !process.env.DD_APP_ACCESS_CODE) return json(503, { ok: false, error: "AI listing assistant is not configured." });
  try {
    const body = await request.json();
    if (body.accessCode !== process.env.DD_APP_ACCESS_CODE) return json(401, { ok: false, error: "Workspace access code is incorrect." });
    const message = typeof body.message === "string" ? body.message.trim().slice(0, 1200) : "";
    if (!message) return json(400, { ok: false, error: "Enter a message about this listing." });
    const card = body.card && typeof body.card === "object" ? body.card : {};
    const history = Array.isArray(body.history) ? body.history.slice(-4).map(x => ({
      role: x.role === "assistant" ? "assistant" : "user",
      content: String(x.content || "").slice(0, 500)
    })) : [];
    const frontImage = body.frontImage || null;
    const backImage = body.backImage || null;
    const images = [frontImage, backImage].filter(Boolean);
    const imagePrefixes = ["data:image/jpeg;base64,", "data:image/png;base64,", "data:image/webp;base64,"];
    if (images.some(value => typeof value !== "string" || !imagePrefixes.some(prefix => value.startsWith(prefix)) || value.length > 8 * 1024 * 1024)) {
      return json(400, { ok: false, error: "Card photos for visual review must be valid JPG, PNG, or WEBP images smaller than 6 MB." });
    }
    const usageStore = getStore("doerfdugout-usage");
    const monthKey = "ai-" + new Date().toISOString().slice(0, 7);
    const limit = Math.max(1, Number(process.env.DD_MONTHLY_AI_CALL_LIMIT || 120));
    const before = await usageStore.get(monthKey, { type: "json" }) || { calls: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
    if (before.calls >= limit) return json(429, { ok: false, error: "Monthly AI safety limit reached. This protects your DoerfDugout API budget." });

    const system = `You are DoerfDugout's private baseball-card listing assistant. Help the seller correct and review one eBay listing at a time. Be concise, practical, and friendly. The seller may tell you the exact insert or parallel; treat explicit seller corrections as verified facts and update the relevant fields. When the seller corrects an identification detail, automatically update that field and regenerate the title and buyer-facing description using only verified card facts, unless the seller says not to. Never invent card identity, year, set, card number, parallel, serial number, condition, or sales facts. When card photos are attached, inspect only visible evidence and clearly distinguish what is visible from what cannot be confirmed. Never claim to have inspected photos when none are attached. If the seller requests a visual re-evaluation but no photos are attached, tell them to reselect the front and/or back photo. Treat supplied uncertainties as internal notes, never as listing copy. If asked to re-evaluate, assess the supplied identification and available sold-comp summary, explain what is supported and what remains uncertain, and do not invent comps or a market value. For identity, title, and description fields, make updates when the seller supplies an explicit correction or asks you to fix/rewrite the field. For other fields, update only when the seller clearly requests the change. Return JSON with exactly three keys: reply (string), updates (object), resolvedUncertainties (array of strings). Allowed update keys: title, description, name, year, set, number, team, parallel, price. Include only fields the seller clearly asked to change; price must be a numeric string and only change it when explicitly requested. Do not include condition, shipping, or invented details in updates. Mark an uncertainty resolved only when the seller explicitly supplies the missing fact or confirms it; return the exact original uncertainty string. If the seller asks a question, answer in reply and return an empty updates object. Keep eBay title under 80 characters and never put AI notes or uncertainty language in title or description. For buyer-facing descriptions, write only the card-specific opening section; the app appends a fixed DoerfDugout standard footer, so do not create or rewrite any footer text.`;
    const input = [
      { role: "system", content: system },
      { role: "user", content: "Current card draft: " + JSON.stringify({
        name: card.name || "", year: card.year || "", set: card.set || "", number: card.number || "",
        team: card.team || "", parallel: card.parallel || "", condition: card.condition || "",
        title: card.title || "", description: card.description || "",
        confidence: card.confidence || "", conditionNotes: card.conditionNotes || "",
        uncertainties: Array.isArray(card.uncertainties) ? card.uncertainties.slice(0, 12) : [],
        marketSummary: card.marketSummary || null, askingPrice: card.askingPrice || "", format: card.format || ""
      }) }
    ];
    history.forEach(item => input.push(item));
    if (images.length) {
      const photoContent = [{ type: "input_text", text: "The seller explicitly requested a visual re-evaluation. Inspect these current card photos for visible card identity, insert, parallel, card number, serial numbering, and visible print/foil evidence. Do not infer a parallel from generic shine alone. You may name a well-known parallel when its pattern or color is clearly visible, including Refractor, X-Fractor, RayWave, Prism, Atomic, Sepia, Negative, Superfractor, and an obvious color such as Gold, Orange, Red, Blue, Green, Pink, Purple, or Black." }];
      images.forEach(image_url => photoContent.push({ type: "input_image", image_url, detail: "low" }));
      input.push({ role: "user", content: photoContent });
    }
    input.push({ role: "user", content: message });
    let response;
    try {
      response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-6-luna", reasoning: { effort: "low" }, input, text: { format: { type: "json_object" } }, max_output_tokens: 700 }),
        signal: AbortSignal.timeout(90000)
      });
    } catch (error) {
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      console.error("DoerfDugout listing chat transport failure", error?.name || "Error");
      return json(502, { ok: false, error: timedOut
        ? "The listing assistant timed out while reviewing this card. Your saved card is unchanged; try again."
        : "Could not connect to the listing assistant. Your saved card is unchanged; try again shortly.",
        diagnostic: { stage: "connection", type: error?.name || "network_error" } });
    }
    const responseText = await response.text();
    let result;
    try { result = JSON.parse(responseText); } catch {
      console.error("DoerfDugout listing chat returned invalid JSON", response.status);
      return json(502, { ok: false, error: "The listing assistant returned an unreadable response (HTTP " + response.status + "). Your card is unchanged; try again.",
        diagnostic: { stage: "response", httpStatus: response.status, type: "invalid_json" } });
    }
    if (!response.ok) {
      const apiError = result?.error || {};
      const errorType = String(apiError.type || apiError.code || "api_error").slice(0, 80);
      const errorMessage = String(apiError.message || "No additional details were provided by the AI service.").replace(/[\\r\\n]+/g, " ").slice(0, 300);
      const parameter = String(apiError.param || "").slice(0, 80);
      const requestId = String(response.headers.get("x-request-id") || "").slice(0, 100);
      console.error("DoerfDugout listing chat failed", response.status, errorType, errorMessage, parameter, requestId);
      let message = "The listing assistant failed (HTTP " + response.status + ", " + errorType + "): " + errorMessage + (parameter ? " [parameter: " + parameter + "]" : "");
      if (response.status === 401) message = "The AI service rejected its API credentials (HTTP 401). The site administrator needs to check the OpenAI API key.";
      else if (response.status === 429) message = "The AI service rate limit or API spending quota was reached (HTTP 429). Check OpenAI API billing/limits before trying again.";
      else if (response.status >= 500) message = "The AI service had a temporary server error (HTTP " + response.status + "). Your card is unchanged; try again shortly.";
      return json(502, { ok: false, error: message, diagnostic: { stage: "openai_api", httpStatus: response.status, type: errorType, parameter, requestId } });
    }
    const output = (result.output || []).flatMap(x => x.content || []).filter(x => x.type === "output_text").map(x => x.text).join("\n");
    let parsed;
    try { parsed = JSON.parse(output); } catch {
      console.error("DoerfDugout listing chat output was not valid JSON", result.status || "unknown", result.usage?.output_tokens || 0);
      return json(502, { ok: false, error: "The listing assistant returned an incomplete response. Your card is unchanged; try again." });
    }
    const allowed = new Set(["title","description","name","year","set","number","team","parallel","price"]);
    const updates = Object.fromEntries(Object.entries(parsed.updates || {}).filter(([key,value]) => allowed.has(key) && typeof value === "string").map(([key,value]) => [key,value.slice(0,key==="description"?4000:120)]));
    const resolvedUncertainties = Array.isArray(parsed.resolvedUncertainties)
      ? parsed.resolvedUncertainties.filter(note => typeof note === "string" && Array.isArray(card.uncertainties) && card.uncertainties.includes(note)).slice(0, 12)
      : [];
    const usage = result.usage || {};
    const inputTokens = Number(usage.input_tokens || 0);
    const outputTokens = Number(usage.output_tokens || 0);
    const cost = inputTokens * 0.10 / 1000000 + outputTokens * 0.50 / 1000000;
    const after = {
      calls: before.calls + 1, inputTokens: before.inputTokens + inputTokens,
      outputTokens: before.outputTokens + outputTokens,
      estimatedCostUsd: Number((before.estimatedCostUsd + cost).toFixed(6)),
      updatedAt: new Date().toISOString()
    };
    await usageStore.setJSON(monthKey, after);
    return json(200, { ok: true, reply: String(parsed.reply || "I can help refine this listing.").slice(0,1500), updates, resolvedUncertainties, usage: after, monthlyCallLimit: limit });
  } catch (error) {
    console.error("DoerfDugout listing chat error", String(error?.name || "Error"));
    return json(500, { ok: false, error: "Unexpected listing assistant error." });
  }
};
