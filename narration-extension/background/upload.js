// See CHROME_EXTENSION_AUDIO_INTEGRATION.md — reuses the browser's own
// Availabooks session cookie (credentials: "include"), no token handling
// needed here.

const APP_ORIGIN = "https://app.availabooks.com";

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * PUTs one paragraph's clip. Returns { ok: true } or { ok: false, error }
 * with a message suitable to show directly in the popup.
 * @param {string} slug - Book slug.
 * @param {string} id - Paragraph hash id, verbatim from the manifest.
 * @param {string} audioBase64
 */
export async function uploadClip(slug, id, audioBase64) {
  const response = await fetch(`${APP_ORIGIN}/audio/${slug}/${id}.mp3`, {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "audio/mpeg" },
    body: base64ToBytes(audioBase64),
  });

  if (response.ok) {
    return { ok: true };
  }

  if (response.status === 401) {
    return {
      ok: false,
      error: "Not signed in at app.availabooks.com — sign in there in a normal tab, then retry.",
    };
  }
  if (response.status === 403) {
    return { ok: false, error: "This account doesn't have publish access to this book." };
  }

  let payload = {};
  try {
    payload = await response.json();
  } catch {
    // non-JSON error body — fall through to the generic message below
  }
  return {
    ok: false,
    error: payload.error ? `Upload failed: ${payload.error}` : `Upload failed: HTTP ${response.status}`,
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
