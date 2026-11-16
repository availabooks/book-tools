// Copied unchanged from ../../narration-extension/background/upload.js (an unpacked
// extension cannot import from a sister folder). Keep the two in sync.

// See CHROME_EXTENSION_AUDIO_INTEGRATION.md — reuses the browser's own
// Availabooks session cookie. The PUT goes through an open availabooks.com
// tab (appFetch.js), because the cookie is Partitioned and is never sent on
// a fetch from this service worker.

import { appFetch } from "./appFetch.js";

const APP_ORIGIN = "https://app.availabooks.com";

/**
 * PUTs one paragraph's clip. Returns { ok: true } or { ok: false, error }
 * with a message suitable to show directly in the side panel.
 * @param {string} slug - Book slug.
 * @param {string} id - Paragraph hash id, verbatim from the manifest.
 * @param {string} audioBase64
 * @param {number | null} [chapterTabId] - The tab the chapter was extracted from, used first.
 */
export async function uploadClip(slug, id, audioBase64, chapterTabId) {
  let response;
  try {
    response = await appFetch({
      url: `${APP_ORIGIN}/audio/${slug}/${id}.mp3`,
      method: "PUT",
      contentType: "audio/mpeg",
      bodyText: audioBase64,
      bodyIsBase64: true,
      preferredTabId: chapterTabId,
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }

  const { status, payload } = response;
  if (status >= 200 && status < 300) {
    return { ok: true };
  }
  if (status === 401) {
    return {
      ok: false,
      error: "Not signed in at app.availabooks.com — sign in there in a normal tab, then retry.",
    };
  }
  if (status === 403) {
    return { ok: false, error: "This account doesn't have publish access to this book." };
  }
  return {
    ok: false,
    error: payload.error ? `Upload failed: ${payload.error}` : `Upload failed: HTTP ${status}`,
  };
}

/**
 * True when a clip already exists for this paragraph id (public GET, no
 * auth needed per CHROME_EXTENSION_AUDIO_INTEGRATION.md §6). The body is
 * cancelled rather than read, since we only need the status — no point
 * downloading the full clip just to check it exists.
 * @param {string} slug
 * @param {string} id
 */
export async function checkAudioExists(slug, id) {
  try {
    const response = await fetch(`${APP_ORIGIN}/audio/${slug}/${id}.mp3`);
    if (response.body) {
      await response.body.cancel();
    }
    return response.ok;
  } catch {
    // Network hiccup on a single existence check shouldn't block extraction
    // — worst case this paragraph is treated as "no existing audio", which
    // just means it's pre-selected for generation (the safe default).
    return false;
  }
}
