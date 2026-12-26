import { getStore } from "@netlify/blobs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const MAX_PER_SLOT = 10;
const SLOTS_PER_LETTER = 31;
const LETTERS = ["A", "B"]; // 1A-31A then 1B-31B

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers });
}

function slotLabel(index) {
  // index 0 = 1A, 1 = 2A, ..., 30 = 31A, 31 = 1B, etc.
  const letterIdx = Math.floor(index / SLOTS_PER_LETTER);
  const num = (index % SLOTS_PER_LETTER) + 1;
  return `${num}${LETTERS[letterIdx] || "Z"}`;
}

function allSlotLabels() {
  const labels = [];
  for (let i = 0; i < LETTERS.length * SLOTS_PER_LETTER; i++) {
    labels.push(slotLabel(i));
  }
  return labels;
}

async function loadOccupancy(store) {
  const raw = await store.get("occupancy", { type: "json" });
  return raw && typeof raw === "object" ? raw : {};
}

export default async (request) => {
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });

  try {
    const body = await request.json();
    const action = body.action || "reserve";
    const accessCode = body.accessCode || "";

    if (!process.env.DD_APP_ACCESS_CODE || accessCode !== process.env.DD_APP_ACCESS_CODE) {
      return json(401, { ok: false, error: "Workspace access code is incorrect." });
    }

    const store = getStore("doerfdugout-dividers");
    const occupancy = await loadOccupancy(store);

    if (action === "status") {
      const summary = allSlotLabels().map(label => ({
        label,
        count: occupancy[label] || 0,
        available: MAX_PER_SLOT - (occupancy[label] || 0)
      }));
      return json(200, { ok: true, slots: summary, maxPerSlot: MAX_PER_SLOT });
    }

    if (action === "reserve") {
      const labels = allSlotLabels();
      let assigned = null;
      for (const label of labels) {
        const current = occupancy[label] || 0;
        if (current < MAX_PER_SLOT) {
          occupancy[label] = current + 1;
          assigned = label;
          break;
        }
      }
      if (!assigned) {
        return json(409, { ok: false, error: "All divider slots are full (1A–31A and 1B–31B)." });
      }
      await store.setJSON("occupancy", occupancy);
      return json(200, { ok: true, divider: assigned, occupancy: occupancy[assigned] });
    }

    if (action === "release") {
      const divider = String(body.divider || "").trim().toUpperCase();
      if (!divider) return json(400, { ok: false, error: "divider required" });
      const current = occupancy[divider] || 0;
      if (current > 0) occupancy[divider] = current - 1;
      await store.setJSON("occupancy", occupancy);
      return json(200, { ok: true, divider, occupancy: occupancy[divider] || 0 });
    }

    if (action === "reconcile") {
      const toRelease = Array.isArray(body.dividers) ? body.dividers : [];
      let released = 0;
      for (const d of toRelease) {
        const key = String(d || "").trim().toUpperCase();
        if (key && (occupancy[key] || 0) > 0) {
          occupancy[key] -= 1;
          released++;
        }
      }
      await store.setJSON("occupancy", occupancy);
      return json(200, { ok: true, released, occupancy });
    }

    return json(400, { ok: false, error: "Unknown action" });
  } catch (error) {
    const message = String(error?.message || "Unknown error").slice(0, 200);
    return json(500, { ok: false, error: message });
  }
};
