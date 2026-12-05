// One book's narration choices (voices, speed, notes), kept in the app's R2
// (app/src/narration/book-settings.ts) so everyone narrating the book uses
// the same ones. Before a book has any saved there, the voices this browser
// picked for it earlier (settings.js's getBookVoices) are offered instead,
// and the next save stores them in R2.

import { appFetch } from "./appFetch.js";
import { getBookVoices, setBookVoices } from "./settings.js";

const APP_ORIGIN = "https://app.availabooks.org";

// A run picks up choices saved in the meantime within this long.
const MAX_AGE_MS = 60 * 1000;

const cache = new Map(); // audioSlug -> { narration, fetchedAt }

function narrationUrl(slug) {
  return `${APP_ORIGIN}/audio/${encodeURIComponent(slug)}/narration`;
}

/**
 * @typedef {{ voices: { heading: string, body: string }, speed: number | null, notes: string,
 *   updatedAt: string | null, version: string | null, fromBrowser?: boolean }} BookNarration
 * fromBrowser: nothing is saved in R2 yet; the voices are this browser's earlier picks.
 */

/**
 * The book's saved choices. Reading needs no sign-in, so it is fetched
 * straight from here.
 * @param {string} slug - The book's audio slug.
 * @returns {Promise<BookNarration>}
 */
export async function fetchBookNarration(slug) {
  const response = await fetch(narrationUrl(slug), { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`Couldn't load this book's narration settings (HTTP ${response.status}).`);
  }
  let narration = await response.json();
  if (!narration.version) {
    const local = await getBookVoices(slug);
    if (local.heading || local.body) {
      narration = { ...narration, voices: local, fromBrowser: true };
    }
  }
  cache.set(slug, { narration, fetchedAt: Date.now() });
  return narration;
}

/**
 * The choices for narrating, reloaded when older than a minute. If they
 * can't be reloaded, the last copy is used rather than stopping the run.
 * @param {string} slug
 * @returns {Promise<BookNarration>}
 */
export async function currentBookNarration(slug) {
  const cached = cache.get(slug);
  if (cached && Date.now() - cached.fetchedAt < MAX_AGE_MS) {
    return cached.narration;
  }
  try {
    return await fetchBookNarration(slug);
  } catch (err) {
    if (cached) return cached.narration;
    throw err;
  }
}

/**
 * Saves the book's choices, through an availabooks.org tab so the user's
 * sign-in goes along (see appFetch.js); needs publish access to the book.
 * Returns { ok, narration } or { ok: false, error, conflict? }, where a
 * conflict carries the choices someone else saved in the meantime.
 * @param {string} slug
 * @param {{ voices: { heading: string, body: string }, speed: number | null, notes: string }} choices
 * @param {string | null} version - The version the edits started from.
 * @param {number | null} [preferredTabId]
 */
export async function saveBookNarration(slug, choices, version, preferredTabId) {
  const { status, payload } = await appFetch({
    url: narrationUrl(slug),
    method: "PUT",
    contentType: "application/json",
    bodyText: JSON.stringify({ ...choices, version }),
    preferredTabId,
  });
  if (status >= 200 && status < 300) {
    const { ok: _ok, ...narration } = payload;
    cache.set(slug, { narration, fetchedAt: Date.now() });
    // This browser's copy follows, so it never offers older voices again.
    await setBookVoices(slug, narration.voices);
    return { ok: true, narration };
  }
  if (status === 401) {
    return { ok: false, error: "Not signed in at availabooks.org. Sign in there, then try again." };
  }
  if (status === 403) {
    return { ok: false, error: "This account can't publish this book, so it can't change its narration settings." };
  }
  if (status === 409) {
    const { error: _error, ...narration } = payload;
    cache.set(slug, { narration, fetchedAt: Date.now() });
    return { ok: false, conflict: narration, error: "Someone else changed this book's narration settings since you loaded them." };
  }
  const reasons = {
    invalid_speed: "Speed must be a number from 0.5 to 2, or blank for the default.",
    notes_too_long: "The notes are too long (10,000 characters at most).",
    invalid_voices: "A voice id is too long or not text.",
  };
  return { ok: false, error: reasons[payload.error] || `Couldn't save the narration settings (HTTP ${status}${payload.error ? `, ${payload.error}` : ""}).` };
}
