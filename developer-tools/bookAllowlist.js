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
// { slug, title } — simpler than one key per book, and small enough (a few
// dozen books at most) that the router can read it in one KV get per
// request.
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
 * Adds (or updates the title of) a book in the allowlist, making
 * availabooks.com/<slug>/ route to book-<slug>.pages.dev.
 * @param {string} slug
 * @param {string} title
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function authorizeBook(slug, title, log) {
  if (!SLUG_PATTERN.test(slug)) {
    throw new Error(`Invalid book slug '${slug}' — use only lowercase letters, digits, and hyphens.`);
  }
  const books = await listAuthorizedBooks(log);
  const next = books.filter((book) => book.slug !== slug);
  next.push({ slug, title });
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
 * Scans <repoRoot>/books/*\/config.json for candidate books to authorize —
 * each's appSlug + title, the same fields staticDeploy.js reads to publish.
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
      const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
      if (config.appSlug && config.title) {
        candidates.push({ slug: config.appSlug, title: config.title });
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
  discoverBookCandidates,
};
