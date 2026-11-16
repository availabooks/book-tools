// Persisted job state: chrome.storage.local, so it survives MV3 service
// worker restarts. One job = one whole book.
//
// Job shape:
// {
//   slug: string,            // URL slug, e.g. "interpretation"
//   audioSlug: string,       // clip namespace: /audio/<audioSlug>/<id>.mp3
//   bookTitle: string, url: string,
//   siteTabId: number | null,       // availabooks.com tab; uploads go through it (appFetch.js)
//   voicewaveTabId: number | null,  // last VoiceWave tab used
//   running: boolean,
//   error: string | null,           // set when the whole run had to stop
//   runStartedAt: number,    // Date.now() at the last Start; clips made since can be reused for repeated text
//   stats: { clips: number, ms: number },  // this run's finished clips and time, for the estimate
//   chapters: [{
//     href, label, title,
//     items: [{ id, text, role: "heading" | "body", hasExistingAudio, selected,
//               status, error, audioVersion }],
//   }],
// }
// item.status: "pending" | "generating" | "uploading" | "done" | "failed"

export const JOB_KEY = "voicewaveJob";
export const LOAD_PROGRESS_KEY = "voicewaveLoadProgress";

export async function getJob() {
  const { [JOB_KEY]: job } = await chrome.storage.local.get(JOB_KEY);
  return job || null;
}

export async function setJob(job) {
  await chrome.storage.local.set({ [JOB_KEY]: job });
}

/** Shown in the side panel while a book is loading; null when done. */
export async function setLoadProgress(text) {
  await chrome.storage.local.set({ [LOAD_PROGRESS_KEY]: text });
}
