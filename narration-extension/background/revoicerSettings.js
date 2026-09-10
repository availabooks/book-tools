// Revoicer's DOM structure is unknown up front (see this extension's
// README, "Step 1: selector discovery") so it's kept fully configurable
// from the options page rather than hardcoded — chrome.storage.sync so it
// travels with the signed-in Chrome profile.

const SETTINGS_KEY = "revoicerSettings";

const DEFAULT_SETTINGS = {
  // Revoicer's actual app origin (not revoicer.com, the marketing site) —
  // confirmed from Revoicer's own page (vurl global).
  origin: "https://revoicer.app",
  // The narration text field is a Quill rich-text editor, not a plain
  // textarea/input — see background/revoicer.js's use of execCommand.
  textInputSelector: "#quill-0 .ql-editor",
  generateButtonSelector: "#generate_now",
  // "audio-src": resultSelector's element is an <audio> with a src.
  // "download-href": resultSelector's element is an <a> with an href.
  // Confirmed from Revoicer's page: each new clip prepends a card to
  // #generated_row with a .download_voice_button anchor pointing at a
  // directly-fetchable S3 MP3 URL — no auth needed to fetch it.
  resultMode: "download-href",
  resultSelector: "#generated_row .download_voice_button",
  // Generated clips are hosted on Revoicer's own S3 bucket, a different
  // origin than revoicer.app itself. That bucket isn't set up for
  // programmatic cross-origin reads (only direct downloads), so a page-
  // context fetch() gets CORS-blocked — the extension fetches the clip
  // itself instead, from the background, where a granted host permission
  // for this origin bypasses CORS entirely. See background/revoicer.js.
  audioHostOrigin: "https://revoicer.s3.amazonaws.com",
  delayMs: 4000,
  // Some Revoicer voices (e.g. GEMINI-platform ones) take longer to render.
  timeoutMs: 90000,
};

export async function getRevoicerSettings() {
  const { [SETTINGS_KEY]: stored } = await chrome.storage.sync.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(stored || {}) };
}

export async function setRevoicerSettings(patch) {
  const current = await getRevoicerSettings();
  const next = { ...current, ...patch };
  await chrome.storage.sync.set({ [SETTINGS_KEY]: next });
  return next;
}

export { DEFAULT_SETTINGS };
