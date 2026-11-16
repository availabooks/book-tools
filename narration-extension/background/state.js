// Persisted job state — chrome.storage.local so it survives MV3 service
// worker restarts. One job = one chapter's worth of paragraphs.
//
// Job shape:
// {
//   slug: string, chapterTitle: string, url: string,
//   chapterTabId: number | null,   // tab extracted from; uploads go through it (appFetch.js)
//   revoicerTabId: number | null,
//   running: boolean,
//   error: string | null,          // set when the whole job can't proceed
//   items: [{ id, text, isCallout, status, error, audioVersion }],
//   // audioVersion: Date.now() of this session's last successful upload for
//   // this item, if any — a cache-buster for the side panel's play link
//   // (server's GET /audio is Cache-Control: immutable, so a re-uploaded
//   // clip under the same id needs a new URL to not serve stale from cache).
// }
// item.status: "pending" | "generating" | "uploading" | "done" | "failed"

const JOB_KEY = "narrationJob";

export async function getJob() {
  const { [JOB_KEY]: job } = await chrome.storage.local.get(JOB_KEY);
  return job || null;
}

export async function setJob(job) {
  await chrome.storage.local.set({ [JOB_KEY]: job });
}
