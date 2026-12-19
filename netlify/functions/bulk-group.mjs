import { getStore } from "@netlify/blobs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
function json(status, body) { return new Response(JSON.stringify(body), { status, headers }); }

export default async (request) => {
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  try {
    if (!process.env.OPENAI_API_KEY || !process.env.DD_APP_ACCESS_CODE) {
      return json(503, { ok: false, error: "AI grouping is not configured. Check the secure Netlify environment variables." });
    }
    const body = await request.json();
    if (body.accessCode !== process.env.DD_APP_ACCESS_CODE) return json(401, { ok: false, error: "Workspace access code is incorrect." });
    const photos = body.photos;
    if (!Array.isArray(photos) || photos.length < 2 || photos.length > 20) {
      return json(400, { ok: false, error: "Select between 2 and 20 photos for one AI grouping pass." });
    }
    if (photos.some(photo => typeof photo !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(photo) || photo.length > 2 * 1024 * 1024)) {
      return json(400, { ok: false, error: "One or more photos could not be prepared. Use JPG, PNG, or WEBP photos under 1.5 MB each after compression." });
    }

    const store = getStore("doerfdugout-usage");
    const monthKey = "bulk-group-" + new Date().toISOString().slice(0, 7);
    const limit = Math.max(1, Number(process.env.DD_MONTHLY_BULK_GROUP_LIMIT || 20));
    const before = await store.get(monthKey, { type: "json" }) || { calls: 0, inputTokens: 0, outputTokens: 0 };
    if (before.calls >= limit) return json(429, { ok: false, error: "The monthly AI photo-grouping limit of " + limit + " runs has been reached. This separate limit protects your API budget and resets next month." });
    await store.setJSON(monthKey, { ...before, calls: before.calls + 1, updatedAt: new Date().toISOString() });

    const prompt = `You are organizing a baseball-card seller's photo batch. Each attached image is one photo, and its immediately preceding text labels its 1-based photo number. The photos were taken in capture order, but there may be several photos of one physical card before the next card begins.

Group photos that clearly show the SAME physical baseball card. A front and back of the same card belong together even though they look different. Close-up serial-number, corner, surface, autograph, or other detail photos belong with the card they depict. Do not group different cards merely because they show the same player, team, set, or design. Do not assume every card has exactly two photos. Use the visual identity of the card, player, printed card number, image/design, and sequence context. If uncertain whether a photo belongs to a card, put it in its own uncertain group rather than confidently mixing cards. For each group, list the original photo numbers in their original order. Assign each photo a role: "front", "back", or "detail". A group should have at most one front and one back; any extra views are details. Identify the likely front/back from card layout, not from image order alone. Include confidence "high", "medium", or "low" and a short reason. Return ONLY valid JSON: {"groups":[{"photos":[{"index":1,"role":"front"},{"index":2,"role":"back"}],"confidence":"high","reason":"Same card design and player"}],"uncertain":[3]}. Every input photo index must appear exactly once across groups or uncertain. Never omit a photo and never invent an index.`;
    const content = [{ type: "input_text", text: prompt }];
    photos.forEach((image_url, index) => {
      content.push({ type: "input_text", text: "PHOTO " + (index + 1) });
      content.push({ type: "input_image", image_url, detail: "low" });
    });
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gpt-6-luna", reasoning: { effort: "low" }, input: [{ role: "user", content }], text: { format: { type: "json_object" } }, max_output_tokens: 1200 })
    });
    const result = await response.json();
    if (!response.ok) {
      console.error("OpenAI bulk grouping failed", response.status, result?.error?.type || "api_error");
      return json(502, { ok: false, error: response.status === 429 ? "OpenAI rate limit or account quota reached. Check API billing and try again later." : "AI photo grouping could not be completed." });
    }
    const outputText = (result.output || []).flatMap(item => item.content || []).filter(item => item.type === "output_text").map(item => item.text).join("\n");
    let grouping;
    try { grouping = JSON.parse(outputText); } catch { return json(502, { ok: false, error: "The AI returned an unreadable grouping. Please retry." }); }
    if (!Array.isArray(grouping.groups) || !Array.isArray(grouping.uncertain)) return json(502, { ok: false, error: "The AI response did not contain valid photo groups." });
    const seen = [];
    for (const group of grouping.groups) {
      if (!Array.isArray(group.photos)) return json(502, { ok: false, error: "The AI returned an invalid photo group." });
      for (const photo of group.photos) {
        if (!Number.isInteger(photo.index) || photo.index < 1 || photo.index > photos.length || !["front", "back", "detail"].includes(photo.role)) return json(502, { ok: false, error: "The AI returned an invalid photo assignment." });
        seen.push(photo.index);
      }
    }
    if (grouping.uncertain.some(index => !Number.isInteger(index) || index < 1 || index > photos.length)) return json(502, { ok: false, error: "The AI returned an invalid uncertain photo index." });
    seen.push(...grouping.uncertain);
    if (seen.length !== photos.length || new Set(seen).size !== photos.length) return json(502, { ok: false, error: "The AI could not account for every photo exactly once. Your current groups were not changed." });
    const inputTokens = Number(result.usage?.input_tokens || 0);
    const outputTokens = Number(result.usage?.output_tokens || 0);
    await store.setJSON(monthKey, { calls: before.calls + 1, inputTokens: before.inputTokens + inputTokens, outputTokens: before.outputTokens + outputTokens, updatedAt: new Date().toISOString() });
    return json(200, { ok: true, grouping, monthlyRuns: before.calls + 1, monthlyLimit: limit, usage: result.usage || null });
  } catch (error) {
    console.error("DoerfDugout bulk grouping failed", String(error?.name || "Error"));
    return json(500, { ok: false, error: "Unexpected AI photo-grouping error." });
  }
};
