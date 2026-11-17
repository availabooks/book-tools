import { getJob, setJob, setLoadProgress } from "./state.js";
import { generateClip, listVoices, findVoicewaveTab } from "./voicewave.js";
import { uploadClip, checkAudioExists } from "./upload.js";
import { getSettings } from "./settings.js";
import { currentBookNarration, fetchBookNarration, saveBookNarration } from "./bookNarration.js";
import { currentPronunciations, fetchPronunciations, savePronunciations } from "./pronunciations.js";

// The side panel stays open while switching between the availabooks.com tab
// and the VoiceWave tab; a popup would close each time.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((err) => {
  console.error("Could not set side panel behavior:", err);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message)
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err.message }));
  return true;
});

async function handleMessage(message) {
  switch (message?.type) {
    case "LOAD_BOOK":
      return loadBook();
    case "GET_STATE":
      return getState();
    case "START":
      return startProcessing();
    case "PAUSE":
      return updateJob((job) => ({ ...job, running: false }));
    case "RETRY_FAILED":
      return updateItems((item) => (item.status === "failed" && item.selected ? { ...item, status: "pending", error: null } : item));
    case "SET_ITEM_SELECTED":
      return updateItems((item, chapterIndex) =>
        chapterIndex === message.chapterIndex && item.id === message.id ? { ...item, selected: Boolean(message.selected) } : item,
      );
    case "SET_CHAPTER_SELECTED":
      return updateItems((item, chapterIndex) =>
        chapterIndex === message.chapterIndex ? { ...item, selected: Boolean(message.selected) } : item,
      );
    case "SELECT":
      if (message.which === "phrase" && !normalizeForSearch(message.phrase || "")) {
        return { ok: false, error: "Type a word or phrase to look for." };
      }
      return updateItems((item) => ({ ...item, selected: selectionRule(message.which, message.phrase)(item) }));
    case "SAVE_NARRATION":
      return saveNarration(message.choices, message.version);
    case "LIST_VOICES":
      return voiceList();
    case "PREVIEW_VOICE":
      return previewVoice(message.voice, message.text, message.pronunciations);
    case "GET_PRONUNCIATIONS":
      return getPronunciations();
    case "SAVE_PRONUNCIATIONS":
      return savePronunciationList(message.entries, message.version);
    default:
      return { ok: false, error: `Unknown message type: ${message?.type}` };
  }
}

/**
 * Text as compared by the phrase search: lowercase, curly quotes made
 * straight, and runs of spaces as one, so "&C" finds "&c" and "don't" finds
 * "don’t".
 * @param {string} text
 */
export function normalizeForSearch(text) {
  return String(text).toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
}

/**
 * @param {string} which - missing, all, none, heading, body or phrase.
 * @param {string} [phrase] - For "phrase": clips whose text contains it.
 */
function selectionRule(which, phrase) {
  switch (which) {
    case "phrase": {
      const needle = normalizeForSearch(phrase || "");
      return (item) => Boolean(item.text) && normalizeForSearch(item.text).includes(needle);
    }
    case "missing":
      return (item) => !item.hasExistingAudio && item.status !== "done";
    case "all":
      return () => true;
    case "none":
      return () => false;
    case "heading":
    case "body":
      return (item) => item.role === which;
    default:
      throw new Error(`Unknown selection: ${which}`);
  }
}

// ---------------------------------------------------------------------------
// Job updates. Every change goes through one queue so the run loop's status
// writes and the panel's selection changes never overwrite each other.
// ---------------------------------------------------------------------------

let updateQueue = Promise.resolve();

/**
 * @param {(job: any) => any} change - Returns the new job.
 */
function updateJob(change) {
  const run = updateQueue.then(async () => {
    const job = await getJob();
    if (!job) {
      return { ok: false, error: "Load a book first." };
    }
    const updated = change(job);
    await setJob(updated);
    return { ok: true, job: updated };
  });
  updateQueue = run.catch(() => {});
  return run;
}

/**
 * @param {(item: any, chapterIndex: number) => any} change
 */
function updateItems(change) {
  return updateJob((job) => ({
    ...job,
    chapters: job.chapters.map((chapter, chapterIndex) => ({
      ...chapter,
      items: chapter.items.map((item) => change(item, chapterIndex)),
    })),
  }));
}

async function getState() {
  const job = await getJob();
  return { ok: true, job, ...(await narrationFor(job)) };
}

// ---------------------------------------------------------------------------
// Loading a book
// ---------------------------------------------------------------------------

// Existence checks in flight at once.
const CLIP_CHECK_CONCURRENCY = 8;

