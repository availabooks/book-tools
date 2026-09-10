import { getRevoicerSettings, setRevoicerSettings } from "../background/revoicerSettings.js";

const fieldIds = [
  "origin",
  "audioHostOrigin",
  "textInputSelector",
  "generateButtonSelector",
  "resultMode",
  "resultSelector",
  "delayMs",
  "timeoutMs",
];

async function load() {
  const settings = await getRevoicerSettings();
  for (const id of fieldIds) {
    document.getElementById(id).value = settings[id];
  }
}

function readForm() {
  const settings = {};
  for (const id of fieldIds) {
    const el = document.getElementById(id);
    settings[id] = el.type === "number" ? Number(el.value) : el.value.trim();
  }
  return settings;
}

document.getElementById("save-btn").addEventListener("click", async () => {
  await setRevoicerSettings(readForm());
  const statusEl = document.getElementById("status");
  statusEl.textContent = "Saved.";
  setTimeout(() => (statusEl.textContent = ""), 2000);
});

async function grantOriginAccess(fieldId, statusId, missingMessage) {
  const origin = document.getElementById(fieldId).value.trim();
  const statusEl = document.getElementById(statusId);
  if (!origin) {
    statusEl.textContent = missingMessage;
    return;
  }

  try {
    const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
    statusEl.textContent = granted ? "Access granted." : "Access not granted.";
  } catch (err) {
    statusEl.textContent = `Could not request access: ${err.message}`;
  }
}

document.getElementById("grant-btn").addEventListener("click", () => {
  grantOriginAccess("origin", "grant-status", "Enter the Revoicer origin first.");
});

document.getElementById("grant-audio-host-btn").addEventListener("click", () => {
  grantOriginAccess("audioHostOrigin", "grant-audio-host-status", "Enter the audio host origin first.");
});

function sendMessage(message) {
  return chrome.runtime.sendMessage(message);
}

// Set by a successful "Check" click, consumed by the "Delete" button it
// renders — kept out of storage since this is a one-shot confirmation flow,
// not state that needs to survive reopening the options page.
let pendingPrune = null;

function renderPruneResults() {
  const container = document.getElementById("prune-results");
  container.textContent = "";
  if (!pendingPrune || pendingPrune.wouldDelete.length === 0) {
    return;
  }

  const { slug, keepIds, wouldDelete } = pendingPrune;

  const summary = document.createElement("p");
  summary.textContent = `${wouldDelete.length} orphaned clip(s) — not referenced by any current paragraph:`;
  container.appendChild(summary);

  const list = document.createElement("ul");
  for (const id of wouldDelete) {
    const li = document.createElement("li");
    li.textContent = id;
    list.appendChild(li);
  }
  container.appendChild(list);

  const deleteBtn = document.createElement("button");
  deleteBtn.textContent = `Delete these ${wouldDelete.length} clip(s)`;
  deleteBtn.addEventListener("click", async () => {
    const confirmed = confirm(`Permanently delete ${wouldDelete.length} audio clip(s) from '${slug}'? This can't be undone.`);
    if (!confirmed) {
      return;
    }
    const statusEl = document.getElementById("prune-status");
    statusEl.textContent = "Deleting…";
    const response = await sendMessage({ type: "PRUNE_AUDIO", slug, keepIds, confirm: true });
    if (!response.ok) {
      statusEl.textContent = response.error;
      return;
    }
    statusEl.textContent = `Deleted ${response.deleted.length} clip(s).`;
    pendingPrune = null;
    renderPruneResults();
  });
  container.appendChild(deleteBtn);
}

document.getElementById("prune-check-btn").addEventListener("click", async () => {
  const slug = document.getElementById("prune-slug").value.trim();
  const statusEl = document.getElementById("prune-status");
  pendingPrune = null;
  renderPruneResults();

  if (!slug) {
    statusEl.textContent = "Enter a book slug first.";
    return;
  }

  statusEl.textContent = "Checking…";
  const idsResponse = await sendMessage({ type: "GET_AUDIO_IDS", slug });
  if (!idsResponse.ok) {
    statusEl.textContent = idsResponse.error;
    return;
  }

  const pruneResponse = await sendMessage({
    type: "PRUNE_AUDIO",
    slug,
    keepIds: idsResponse.audioIds,
    confirm: false,
  });
  if (!pruneResponse.ok) {
    statusEl.textContent = pruneResponse.error;
    return;
  }

  statusEl.textContent =
    `${idsResponse.chapterCount} chapter(s), ${idsResponse.audioIds.length} referenced id(s), ` +
    `${pruneResponse.keeping} clip(s) in use, ${pruneResponse.wouldDelete.length} orphaned.`;

  pendingPrune = { slug, keepIds: idsResponse.audioIds, wouldDelete: pruneResponse.wouldDelete };
  renderPruneResults();
});

load();
