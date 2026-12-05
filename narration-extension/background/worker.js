import { getJob, setJob } from "./state.js";
import { generateClipViaRevoicer } from "./revoicer.js";
import { uploadClip, checkAudioExists } from "./upload.js";
import { getRevoicerSettings } from "./revoicerSettings.js";
import { getAudioIds, pruneAudio } from "./prune.js";

// Open the side panel on the toolbar icon click rather than a popup — the
// panel stays open across tab switches, which matters here since a batch
// run means flipping between the availabooks.org tab and the Revoicer tab.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((err) => {
  console.error("Could not set side panel behavior:", err);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message)
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err.message }));
  return true; // keep the message channel open for the async response
});

async function handleMessage(message) {
  switch (message?.type) {
    case "EXTRACT_CURRENT_TAB":
      return extractCurrentTab();
    case "SET_REVOICER_TAB":
      return setRevoicerTab(message.tabId);
    case "START":
      return startProcessing();
    case "PAUSE":
      return pauseProcessing();
    case "RETRY_FAILED":
      return retryFailed();
    case "SET_ITEM_SELECTED":
      return setItemSelected(message.id, message.selected);
    case "SELECT_ALL":
      return setAllSelected(true);
    case "SELECT_NONE":
      return setAllSelected(false);
    case "TOGGLE_ALL_SELECTED":
      return toggleAllSelected();
    case "SELECT_CALLOUTS":
      return selectCallouts();
    case "GET_STATE":
      return { ok: true, job: await getJob() };
    case "GET_AUDIO_IDS":
      return getAudioIds(message.slug);
    case "PRUNE_AUDIO":
      return pruneAudio(message.slug, message.keepIds, message.confirm);
    default:
      return { ok: false, error: `Unknown message type: ${message?.type}` };
  }
}

async function extractCurrentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    return { ok: false, error: "No active tab." };
  }

  const response = await chrome.tabs.sendMessage(tab.id, { type: "AVAILABOOKS_EXTRACT" }).catch(() => null);
  if (!response) {
    return { ok: false, error: "Could not reach the page — open an Availabooks chapter page first." };
  }
  if (!response.ok) {
    const reason =
      response.reason === "no-slug"
        ? "This doesn't look like an Availabooks chapter page."
        : "This chapter has no narratable paragraphs (book isn't audio-enabled, or the chapter is empty).";
    return { ok: false, error: reason };
  }

  // Check which paragraphs already have a clip uploaded so the panel can
  // show that and default selection to "only what's missing" — the user
  // can still check an already-narrated paragraph to force regeneration
  // (e.g. after editing wording elsewhere changed nothing here, but the
  // existing clip just needs a re-record).
  const hasExistingAudio = await Promise.all(response.items.map((item) => checkAudioExists(response.slug, item.id)));

  const existing = await getJob();
  const job = {
    slug: response.slug,
    chapterTitle: response.chapterTitle,
    url: response.url,
    chapterTabId: tab.id,
    revoicerTabId: existing?.revoicerTabId ?? null,
    running: false,
    error: null,
    items: response.items.map((item, index) => ({
      ...item,
      hasExistingAudio: hasExistingAudio[index],
      selected: !hasExistingAudio[index],
      status: "pending",
      error: null,
    })),
  };
  await setJob(job);
  return { ok: true, job };
}

async function setRevoicerTab(tabId) {
  const job = await getJob();
  if (!job) {
    return { ok: false, error: "Extract a chapter first." };
  }
  const updated = { ...job, revoicerTabId: tabId };
  await setJob(updated);
  return { ok: true, job: updated };
}

// MV3 service workers can be suspended mid-batch (e.g. during a long
// inter-paragraph delay) — every item's status is persisted to
// chrome.storage as soon as it changes, so if that happens the job simply
// stalls with some items still "pending". Reopening the popup and clicking
// Start again resumes from the first pending item rather than restarting
// the chapter — this is the expected recovery path, not a bug workaround.
let processing = false;

async function startProcessing() {
  const job = await getJob();
  if (!job) {
    return { ok: false, error: "Extract a chapter first." };
  }
  // Re-queue every checked item, including ones already "done" or "failed"
  // from a prior run — checking a paragraph is how the user asks for it
  // (re)generated, independent of what happened to it last time.
  const items = job.items.map((item) => (item.selected ? { ...item, status: "pending", error: null } : item));
  const updated = { ...job, items, running: true, error: null };
  await setJob(updated);
  if (!processing) {
    processing = true;
    runLoop().finally(() => {
      processing = false;
    });
  }
  return { ok: true, job: updated };
}