async function loadBook() {
  const current = await getJob();
  if (current?.running) {
    return { ok: false, error: "Pause the current run before loading a book." };
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    return { ok: false, error: "No active tab." };
  }

  await setLoadProgress("Reading the book's chapters…");
  try {
    const response = await chrome.tabs.sendMessage(tab.id, { type: "AVAILABOOKS_EXTRACT_BOOK" }).catch(() => null);
    if (!response) {
      return { ok: false, error: "Couldn't reach the page. Open any chapter of the book on availabooks.com (reload it if it was open before the extension was installed)." };
    }
    if (!response.ok) {
      return { ok: false, error: response.error };
    }

    // Which clips already exist, so the default selection is "only what's
    // missing". Checked once here rather than during the run, so the panel
    // can show it before Start.
    const allItems = response.chapters.flatMap((chapter) => chapter.items);
    const exists = new Map();
    let next = 0;
    async function checker() {
      while (next < allItems.length) {
        const item = allItems[next++];
        exists.set(item.id, await checkAudioExists(response.audioSlug, item.id));
        if (exists.size % 25 === 0) {
          await setLoadProgress(`Checking which clips exist… ${exists.size} of ${allItems.length}`);
        }
      }
    }
    await Promise.all(Array.from({ length: CLIP_CHECK_CONCURRENCY }, checker));

    const job = {
      slug: response.slug,
      audioSlug: response.audioSlug,
      bookTitle: response.bookTitle,
      url: response.url,
      siteTabId: tab.id,
      voicewaveTabId: current?.voicewaveTabId ?? null,
      running: false,
      error: null,
      stats: { clips: 0, ms: 0 },
      chapters: response.chapters.map((chapter) => ({
        ...chapter,
        items: chapter.items.map((item) => ({
          ...item,
          hasExistingAudio: exists.get(item.id) === true,
          selected: Boolean(item.text) && exists.get(item.id) !== true,
          status: "pending",
          error: null,
        })),
      })),
    };
    await updateQueue;
    await setJob(job);
    return { ok: true, job, ...(await narrationFor(job)) };
  } finally {
    await setLoadProgress(null);
  }
}

// ---------------------------------------------------------------------------
// Voices
// ---------------------------------------------------------------------------

/**
 * The loaded book's narration choices for the panel, as
 * { narration, narrationError }; both null when no book is loaded.
 */
async function narrationFor(job) {
  if (!job) return { narration: null, narrationError: null };
  try {
    return { narration: await fetchBookNarration(job.audioSlug), narrationError: null };
  } catch (err) {
    return { narration: null, narrationError: err.message };
  }
}

/** Saves the loaded book's voices, speed and notes to the app (bookNarration.js). */
async function saveNarration(choices, version) {
  const job = await getJob();
  if (!job) {
    return { ok: false, error: "Load a book first." };
  }
  return saveBookNarration(job.audioSlug, choices, version ?? null, job.siteTabId);
}

async function voicewaveTab() {
  const job = await getJob();
  const { origin } = await getSettings();
  const tabId = await findVoicewaveTab(origin, job?.voicewaveTabId);
  if (job && job.voicewaveTabId !== tabId) {
    await updateJob((current) => ({ ...current, voicewaveTabId: tabId }));
  }
  return tabId;
}

async function voiceList() {
  return { ok: true, voices: await listVoices(await voicewaveTab()) };
}

/**
 * @param {string} voice
 * @param {string} text
 * @param {{ written: string, spoken: string }[]} [pronunciations] - The
 *   panel's list, saved or not, so a row can be heard before saving. The
 *   saved list when left out.
 */
async function previewVoice(voice, text, pronunciations) {
  if (!voice) {
    return { ok: false, error: "Choose a voice first." };
  }
  const job = await getJob();
  const list = pronunciations || (job ? await currentPronunciations(job.audioSlug).catch(() => []) : []);
  const narration = job ? await currentBookNarration(job.audioSlug).catch(() => null) : null;
  const audioBase64 = await generateClip(await voicewaveTab(), text, voice, { pronunciations: list, speed: narration?.speed });
  return { ok: true, audioBase64 };
}

// The pronunciation list is shared by every book, but the app checks
// publish access to a book before saving, so a book must be loaded.
async function getPronunciations() {
  const job = await getJob();
  if (!job) {
    return { ok: false, error: "Load a book first." };
  }
  return { ok: true, list: await fetchPronunciations(job.audioSlug) };
}

