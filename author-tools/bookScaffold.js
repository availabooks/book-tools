const fs = require("fs");
const path = require("path");

// Same shape as staticDeploy.js's PROJECT_NAME_PATTERN — this slug doubles
// as config.json's appSlug and feeds the default pagesProjectName.
const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

// The org's single Cloudflare account id — identical today across every
// existing book's config.json (see books/js and books/sql).
const DEFAULT_CLOUDFLARE_ACCOUNT_ID = "0bfdb544606ce71a8c67be03fabd48ee";

const PLACEHOLDER_CHAPTER = "# Chapter 1\n\nStart writing here.\n";

/**
 * Writes a brand-new book's config.json + chapters/1.md into an empty
 * (or at least book-less) folder. Throws if config.json already exists —
 * never scaffolds over an existing book.
 *
 * No "versions" key: book.js's chapterTitleForBase and staticSite.js both
 * fall back to a chapter's bare filename when a book has no declared
 * versions, so the book builds as a flat single-version site immediately.
 * chapterLabel and system are left unset too, since both already default
 * sensibly ("Chapter", "dev").
 * @param {string} bookDir - Absolute path to the (already cloned, empty) book folder.
 * @param {{ title: string, slug: string, authorName: string }} options
 */
function scaffoldBook(bookDir, { title, slug, authorName }) {
  const configPath = path.join(bookDir, "config.json");
  if (fs.existsSync(configPath)) {
    throw new Error(`${configPath} already exists — this folder is already a book.`);
  }
  if (!SLUG_PATTERN.test(slug)) {
    throw new Error(
      `Invalid book slug '${slug}' — use only lowercase letters, digits, and hyphens (not leading/trailing).`,
    );
  }

  const config = {
    title,
    authors: [authorName],
    appSlug: slug,
    pagesProjectName: `book-${slug}`,
    cloudflareAccountId: DEFAULT_CLOUDFLARE_ACCOUNT_ID,
  };
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8");

  const chaptersDir = path.join(bookDir, "chapters");
  fs.mkdirSync(chaptersDir, { recursive: true });
  fs.writeFileSync(path.join(chaptersDir, "1.md"), PLACEHOLDER_CHAPTER, "utf8");
}

module.exports = {
  SLUG_PATTERN,
  scaffoldBook,
};
