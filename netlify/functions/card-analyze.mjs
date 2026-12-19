import { getStore } from "@netlify/blobs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers });
}

export default async (request) => {
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  try {
    if (!process.env.OPENAI_API_KEY || !process.env.DD_APP_ACCESS_CODE) {
      return json(503, { ok: false, error: "AI service is not configured yet. Add the required secure Netlify environment variables first." });
    }
    const body = await request.json();
    if (body.accessCode !== process.env.DD_APP_ACCESS_CODE) return json(401, { ok: false, error: "Workspace access code is incorrect." });
    const images = [body.frontImage, body.backImage].filter(Boolean);
    if (!images.length || images.some(x => typeof x !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(x))) {
      return json(400, { ok: false, error: "Upload a JPG, PNG, or WEBP front and/or back photo first." });
    }
    if (images.some(x => x.length > 8 * 1024 * 1024)) return json(413, { ok: false, error: "Each photo must be smaller than 6 MB. Resize it and try again." });

    const usageStore = getStore("doerfdugout-usage");
    const monthKey = "ai-" + new Date().toISOString().slice(0, 7);
    const callLimit = Math.max(1, Number(process.env.DD_MONTHLY_AI_CALL_LIMIT || 120));
    const usageBefore = await usageStore.get(monthKey, { type: "json" }) || { calls: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
    if (usageBefore.calls >= callLimit) return json(429, { ok: false, error: "DoerfDugout reached its monthly AI safety limit of " + callLimit + " card analyses. This protects your API budget. The limit resets next month." });
    // Reserve one call before contacting the paid API to discourage accidental repeat clicks.
    await usageStore.setJSON(monthKey, { ...usageBefore, calls: usageBefore.calls + 1, updatedAt: new Date().toISOString() });

    const prompt = `You are the card-identification assistant for DoerfDugout, a baseball-card seller. Identify the exact card from the attached front/back photos. Accuracy is more important than filling every field. Name a well-known parallel when its look is clearly recognizable, even if the name is not printed. Use "Refractor" for an ordinary prism, "X-Fractor" for a repeating X or crosshatch, "RayWave" for a wavy ray or ripple, "Prism", "Atomic", "Sepia", "Negative", or "Superfractor" when that finish is clear, and a color name such as Gold, Orange, Red, Blue, Green, Pink, Purple, or Black when that color is an obvious border or refractor color. A printed parallel name still wins. Do not invent a parallel from generic shine, speckles, glare, or a pattern you cannot name confidently. If two versions are plausible, leave parallel empty. A base insert is still a base insert: put the insert name in set and do not treat the insert name as the parallel. Do not confuse the insert name with a parallel name. Only enter serialNumber when a stamped/printed fraction such as 12/99 is clearly legible in the photos; otherwise return an empty string. Only enter card number when printed and legible. Never infer numbering from a checklist, listing, or assumed set pattern. If the card is an insert and no parallel evidence is visible, explicitly state in uncertainties that it appears to be a base insert with no confirmed parallel or serial numbering. Read player, team, year, manufacturer, set/insert, card number, rookie status and visible serial numbering only when supported by the images. If front/back disagree or text is obscured, explain that. Do not grade the card or claim a numeric grade. For condition, only report visible observations (corners, edges, surface, centering, print lines, glare/obstructions); set conditionRecommendation to "Needs review" and make clear that photos cannot establish a professional grade. Draft an eBay title under 80 characters using only verified facts; never include a parallel or serial number unless verified. Write a useful buyer-facing description, not a restatement of the identification sentence. Use a short, readable 2-4 sentence format: identify the card using only verified facts; mention that the exact card pictured is the one the buyer will receive; invite buyers to inspect the front and back photos for corners, edges, surface and centering; and state that the card is sold as pictured. Do not claim a grade, condition, authenticity, rarity, parallel, serial number, or included protection/shipping materials unless directly verified. Avoid filler such as "please review photos for condition and details" as the entire description. Provide a sold-comps search query using the most identifying reliable words (player, year, set, card number; include parallel only if explicit evidence supports it). Return ONLY valid JSON with keys: cardName, year, set, number, team, parallel, rookie, serialNumber, conditionRecommendation, conditionNotes, title, description, compsQuery, confidence ("high"|"medium"|"low"), uncertainties (array of strings). Use empty strings when unknown. No price recommendation at this stage.`;

    const content = [{ type: "input_text", text: prompt }];
    images.forEach(image_url => content.push({ type: "input_image", image_url, detail: "low" }));
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gpt-6-luna", reasoning: { effort: "low" }, input: [{ role: "user", content }], text: { format: { type: "json_object" } }, max_output_tokens: 1100 })
    });
    const result = await response.json();
    if (!response.ok) {
      console.error("OpenAI card analysis failed", response.status, result?.error?.type || "api_error");
      return json(502, { ok: false, error: response.status === 429 ? "OpenAI rate limit or account quota reached. Check API billing and try later." : "Card analysis could not be completed. Check the API account and try again." });
    }
    const outputText = (result.output || []).flatMap(item => item.content || []).filter(item => item.type === "output_text").map(item => item.text).join("\n");
    let card;
    try { card = JSON.parse(outputText); } catch { return json(502, { ok: false, error: "The AI returned an unreadable result. Please retry with clearer photos." }); }
    const inputTokens = Number(result.usage?.input_tokens || 0);
    const outputTokens = Number(result.usage?.output_tokens || 0);
    const estimatedCostUsd = inputTokens * 0.10 / 1000000 + outputTokens * 0.50 / 1000000;
    const usageAfter = {
      calls: usageBefore.calls + 1,
      inputTokens: usageBefore.inputTokens + inputTokens,
      outputTokens: usageBefore.outputTokens + outputTokens,
      estimatedCostUsd: Number((usageBefore.estimatedCostUsd + estimatedCostUsd).toFixed(6)),
      updatedAt: new Date().toISOString()
    };
    await usageStore.setJSON(monthKey, usageAfter);
    return json(200, { ok: true, model: "gpt-6-luna", usage: result.usage || null, estimatedCostUsd, monthlyUsage: usageAfter, monthlyCallLimit: callLimit, card });
  } catch (error) {
    console.error("DoerfDugout analysis failed", String(error?.name || "Error"));
    return json(500, { ok: false, error: "Unexpected card-analysis error." });
  }
};
