// The shared pronunciation list ("&c" → "et cetera"), kept in the app's R2
// (app/src/narration/pronunciations.ts) so every narrator uses the same one.
// Each clip's text is rewritten with it just before it goes to VoiceWave;
// the clip's id still comes from the page's text, so nothing here changes
// which file a clip is saved as.

import { appFetch } from "./appFetch.js";

const APP_ORIGIN = "https://app.availabooks.org";

// A run picks up a list saved in the meantime within this long.
const MAX_AGE_MS = 60 * 1000;

let cached = null; // { entries, fetchedAt }

function listUrl(slug) {
  return `${APP_ORIGIN}/audio/${encodeURIComponent(slug)}/pronunciations`;
}

/**
 * The list as saved, with its version for the next save. Reading needs no
 * sign-in, so it is fetched straight from here.
 * @param {string} slug - Any book's audio slug; the list is the same for all.
 * @returns {Promise<{ entries: { written: string, spoken: string }[], version: string | null, updatedAt: string | null }>}
 */
export async function fetchPronunciations(slug) {
  const response = await fetch(listUrl(slug), { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`Couldn't load the pronunciation list (HTTP ${response.status}).`);
  }
  const list = await response.json();
  cached = { entries: list.entries || [], fetchedAt: Date.now() };
  return list;
}

/**
 * The list's entries for narrating, reloaded when older than a minute. If it
 * can't be reloaded, the last copy is used rather than stopping the run.
 * @param {string} slug
 */
export async function currentPronunciations(slug) {
  if (cached && Date.now() - cached.fetchedAt < MAX_AGE_MS) {
    return cached.entries;
  }
  try {
    return (await fetchPronunciations(slug)).entries || [];
  } catch (err) {
    if (cached) return cached.entries;
    throw err;
  }
}

/**
 * Saves the whole list. Sent through an availabooks.org tab, so the user's
 * sign-in goes along (see appFetch.js); saving needs publish access to `slug`.
 * Returns { ok, entries, version, updatedAt }, or { ok: false, error, conflict? }
 * where a conflict carries the list someone else saved in the meantime.
 * @param {string} slug
 * @param {{ written: string, spoken: string }[]} entries
 * @param {string | null} version - The version the edits started from.
 * @param {number | null} [preferredTabId]
 */
export async function savePronunciations(slug, entries, version, preferredTabId) {
  const { status, payload } = await appFetch({
    url: listUrl(slug),
    method: "PUT",
    contentType: "application/json",
    bodyText: JSON.stringify({ entries, version }),
    preferredTabId,
  });
  if (status >= 200 && status < 300) {
    cached = { entries: payload.entries || [], fetchedAt: Date.now() };
    return { ok: true, entries: payload.entries, version: payload.version, updatedAt: payload.updatedAt };
  }
  if (status === 401) {
    return { ok: false, error: "Not signed in at availabooks.org. Sign in there, then save again." };
  }
  if (status === 403) {
    return { ok: false, error: "This account can't publish this book, so it can't change the pronunciation list." };
  }
  if (status === 409) {
    return {
      ok: false,
      conflict: { entries: payload.entries || [], version: payload.version, updatedAt: payload.updatedAt },
      error: "Someone else saved the list since you loaded it.",
    };
  }
  const reasons = {
    blank_entry: "Every row needs both the written form and how to say it.",
    duplicate_entry: "The same written form is listed twice.",
    entry_too_long: "A row is too long (100 characters written, 300 spoken).",
    too_many_entries: "The list is limited to 2,000 rows.",
  };
  return { ok: false, error: reasons[payload.error] || `Couldn't save the list (HTTP ${status}${payload.error ? `, ${payload.error}` : ""}).` };
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Rewrites text with the list: each `written` form becomes its `spoken`
 * form. Matching is exact (case included), longest form first, and a form
 * that starts or ends with a letter or digit isn't matched inside a longer
 * word, so "&c" changes in "bread, &c." but not in "&co".
 * @param {string} text
 * @param {{ written: string, spoken: string }[]} entries
 */
export function applyPronunciations(text, entries) {
  const usable = (entries || []).filter((entry) => entry && entry.written && entry.spoken);
  if (usable.length === 0) return text;
  const spokenFor = new Map(usable.map((entry) => [entry.written, entry.spoken]));
  const alternatives = [...spokenFor.keys()]
    .sort((a, b) => b.length - a.length)
    .map((written) => {
      const before = WORD_CHAR.test(written[0]) ? "(?<![\\p{L}\\p{N}])" : "";
      const after = WORD_CHAR.test(written[written.length - 1]) ? "(?![\\p{L}\\p{N}])" : "";
      return `${before}${escapeRegExp(written)}${after}`;
    });
  return String(text).replace(new RegExp(alternatives.join("|"), "gu"), (match) => spokenFor.get(match) ?? match);
}