async function pauseProcessing() {
  const job = await getJob();
  if (!job) {
    return { ok: false, error: "No job." };
  }
  const updated = { ...job, running: false };
  await setJob(updated);
  return { ok: true, job: updated };
}

async function retryFailed() {
  const job = await getJob();
  if (!job) {
    return { ok: false, error: "No job." };
  }
  const items = job.items.map((item) =>
    item.status === "failed" && item.selected ? { ...item, status: "pending", error: null } : item,
  );
  const updated = { ...job, items };
  await setJob(updated);
  return { ok: true, job: updated };
}

async function setItemSelected(id, selected) {
  const job = await getJob();
  if (!job) {
    return { ok: false, error: "No job." };
  }
  const items = job.items.map((item) => (item.id === id ? { ...item, selected: Boolean(selected) } : item));
  const updated = { ...job, items };
  await setJob(updated);
  return { ok: true, job: updated };
}

async function setAllSelected(selected) {
  const job = await getJob();
  if (!job) {
    return { ok: false, error: "No job." };
  }
  const items = job.items.map((item) => ({ ...item, selected }));
  const updated = { ...job, items };
  await setJob(updated);
  return { ok: true, job: updated };
}

async function toggleAllSelected() {
  const job = await getJob();
  if (!job) {
    return { ok: false, error: "No job." };
  }
  const items = job.items.map((item) => ({ ...item, selected: !item.selected }));
  const updated = { ...job, items };
  await setJob(updated);
  return { ok: true, job: updated };
}

// Selects exactly the "Callouts" paragraphs — callout boxes, the learning
// objectives block, and H2-H6 section headings (see extract.js's
// isCalloutElement) — and deselects everything else. A producer's "just
// these" pass, distinct from SELECT_ALL/SELECT_NONE and TOGGLE_ALL_SELECTED
// which don't look at paragraph type.
async function selectCallouts() {
  const job = await getJob();
  if (!job) {
    return { ok: false, error: "No job." };
  }
  const items = job.items.map((item) => ({ ...item, selected: Boolean(item.isCallout) }));
  const updated = { ...job, items };
  await setJob(updated);
  return { ok: true, job: updated };
}

async function runLoop() {
  for (;;) {
    const job = await getJob();
    if (!job || !job.running) {
      return;
    }
    if (!job.revoicerTabId) {
      await setJob({ ...job, running: false, error: 'No Revoicer tab set — open Revoicer, then click "Use this tab" in the popup.' });
      return;
    }

    const next = job.items.find((item) => item.selected && item.status === "pending");
    if (!next) {
      await setJob({ ...job, running: false });
      return;
    }

    await setItemStatus(next.id, "generating");
    let audioBase64;
    try {
      audioBase64 = await generateClipViaRevoicer(job.revoicerTabId, next.text);
    } catch (err) {
      await setItemStatus(next.id, "failed", err.message);
      await sleep(1000);
      continue;
    }

    await setItemStatus(next.id, "uploading");
    const result = await uploadClip(job.slug, next.id, audioBase64, job.chapterTabId);
    if (!result.ok) {
      await setItemStatus(next.id, "failed", result.error);
      await sleep(1000);
      continue;
    }
    // audioVersion is a cache-busting marker for the side panel's play link
    // (see sidepanel.js's audioUrl) — the server's GET /audio response is
    // `Cache-Control: immutable`, so re-uploading a clip under the same id
    // (paragraph text unchanged, only the audio re-recorded) leaves browsers
    // serving the stale cached copy unless the link's URL itself changes.
    await setItemStatus(next.id, "done", null, { audioVersion: Date.now() });

    const settings = await getRevoicerSettings();
    await sleep(settings.delayMs);
  }
}

async function setItemStatus(id, status, error = null, extra = {}) {
  const job = await getJob();
  if (!job) return;
  if (status === "failed") {
    console.warn(`Narration failed for ${id}: ${error}`);
  }
  const items = job.items.map((item) => (item.id === id ? { ...item, status, error, ...extra } : item));
  await setJob({ ...job, items });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
