function sendMessage(message) {
  return chrome.runtime.sendMessage(message);
}

// Public GET, no auth (CHROME_EXTENSION_AUDIO_INTEGRATION.md §6) — same
// path background/upload.js PUTs/checks against.
const APP_ORIGIN = "https://app.availabooks.org";
// `version` (item.audioVersion, set on a successful upload — see worker.js)
// is a cache-buster: the server sends Cache-Control: immutable for this
// route, so a clip re-uploaded under the same id (paragraph text, and thus
// id, unchanged) needs a different URL or the browser never re-fetches it.
// Ignored server-side (Hono's route match is path-only), so it's safe to
// append without affecting the lookup.
function audioUrl(slug, id, version) {
  const base = `${APP_ORIGIN}/audio/${slug}/${id}.mp3`;
  return version ? `${base}?v=${version}` : base;
}

// Tracks which action the merged select-all/none button should take next —
// kept in sync by renderJob so the click handler doesn't need to re-fetch
// state to decide.
let allItemsSelected = false;

function updateSelectAllNoneButton() {
  const button = document.getElementById("select-all-none-btn");
  if (allItemsSelected) {
    button.textContent = "☐";
    button.title = "Select none";
    button.setAttribute("aria-label", "Select none");
  } else {
    button.textContent = "☑";
    button.title = "Select all";
    button.setAttribute("aria-label", "Select all");
  }
}

// The service worker can't play sound, so the panel does: it compares each
// render with the last one and beeps when a paragraph newly turns "failed".
// null until the first render, so opening the panel on a job that already
// has failures stays quiet.
let lastStatuses = null;
let audioContext = null;

// Two short descending tones, made with Web Audio so no sound file is needed.
// Chrome lets this page play sound once the user has clicked in it (e.g. Start).
function playFailureAlert() {
  try {
    audioContext ??= new AudioContext();
    audioContext.resume();
    const start = audioContext.currentTime;
    [880, 587].forEach((frequency, index) => {
      const at = start + index * 0.22;
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.type = "square";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.2, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.2);
      oscillator.connect(gain).connect(audioContext.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.2);
    });
  } catch (err) {
    console.warn("Could not play the failure alert:", err);
  }
}

function alertOnNewFailures(job) {
  const statuses = new Map((job?.items || []).map((item) => [item.id, item.status]));
  if (lastStatuses) {
    const newlyFailed = [...statuses].some(([id, status]) => status === "failed" && lastStatuses.get(id) !== "failed");
    if (newlyFailed) {
      playFailureAlert();
    }
  }
  lastStatuses = statuses;
}

