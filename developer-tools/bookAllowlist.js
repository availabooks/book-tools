const fs = require("fs");
const path = require("path");

const { kvGetJson, kvPutJson } = require("./wrangler");

// Same shape as author-tools/bookScaffold.js's SLUG_PATTERN and
// staticDeploy.js's PROJECT_NAME_PATTERN — this is config.json's appSlug,
// which is what the router (router/src/worker.js) matches against.
const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

// Same Cloudflare account as every book's config.json (see bookScaffold.js's
// DEFAULT_CLOUDFLARE_ACCOUNT_ID) and systemDeploy.js's ACCOUNT_ID.
const ACCOUNT_ID = "0bfdb544606ce71a8c67be03fabd48ee";

// KV namespace backing router/src/worker.js's book allowlist (bound there as
// BOOK_ALLOWLIST — see router/wrangler.jsonc). Created once via
// `wrangler kv namespace create book-allowlist`; the id is duplicated here
// the same way ACCOUNT_ID is duplicated across every book's config.json.
const KV_NAMESPACE_ID = "5505a3b9a52945ec9100fb73679bd868";

// Single KV key holding the whole allowlist as a JSON array of
// { slug, title, authors?, subject?, description?, chapters? } — simpler
// than one key per book, and small enough (a few dozen books at most) that
// the router can read it in one KV get per request. Everything past slug +
// title is catalog detail for the availabooks.com landing page (see
// router/src/landing.js), copied from config.json by catalogEntryFromConfig.
const INDEX_KEY = "index";

/**
 * Reads the current allowlist from Cloudflare KV.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function listAuthorizedBooks(log) {
  const stored = await kvGetJson(KV_NAMESPACE_ID, INDEX_KEY, log, ACCOUNT_ID);
  return Array.isArray(stored) ? stored : [];
}

/**
 * Adds (or replaces) a book in the allowlist, making availabooks.com/<slug>/
 * route to book-<slug>.pages.dev and listing it in the landing page's
 * catalog.
 * @param {{ slug: string, title: string }} book - A catalogEntryFromConfig
 *   result, or a bare { slug, title } typed in by hand.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function authorizeBook(book, log) {
  if (!SLUG_PATTERN.test(book.slug)) {
    throw new Error(`Invalid book slug '${book.slug}' — use only lowercase letters, digits, and hyphens.`);
  }
  const books = await listAuthorizedBooks(log);
  const existing = books.find((entry) => entry.slug === book.slug);
  const stored = { ...book };
  if (!stored.host) {
    stored.host = existing?.host || `book-${book.slug}.pages.dev`;
  }
  const next = books.filter((entry) => entry.slug !== book.slug);
  next.push(stored);
  next.sort((a, b) => a.slug.localeCompare(b.slug));
  await kvPutJson(KV_NAMESPACE_ID, INDEX_KEY, next, log, ACCOUNT_ID);
  return next;
}

/**
 * Removes a book from the allowlist — availabooks.com/<slug>/ starts
 * returning 404 as soon as the router's cache (see worker.js) expires.
 * @param {string} slug
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function revokeBook(slug, log) {
  const books = await listAuthorizedBooks(log);
  const next = books.filter((book) => book.slug !== slug);
  await kvPutJson(KV_NAMESPACE_ID, INDEX_KEY, next, log, ACCOUNT_ID);
  return next;
}

/**
 * Allowlist entry for a book, from its parsed config.json — appSlug + title
 * (the same fields staticDeploy.js reads to publish) plus the optional
 * catalog details the landing page shows. Undefined when config.json has no
 * appSlug or title. Chapter count is the largest version's, since a
 * multi-version book publishes each version separately.
 * @param {object} config
 */
function catalogEntryFromConfig(config) {
  if (!config.appSlug || !config.title) {
    return undefined;
  }
  const entry = { slug: config.appSlug, title: config.title };
  if (Array.isArray(config.authors) && config.authors.length) {
    entry.authors = config.authors;
  }
  if (config.subject) {
    entry.subject = config.subject;
  }
  if (config.description) {
    entry.description = config.description;
  }
  const chapterCounts = Object.values(config.versions || {}).map((version) => (version.chapters || []).length);
  if (chapterCounts.length) {
    entry.chapters = Math.max(...chapterCounts);
  }
  const projectName = config.pagesProjectName || `book-${config.appSlug}`;
  if (SLUG_PATTERN.test(projectName)) {
    entry.host = `${projectName}.pages.dev`;
  }
  return entry;
}

/**
 * Re-copies catalog details (title, authors, subject, description, chapter
 * count) from books/*\/config.json onto every already-authorized book, so
 * landing-page edits made in config.json go live without revoking and
 * re-authorizing. Authorized slugs with no matching book folder are left
 * as-is.
 * @param {string} repoRoot - Absolute path to the monorepo root.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @returns {Promise<string[]>} Slugs that were refreshed.
 */
async function refreshCatalogDetails(repoRoot, log) {
  const candidates = new Map(discoverBookCandidates(repoRoot).map((candidate) => [candidate.slug, candidate]));
  const books = await listAuthorizedBooks(log);
  const refreshed = [];
  const next = books.map((book) => {
    const candidate = candidates.get(book.slug);
    if (!candidate) {
      return book;
    }
    refreshed.push(book.slug);
    return candidate.host ? candidate : { ...candidate, ...(book.host ? { host: book.host } : {}) };
  });
  await kvPutJson(KV_NAMESPACE_ID, INDEX_KEY, next, log, ACCOUNT_ID);
  return refreshed;
}

/**
 * Scans <repoRoot>/books/*\/config.json for candidate books to authorize —
 * each as a catalogEntryFromConfig entry.
 * Skips any folder without a valid config.json (a repo that hasn't been
 * scaffolded/cloned yet, or a stray folder).
 * @param {string} repoRoot - Absolute path to the monorepo root.
 */
function discoverBookCandidates(repoRoot) {
  const booksDir = path.join(repoRoot, "books");
  let entries;
  try {
    entries = fs.readdirSync(booksDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const configPath = path.join(booksDir, entry.name, "config.json");
    try {
      const entry = catalogEntryFromConfig(JSON.parse(fs.readFileSync(configPath, "utf8")));
      if (entry) {
        candidates.push(entry);
      }
    } catch {
      continue;
    }
  }
  return candidates;
}

module.exports = {
  SLUG_PATTERN,
  KV_NAMESPACE_ID,
  listAuthorizedBooks,
  authorizeBook,
  revokeBook,
  refreshCatalogDetails,
  discoverBookCandidates,
};
