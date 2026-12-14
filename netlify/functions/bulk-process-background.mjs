import { getStore } from "@netlify/blobs";
import processBulk from "./bulk-process.mjs";

const store = getStore("doerfdugout-usage");

export default async (request) => {
  let jobId = "";
  try {
    const body = await request.json();
    jobId = String(body.jobId || "");
    if (!jobId || !/^[0-9a-f-]{36}$/i.test(jobId)) return;
    const jobKey = "bulk-job-" + jobId;
    const job = await store.get(jobKey, { type: "json" });
    if (!job || job.accessCode !== body.accessCode || !Array.isArray(job.photos)) {
      await store.setJSON(jobKey, { status: "failed", error: "The queued card-identification job could not be found. Please try again." });
      return;
    }
    await store.setJSON(jobKey, { status: "processing", createdAt: job.createdAt, updatedAt: new Date().toISOString() });
    const internalRequest = new Request("https://doerfdugout.internal/.netlify/functions/bulk-process", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ __runJob: true, accessCode: job.accessCode, photos: job.photos })
    });
    const response = await processBulk(internalRequest);
    const responseText = await response.text();
    let result;
    try { result = JSON.parse(responseText); }
    catch { result = { ok: false, error: "The AI returned an unreadable identification result." }; }
    await store.setJSON(jobKey, {
      status: response.ok && result.ok ? "complete" : "failed",
      result: response.ok && result.ok ? result : undefined,
      error: response.ok && result.ok ? undefined : (result.error || "Card identification failed. Please try again."),
      diagnostic: result.diagnostic || undefined,
      updatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error("DoerfDugout background card processing failed", error?.name || "Error");
    if (jobId) {
      try { await store.setJSON("bulk-job-" + jobId, { status: "failed", error: "Background card identification stopped unexpectedly. Your selected photos are still available; please try again." }); } catch {}
    }
  }
};

export const config = { background: true };
