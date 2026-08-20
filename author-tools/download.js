const fs = require("fs");
const path = require("path");

const { splitAroundPost, joinAroundPost, TITLE_SPAN_MARKER } = require("./html");

/**
 * Fetches url as text and saves it to <bookDir>/local/<basename-of-url-path>.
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
  const localDir = path.join(bookDir, "local");
  fs.mkdirSync(localDir, { recursive: true });
  fs.writeFileSync(path.join(localDir, filename), page, "utf8");
  return page;
}

/**
 * Resolves the live page URL for a chapter, found by its Blogger labels.
 * Filters on both the chapter number and the 'chapter' label together —
 * a book can have more than one post labeled with just the chapter number
 * (e.g. an assessment post reuses '1' alongside 'assessment'), so the
 * chapter-number label alone is ambiguous. Returns null when no post
 * carries both labels.
 * @param {object} config - Parsed config.json.
 * @param {string} chapter - Chapter number label, e.g. '1'.
 */
async function resolveChapterUrl(config, chapter) {
  const labelUrl = `http://${config.blogUrl}/feeds/posts/default/-/${chapter}/chapter?alt=json&max-results=1`;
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
 * Refreshes every local chapter page's template chrome from chapter 1's
 * current live page. Every chapter page on the blog shares the same site
 * template (nav, sidebar, footer, etc.) around a different post — only the
 * part between the <!--postBegin-->/<!--postEnd--> markers is chapter-
 * specific. Saves the chrome alone as local/template.html (with an empty gap
 * between the markers) and re-stamps that same chrome onto every other local
 * chapter page, leaving each page's own post content untouched.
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

  const localDir = path.join(bookDir, "local");
  fs.mkdirSync(localDir, { recursive: true });
  fs.writeFileSync(path.join(localDir, "template.html"), joinAroundPost(before, "", after), "utf8");

  const names = fs.readdirSync(localDir);
  for (const name of names) {
    if (!/^\d+\.html$/i.test(name)) {
      continue;
    }
    const filePath = path.join(localDir, name);
    const existingSplit = splitAroundPost(fs.readFileSync(filePath, "utf8"));
    if (!existingSplit) {
      continue;
    }
    fs.writeFileSync(filePath, joinAroundPost(before, existingSplit.content, after), "utf8");
  }
}

module.exports = {
  refreshTemplate,
};
