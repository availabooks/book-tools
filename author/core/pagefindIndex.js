const path = require("path");
const { ensurePagefindBinary } = require("./pagefindBinary");

/**
 * Builds a Pagefind static-search index for one version's already-built site
 * (see staticSite.js's buildOneVersion — chapter pages, index.html, book.json
 * are all on disk by the time this runs) into <versionOutDir>/pagefind/. This
 * is the static/client-side replacement for Blogger's feed-API search
 * (MIGRATION_NOTES.md's "Add static search (Pagefind)" step) — the built
 * pagefind/ folder ships as part of the same Cloudflare Pages deploy as the
 * rest of versionOutDir (the publish workflow uploads it as a whole directory,
 * snapshot upload), and tools/system-files/dev/system.js's searchBook() loads
 * it client-side via a relative `./pagefind/pagefind.js` import.
 *
 * Only elements marked `data-pagefind-body` are indexed (see html.js's
 * markPagefindBody, applied to chapter pages' post-body div) — the built
 * page's template chrome (nav, tools) is DOM injected at runtime by
 * buildMenu() and so never appears in the static HTML Pagefind crawls
 * anyway, but marking the actual chapter content explicitly also keeps the
 * TOC/version-chooser pages (which carry no such marker) out of the index.
 *
 * Re-crawls the whole versionOutDir on every call rather than trying to
 * index incrementally — Pagefind has no incremental mode, and a directory
 * crawl is cheap relative to the rest of a book's build.
 * @param {string} versionOutDir - Absolute path to this version's built site.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @returns {Promise<number>} Number of pages indexed.
 */
async function buildPagefindIndex(versionOutDir, log) {
  await ensurePagefindBinary(log);
  const pagefind = await import("pagefind");
  try {
    const { index, errors: createErrors } = await pagefind.createIndex({});
    if (createErrors && createErrors.length > 0) {
      throw new Error(`Pagefind createIndex failed: ${createErrors.join("; ")}`);
    }
    const { page_count: pageCount, errors: indexErrors } = await index.addDirectory({ path: versionOutDir });
    if (indexErrors && indexErrors.length > 0) {
      throw new Error(`Pagefind addDirectory failed: ${indexErrors.join("; ")}`);
    }
    const { errors: writeErrors } = await index.writeFiles({ outputPath: path.join(versionOutDir, "pagefind") });
    if (writeErrors && writeErrors.length > 0) {
      throw new Error(`Pagefind writeFiles failed: ${writeErrors.join("; ")}`);
    }
    await index.deleteIndex();
    log(`  Built search index (${pageCount} page(s)) into pagefind/`);
    return pageCount;
  } finally {
    await pagefind.close();
  }
}

module.exports = { buildPagefindIndex };
