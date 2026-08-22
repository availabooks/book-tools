const fs = require("fs");
const path = require("path");

const { splitAroundPost, joinAroundPost, TITLE_SPAN_MARKER, getTitleSpanText, setTitleSpanText } = require("./html");
const { localDirFor } = require("./book");

/**
 * Fetches url as text and saves it to the book's local-preview folder
 * (see localDirFor), named after the basename of url's path.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} url - Absolute URL of the page to mirror.
 */
async function saveOnePage(bookDir, url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Fetching ${url} failed: ${response.status} ${response.statusText}`);
  }
  const page = await response.text();
  const filename = path.basename(new URL(url).pathname);
  const localDir = localDirFor(bookDir);
  fs.mkdirSync(localDir, { recursive: true });
  fs.writeFileSync(path.join(localDir, filename), page, "utf8");
  return page;
}

/**
 * Resolves the live page URL for a labeled Blogger post. Optionally filters
 * on a second label too — a book can have more than one post reusing a bare
 * chapter-number label (e.g. an assessment post reuses '1' alongside
 * 'assessment'), so the chapter-number label alone is ambiguous. Returns
 * null when no post carries the required label(s).
 * @param {object} config - Parsed config.json.
 * @param {string} label - Primary Blogger label, e.g. '1' or 'toc'.
 * @param {string} [extraLabel] - A second label the post must also carry, e.g. 'chapter'.
 */
async function resolvePostUrl(config, label, extraLabel) {
  const labelPath = extraLabel ? `${label}/${extraLabel}` : label;
  const labelUrl = `http://${config.blogUrl}/feeds/posts/default/-/${labelPath}?alt=json&max-results=1`;
  const response = await fetch(labelUrl);
  if (!response.ok) {
    throw new Error(`Fetching ${labelUrl} failed: ${response.status} ${response.statusText}`);
  }
  const body = await response.json();
  const entries = (body.feed && body.feed.entry) || [];
  if (entries.length === 0) {
    return null;
  }
  const altLink = entries[0].link.find((link) => link.rel === "alternate");
  return altLink ? altLink.href : null;
}

/**
 * Resolves the live page URL for a chapter (see resolvePostUrl) — requires
 * both the chapter number and the 'chapter' label together.
 * @param {object} config - Parsed config.json.
 * @param {string} chapter - Chapter number label, e.g. '1'.
 */
async function resolveChapterUrl(config, chapter) {
  return resolvePostUrl(config, chapter, "chapter");
}

/**
 * Refreshes every local chapter page's (and local/toc.html's) template
 * chrome from chapter 1's current live page. Every page on the blog —
 * chapters and the TOC alike — shares the same site template (nav, sidebar,
 * footer, etc.) around a different post; only the part between the
 * <!--postBegin-->/<!--postEnd--> markers is page-specific. Saves the chrome
 * alone as local/template.html (with an empty gap between the markers) and
 * re-stamps that same chrome onto every other local chapter page and the
 * local TOC, leaving each page's own post content untouched.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function refreshTemplate(bookDir, config, log) {
  const chapterUrl = await resolveChapterUrl(config, "1");
  if (!chapterUrl) {
    log("Could not find chapter 1 — template not refreshed.");
    return;
  }
  const chapterHtml = await saveOnePage(bookDir, chapterUrl);
  const split = splitAroundPost(chapterHtml);
  if (!split) {
    log("Could not find the post-body div in chapter 1 — template not refreshed.");
    return;
  }
  const { before, after } = split;
  if (!before.includes(TITLE_SPAN_MARKER) && !after.includes(TITLE_SPAN_MARKER)) {
    log(
      "Chapter 1's live page is missing the theme's title heading — template not refreshed. " +
        "This usually means chapter 1's Blogger post isn't labeled 'chapter' (check its labels).",
    );
    return;
  }

  const localDir = localDirFor(bookDir);
  fs.mkdirSync(localDir, { recursive: true });
  fs.writeFileSync(path.join(localDir, "template.html"), joinAroundPost(before, "", after), "utf8");

  const names = fs.readdirSync(localDir);
  for (const name of names) {
    if (!/^\d+\.html$/i.test(name) && name.toLowerCase() !== "toc.html") {
      continue;
    }
    const filePath = path.join(localDir, name);
    const existingContents = fs.readFileSync(filePath, "utf8");
    const existingSplit = splitAroundPost(existingContents);
    if (!existingSplit) {
      continue;
    }
    // The refreshed chrome carries chapter 1's own title span; every other
    // page keeps its own title instead of being overwritten by chapter 1's.
    const existingTitle = getTitleSpanText(existingContents);
    const refreshedPage = joinAroundPost(before, existingSplit.content, after);
    const page = existingTitle === null ? refreshedPage : setTitleSpanText(refreshedPage, existingTitle);
    fs.writeFileSync(filePath, page, "utf8");
  }
}

/**
 * Re-fetches one chapter's current live page and overwrites its local mirror
 * (see localDirFor), so the local copy stays in sync right after that
 * chapter gets republished. Logs whether the page actually changed.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} chapterBase - Chapter id without extension, e.g. '1'.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function refreshLocalChapterPage(bookDir, config, chapterBase, log) {
  const chapterUrl = await resolveChapterUrl(config, chapterBase);
  if (!chapterUrl) {
    log(`  Could not find chapter ${chapterBase}'s live page — local mirror not refreshed.`);
    return;
  }

  const filePath = path.join(localDirFor(bookDir), `${chapterBase}.html`);
  let existing;
  try {
    existing = fs.readFileSync(filePath, "utf8");
  } catch {
    existing = null;
  }

  const page = await saveOnePage(bookDir, chapterUrl);
  log(page === existing ? `  Local mirror for chapter ${chapterBase} already up to date.` : `  Updated local mirror for chapter ${chapterBase}.`);
}

module.exports = {
  refreshTemplate,
  refreshLocalChapterPage,
};