function renderJob(job) {
  alertOnNewFailures(job);
  const chapterSummary = document.getElementById("chapter-summary");
  const revoicerSummary = document.getElementById("revoicer-summary");
  const progressSummary = document.getElementById("progress-summary");
  const jobError = document.getElementById("job-error");
  const itemsEl = document.getElementById("items");

  if (!job) {
    chapterSummary.textContent = "No chapter extracted yet.";
    revoicerSummary.textContent = "No Revoicer tab set.";
    progressSummary.textContent = "";
    jobError.textContent = "";
    itemsEl.innerHTML = "";
    allItemsSelected = false;
    updateSelectAllNoneButton();
    return;
  }

  chapterSummary.textContent = `${job.chapterTitle} (${job.slug}) — ${job.items.length} paragraph(s)`;
  revoicerSummary.textContent = job.revoicerTabId ? `Revoicer tab: #${job.revoicerTabId}` : "No Revoicer tab set.";

  const selectedItems = job.items.filter((i) => i.selected);
  const done = selectedItems.filter((i) => i.status === "done").length;
  const failed = selectedItems.filter((i) => i.status === "failed").length;
  progressSummary.textContent = `${done} of ${selectedItems.length} selected done${failed ? `, ${failed} failed` : ""}${job.running ? " — running…" : ""}`;
  jobError.textContent = job.error || "";

  allItemsSelected = job.items.length > 0 && job.items.every((i) => i.selected);
  updateSelectAllNoneButton();

  itemsEl.innerHTML = "";
  for (const item of job.items) {
    const li = document.createElement("li");
    if (item.hasExistingAudio) {
      li.classList.add("existing-audio");
    }

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = Boolean(item.selected);
    checkbox.title = item.hasExistingAudio
      ? "Already has audio on the server — check to regenerate it"
      : "No audio on the server yet";
    checkbox.addEventListener("change", () => {
      sendMessage({ type: "SET_ITEM_SELECTED", id: item.id, selected: checkbox.checked });
    });
    li.appendChild(checkbox);

    const textEl = document.createElement("span");
    textEl.className = "item-text";
    textEl.title = item.error ? `${item.text}\n\nError: ${item.error}` : item.text;
    textEl.textContent = item.text.slice(0, 60) || "(empty paragraph)";
    li.appendChild(textEl);

    const statusEl = document.createElement("span");
    statusEl.className = `status status-${item.status}`;
    statusEl.textContent = item.status;
    li.appendChild(statusEl);

    // A clip exists to listen to either because it was already on the
    // server before this session (hasExistingAudio) or because this run
    // just uploaded one (status "done") — either way, same URL.
    if (item.hasExistingAudio || item.status === "done") {
      const link = document.createElement("a");
      link.className = "play-link";
      link.href = audioUrl(job.slug, item.id, item.audioVersion);
      link.target = "_blank";
      link.rel = "noopener";
      link.title = "Open audio clip in a new tab";
      link.textContent = "▶";
      li.appendChild(link);
    }

    // Shown as its own line, not only in the tooltip, so a failed row says
    // why without hovering.
    if (item.status === "failed" && item.error) {
      const errorEl = document.createElement("div");
      errorEl.className = "item-error";
      errorEl.textContent = item.error;
      li.appendChild(errorEl);
    }

    itemsEl.appendChild(li);
  }
}

async function refresh() {
  const response = await sendMessage({ type: "GET_STATE" });
  renderJob(response?.job || null);
}

document.getElementById("open-options").addEventListener("click", (event) => {
  event.preventDefault();
  chrome.runtime.openOptionsPage();
});

document.getElementById("extract-btn").addEventListener("click", async () => {
  const response = await sendMessage({ type: "EXTRACT_CURRENT_TAB" });
  if (!response.ok) {
    alert(response.error);
    return;
  }
  renderJob(response.job);
});

document.getElementById("use-tab-btn").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  const response = await sendMessage({ type: "SET_REVOICER_TAB", tabId: tab.id });
  if (!response.ok) {
    alert(response.error);
    return;
  }
  renderJob(response.job);
});

document.getElementById("start-btn").addEventListener("click", async () => {
  const response = await sendMessage({ type: "START" });
  if (!response.ok) {
    alert(response.error);
    return;
  }
  renderJob(response.job);
});

document.getElementById("pause-btn").addEventListener("click", async () => {
  const response = await sendMessage({ type: "PAUSE" });
  if (response.ok) renderJob(response.job);
});

document.getElementById("retry-btn").addEventListener("click", async () => {
  const response = await sendMessage({ type: "RETRY_FAILED" });
  if (response.ok) renderJob(response.job);
});

document.getElementById("select-all-none-btn").addEventListener("click", async () => {
  const response = await sendMessage({ type: allItemsSelected ? "SELECT_NONE" : "SELECT_ALL" });
  if (response.ok) renderJob(response.job);
});

document.getElementById("toggle-all-btn").addEventListener("click", async () => {
  const response = await sendMessage({ type: "TOGGLE_ALL_SELECTED" });
  if (response.ok) renderJob(response.job);
});

document.getElementById("select-callouts-btn").addEventListener("click", async () => {
  const response = await sendMessage({ type: "SELECT_CALLOUTS" });
  if (response.ok) renderJob(response.job);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.narrationJob) {
    renderJob(changes.narrationJob.newValue || null);
  }
});

refresh();
