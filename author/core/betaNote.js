// The "Beta" note on a book's beta (ci-build --beta, run by the book repo's
// beta workflow; see ciWorkflow.js). It sits at the top of every page's
// content, below the fixed header, says this is an early edition, and links
// to the published book when availabooks.org lists it. It's written into the
// pages at build time, so it needs no system-file change and works without
// JavaScript; search (pagefind) skips it.

const fs = require("fs");
const path = require("path");

const CATALOG_URL = "https://availabooks.org/catalog.json";

const STYLE = `<style>
.beta-note{display:flex;flex-wrap:wrap;align-items:baseline;gap:.25rem .6rem;margin:0 0 1.5rem;padding:.55rem .85rem;border:1px solid var(--border,#d0d7de);border-radius:.6rem;background:var(--accent-soft,#eef2f7);color:var(--accent-strong,#1f2d3d);font-size:.9em;line-height:1.45}
.beta-note-label{font-weight:700;letter-spacing:.06em;text-transform:uppercase;font-size:.8em}
.beta-note a{color:inherit;font-weight:600}
@media print{.beta-note{display:none}}
</style>`;

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/**
 * The note itself.
 * @param {string | null} liveUrl - The published book, or null when it isn't on availabooks.org.
 */
function betaNoteHtml(liveUrl) {
  const live = liveUrl
    ? ` <a href="${escapeHtml(liveUrl)}">Read the published edition</a>`
    : "";
  return (
    `<aside class="beta-note" role="note" data-pagefind-ignore="all">` +
    `<span class="beta-note-label">Beta</span>` +
    `<span>An early edition of this book, where changes appear before they're published. It may change or have rough edges.${live}</span>` +
    `</aside>`
  );
}

/**
 * One page with the note: its style in <head>, the note first in the
 * content (div.post-body), or first in <body> on a page without one.
 * @param {string} html - A built page.
 * @param {string | null} liveUrl
 * @returns {string} The page, unchanged when it has no <body> or already has the note.
 */
function addBetaNote(html, liveUrl) {
  if (html.includes('class="beta-note"')) return html;
  const note = betaNoteHtml(liveUrl);
  const content = /<div class="post-body[^"]*"[^>]*>/.exec(html);
  const body = /<body[^>]*>/.exec(html);
  const anchor = content || body;
  if (!anchor) return html;
  const at = anchor.index + anchor[0].length;
  let page = html.slice(0, at) + note + html.slice(at);
  page = page.includes("</head>") ? page.replace("</head>", `${STYLE}\n</head>`) : STYLE + page;
  return page;
}

/**
 * Adds the note to every page of a built site (not pagefind's files).
 * @param {string} outDir - The built site.
 * @param {string | null} liveUrl
 * @returns {number} How many pages got it.
 */
function addBetaNotes(outDir, liveUrl) {
  let count = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "pagefind" && entry.name !== "audio") walk(full);
      } else if (entry.name.endsWith(".html")) {
        const html = fs.readFileSync(full, "utf8");
        const page = addBetaNote(html, liveUrl);
        if (page !== html) {
          fs.writeFileSync(full, page, "utf8");
          count += 1;
        }
      }
    }
  };
  walk(outDir);
  return count;
}

/**
 * The book's address on availabooks.org, or null when the site doesn't list
 * it (or can't be reached: the beta is still built, just without the link).
 * @param {string} slug - config.json's appSlug.
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<string | null>}
 */
async function liveUrlFor(slug, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(CATALOG_URL, { cache: "no-store" });
    if (!response.ok) return null;
    const { books } = await response.json();
    const book = (books || []).find((entry) => entry.slug === slug);
    return book ? book.url || `https://availabooks.org/${slug}/` : null;
  } catch (error) {
    return null;
  }
}

module.exports = { betaNoteHtml, addBetaNote, addBetaNotes, liveUrlFor, CATALOG_URL };
