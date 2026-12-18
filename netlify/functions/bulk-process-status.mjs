import { getStore } from "@netlify/blobs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
function json(status, body) { return new Response(JSON.stringify(body), { status, headers }); }

export default async (request) => {
  if (request.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  try {
    const body = await request.json();
    if (body.accessCode !== process.env.DD_APP_ACCESS_CODE) return json(401, { ok: false, error: "Workspace access code is incorrect." });
    const jobId = String(body.jobId || "");
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) return json(400, { ok: false, error: "Invalid identification job." });
    const store = getStore("doerfdugout-usage");
    const job = await store.get("bulk-job-" + jobId, { type: "json" });
    if (!job) return json(404, { ok: false, error: "Identification job expired or could not be found. Please try again." });
    if (job.accessCode && job.accessCode !== body.accessCode) return json(401, { ok: false, error: "Workspace access code is incorrect." });
    if (job.status === "complete") return json(200, { ok: true, status: "complete", ...job.result });
    if (job.status === "failed") return json(200, { ok: true, status: "failed", error: job.error || "Card identification failed.", diagnostic: job.diagnostic });
    return json(200, { ok: true, status: job.status || "queued" });
  } catch (error) {
    console.error("DoerfDugout job status lookup failed", error?.name || "Error");
    return json(500, { ok: false, error: "Could not check card-identification progress. Please try again." });
  }
};