async function savePronunciationList(entries, version) {
  const job = await getJob();
  if (!job) {
    return { ok: false, error: "Load a book first." };
  }
  return savePronunciations(job.audioSlug, entries, version ?? null, job.siteTabId);
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

// A suspended service worker leaves the job with items still "pending";
// pressing Start again resumes from the next one.
let processing = false;

async function startProcessing() {
  const job = await getJob();
  if (!job) {
    return { ok: false, error: "Load a book first." };
  }

  const { voices } = await fetchBookNarration(job.audioSlug);
  const selected = job.chapters.flatMap((chapter) => chapter.items).filter((item) => item.selected);
  if (selected.length === 0) {
    return { ok: false, error: "Nothing is selected." };
  }
  for (const role of ["heading", "body"]) {
    if (!voices[role] && selected.some((item) => item.role === role)) {
      return { ok: false, error: `Choose a ${role} voice first.` };
    }
  }

  // Every checked item is (re)queued, including ones done or failed earlier:
  // checking an item is how the user asks for it to be made.
  const result = await updateJob((current) => ({
    ...current,
    running: true,
    error: null,
    runStartedAt: Date.now(),
    stats: { clips: 0, ms: 0 },
    chapters: current.chapters.map((chapter) => ({
      ...chapter,
      items: chapter.items.map((item) => (item.selected ? { ...item, status: "pending", error: null } : item)),
    })),
  }));
  if (!processing) {
    processing = true;
    runLoop().finally(() => {
      processing = false;
    });
  }
  return result;
}

/** The next selected, pending item in book order, with its chapter index. */
function nextItem(job) {
  for (const [chapterIndex, chapter] of job.chapters.entries()) {
    const item = chapter.items.find((candidate) => candidate.selected && candidate.status === "pending");
    if (item) return { chapterIndex, item };
  }
  return null;
}

async function runLoop() {
  // Chrome suspends an idle service worker after ~30 s; a timer alone
  // doesn't count as activity, but an extension API call does.
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  try {
    for (;;) {
      const job = await getJob();
      if (!job || !job.running) return;

      const next = nextItem(job);
      if (!next) {
        await updateJob((current) => ({ ...current, running: false }));
        return;
      }
      const { chapterIndex, item } = next;

      if (!item.text) {
        await setItemStatus(chapterIndex, item.id, "failed", "No text on the page for this item.");
        continue;
      }

      // Ids are content hashes, so the same text elsewhere in the book (a
      // repeated heading such as "Key Terms") is the same clip. Reuse the
      // one this run already made.
      const twin = job.chapters
        .flatMap((chapter) => chapter.items)
        .find((other) => other.id === item.id && other.status === "done" && other.audioVersion >= job.runStartedAt);
      if (twin) {
        await setItemStatus(chapterIndex, item.id, "done", null, { audioVersion: twin.audioVersion });
        continue;
      }

      const started = Date.now();
      const narration = await currentBookNarration(job.audioSlug);
      const voice = narration.voices[item.role];

      await setItemStatus(chapterIndex, item.id, "generating");
      let audioBase64;
      try {
        audioBase64 = await generateClip(await voicewaveTab(), item.text, voice, {
          midParagraph: item.midParagraph,
          pronunciations: await currentPronunciations(job.audioSlug),
          speed: narration.speed,
        });
      } catch (err) {
        await setItemStatus(chapterIndex, item.id, "failed", err.message);
        if (err.fatal) {
          await stopRun(err.message);
          return;
        }
        await sleep(1000);
        continue;
      }

      await setItemStatus(chapterIndex, item.id, "uploading");
      const result = await uploadClip(job.audioSlug, item.id, audioBase64, job.siteTabId);
      if (!result.ok) {
        await setItemStatus(chapterIndex, item.id, "failed", result.error);
        // Signed out, no publish access, or no availabooks.com tab: the next
        // clip would fail the same way.
        if (/sign in|publish access|tab open/i.test(result.error)) {
          await stopRun(result.error);
          return;
        }
        await sleep(1000);
        continue;
      }

      // audioVersion busts the cache for the panel's play link: the server
      // sends Cache-Control: immutable for clips.
      await setItemStatus(chapterIndex, item.id, "done", null, { audioVersion: Date.now() });
      await updateJob((current) => ({
        ...current,
        stats: { clips: current.stats.clips + 1, ms: current.stats.ms + (Date.now() - started) },
      }));

      const settings = await getSettings();
      await sleep(settings.delayMs);
    }
  } finally {
    clearInterval(keepAlive);
  }
}

function stopRun(error) {
  return updateJob((job) => ({ ...job, running: false, error }));
}

function setItemStatus(chapterIndex, id, status, error = null, extra = {}) {
  if (status === "failed") {
    console.warn(`Narration failed for ${id}: ${error}`);
  }
  return updateItems((item, index) => (index === chapterIndex && item.id === id ? { ...item, status, error, ...extra } : item));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
