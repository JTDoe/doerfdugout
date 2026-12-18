import { getStore } from "@netlify/blobs";
import processBulk from "./bulk-process.mjs";

const store = getStore("doerfdugout-usage");

async function readPhotos(jobId, job) {
  if (Array.isArray(job?.photos)) return job.photos;
  const photoRecord = await store.get("bulk-job-photos-" + jobId, { type: "json" });
  return Array.isArray(photoRecord?.photos) ? photoRecord.photos : null;
}

async function clearPhotos(jobId) {
  try { await store.delete("bulk-job-photos-" + jobId); } catch {}
}

export default async (request) => {
  let jobId = "";
  try {
    const body = await request.json();
    jobId = String(body.jobId || "");
    if (!jobId || !/^[0-9a-f-]{36}$/i.test(jobId)) return;
    const jobKey = "bulk-job-" + jobId;
    const job = await store.get(jobKey, { type: "json" });
    const photos = await readPhotos(jobId, job);
    if (!job || job.accessCode !== body.accessCode || !Array.isArray(photos)) {
      await store.setJSON(jobKey, { status: "failed", error: "The queued card-identification job could not be found. Please try again." });
      await clearPhotos(jobId);
      return;
    }
    await store.setJSON(jobKey, { status: "processing", accessCode: job.accessCode, createdAt: job.createdAt, updatedAt: new Date().toISOString() });
    const internalRequest = new Request("https://doerfdugout.internal/.netlify/functions/bulk-process", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ __runJob: true, accessCode: job.accessCode, photos })
    });
    const response = await processBulk(internalRequest);
    const responseText = await response.text();
    let result;
    try { result = JSON.parse(responseText); }
    catch { result = { ok: false, error: "The AI returned an unreadable identification result." }; }
    await store.setJSON(jobKey, {
      status: response.ok && result.ok ? "complete" : "failed",
      accessCode: job.accessCode,
      result: response.ok && result.ok ? result : undefined,
      error: response.ok && result.ok ? undefined : (result.error || "Card identification failed. Please try again."),
      diagnostic: result.diagnostic || undefined,
      updatedAt: new Date().toISOString()
    });
    await clearPhotos(jobId);
  } catch (error) {
    console.error("DoerfDugout background card processing failed", error?.name || "Error");
    if (jobId) {
      try { await store.setJSON("bulk-job-" + jobId, { status: "failed", error: "Background card identification stopped unexpectedly. Your selected photos are still available; please try again." }); } catch {}
      await clearPhotos(jobId);
    }
  }
};

export const config = { background: true };
