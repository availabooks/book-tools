// See CHROME_EXTENSION_AUDIO_INTEGRATION.md and AUDIO_PRUNE_TOOL.md — finds
// every audio id a book's published chapters currently reference, then asks
// the server to delete any R2 clip under that book's audio/<slug>/ prefix
// that isn't in that list. pruneAudio reuses the browser's own Availabooks
// session cookie (credentials: "include"), same as upload.js.

const SITE_ORIGIN = "https://availabooks.com";
const APP_ORIGIN = "https://app.availabooks.com";

// <script type="application/json" id="audio-manifest">[...]</script> — see
// tools/author-tools/html.js's injectChapterAudio. Regex rather than
// DOMParser since this runs in the background service worker, which has no
// document/DOMParser available.
const MANIFEST_PATTERN = /<script[^>]*id=["']audio-manifest["'][^>]*>([\s\S]*?)<\/script>/i;

/**
 * Fetches every current audio id referenced by a book's published chapters.
 * Returns { ok: true, audioIds, chapterCount } or { ok: false, error }. Bails
 * out (rather than skipping) on any chapter fetch/parse failure — a partial
 * id list would make live clips look orphaned.
 * @param {string} slug - Book slug.
 */
export async function getAudioIds(slug) {
  let book;
  try {
    const response = await fetch(`${SITE_ORIGIN}/${slug}/book.json`);
    if (!response.ok) {
      return { ok: false, error: `Could not load ${slug}/book.json (HTTP ${response.status}).` };
    }
    book = await response.json();
  } catch (err) {
    return { ok: false, error: `Could not load ${slug}/book.json: ${err.message}` };
  }

  const chapters = Array.isArray(book.chapters) ? book.chapters : [];
  if (chapters.length === 0) {
    return { ok: false, error: `${slug}/book.json has no chapters.` };
  }

  const audioIds = new Set();
  for (const chapter of chapters) {
    let html;
    try {
      const response = await fetch(`${SITE_ORIGIN}/${slug}/${chapter.href}`);
      if (!response.ok) {
        return { ok: false, error: `Could not load chapter '${chapter.href}' (HTTP ${response.status}).` };
      }
      html = await response.text();
    } catch (err) {
      return { ok: false, error: `Could not load chapter '${chapter.href}': ${err.message}` };
    }

    const match = MANIFEST_PATTERN.exec(html);
    if (!match) {
      continue; // chapter has no narratable elements — expected, not an error
    }

    let manifest;
    try {
      manifest = JSON.parse(match[1]);
    } catch (err) {
      return { ok: false, error: `Chapter '${chapter.href}' has an unparseable audio manifest: ${err.message}` };
    }
    for (const { id } of manifest) {
      audioIds.add(id);
    }
  }

  return { ok: true, audioIds: [...audioIds], chapterCount: chapters.length };
}

/**
 * Dry-runs (or, with confirm:true, actually performs) deleting R2 audio
 * clips under audio/<slug>/ that aren't in keepIds. Mirrors upload.js's
 * uploadClip fetch/error-handling pattern exactly.
 * @param {string} slug - Book slug.
 * @param {string[]} keepIds - Audio ids currently referenced by the book.
 * @param {boolean} confirm - false (default): report what would be deleted, without deleting. true: actually delete.
 */
export async function pruneAudio(slug, keepIds, confirm) {
  const response = await fetch(`${APP_ORIGIN}/audio/${slug}/prune`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keepIds, confirm: Boolean(confirm) }),
  });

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

  if (!response.ok) {
    return {
      ok: false,
      error: payload.error ? `Prune failed: ${payload.error}` : `Prune failed: HTTP ${response.status}`,
    };
  }

  return { ok: true, ...payload };
}
