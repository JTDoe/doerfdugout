import { searchExternalChecklist } from "./lib/external-checklist-search.mjs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
function json(status, body) { return new Response(JSON.stringify(body), { status, headers }); }

export default async request => {
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  try {
    const body = await request.json();
    if (!process.env.DD_APP_ACCESS_CODE || body.accessCode !== process.env.DD_APP_ACCESS_CODE) {
      return json(401, { ok: false, error: "Workspace access code is incorrect." });
    }
    const card = body.card;
    if (!card || typeof card !== "object" || Array.isArray(card)) {
      return json(400, { ok: false, error: "Provide extracted card facts to search." });
    }
    const result = await searchExternalChecklist(card);
    return json(200, { ok: true, checklistResearch: result });
  } catch (error) {
    console.error("DoerfDugout external checklist lookup failed", error?.name || "Error");
    return json(502, { ok: false, error: "External checklist lookup could not complete. The card remains unconfirmed." });
  }
};
