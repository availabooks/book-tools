const fs = require("fs");
const path = require("path");

const { localChapterHtml } = require("./publish");
const { getTitle, splitAroundPost, joinAroundPost, replacePostBodyContent, TITLE_SPAN_MARKER } = require("./html");
const { writeLocalBookFeed, writeLocalToc } = require("./toc");
const { localDirFor } = require("./book");
const { refreshTemplate, refreshLocalChapterPage } = require("./download");

/**
 * Converts a chapter's markdown to HTML and splices it into the local mirror
 * page (local/<chapterBase>.html) produced by "Download from blog". Replaces
 * the inner HTML of the post-body div (keeping that div's own tag/attributes)
 * and the text inside the id='title' span, leaving the rest of the theme
 * chrome as-is. Also rebuilds the local "book" TOC feed and local toc.html
 * from every local chapter, so a preview reflects the current chapter set
 * even when only one chapter was previewed.
 *
 * If the book has no local mirror yet, it's bootstrapped automatically:
 * chapter 1's live page is downloaded first (creating the folder and
 * template.html, same as "Refresh template from chapter 1"), then the
 * requested chapter's own live page is downloaded too if it still isn't
 * there — no manual "Download Book" step required.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} chapterBase - Chapter id without extension, e.g. '1'.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function previewChapter(bookDir, config, chapterBase, log) {
  const html = await localChapterHtml(bookDir, chapterBase);
  const title = getTitle(html, chapterBase);
  const localDir = localDirFor(bookDir);
  const filePath = path.join(localDir, `${chapterBase}.html`);

  log("Updating...");
  log(`    Title: ${title}`);
  log(`     Path: ${filePath}`);

  if (!fs.existsSync(localDir)) {
    log(`  Local folder not found — downloading chapter 1 to set it up...`);
    await refreshTemplate(bookDir, config, log);
  }
  if (!fs.existsSync(filePath)) {
    log(`  Chapter ${chapterBase} not found locally — downloading its live page...`);
    await refreshLocalChapterPage(bookDir, config, chapterBase, log);
  }

  let contents;
  try {
    contents = fs.readFileSync(filePath, "utf8");
  } catch {
    log(`Error: '${filePath}' was not found. Confirm chapter ${chapterBase} is published live, then try again.`);
    return false;
  }

  const split = splitAroundPost(contents);
  if (!split) {
    log(`Error: Could not find the post-body div in '${filePath}'.`);
    return false;
  }
  contents = joinAroundPost(split.before, replacePostBodyContent(split.content, html), split.after);

  const titleMarkerIndex = contents.indexOf(TITLE_SPAN_MARKER);
  if (titleMarkerIndex === -1) {
    log(
      "Error: Could not find the title span in this local page. Run \"Download from blog\" again " +
        "after confirming chapter 1's Blogger post is labeled 'chapter'.",
    );
    return false;
  }
  const beforeTitle = contents.slice(0, titleMarkerIndex);
  const afterMarker = contents.slice(titleMarkerIndex + TITLE_SPAN_MARKER.length);
  const closingSpanIndex = afterMarker.indexOf("</span>");
  const afterTitle =
    closingSpanIndex === -1 ? afterMarker : afterMarker.slice(closingSpanIndex + "</span>".length);
  contents = `${beforeTitle}${TITLE_SPAN_MARKER}${title}</span>${afterTitle}`;

  fs.writeFileSync(filePath, contents, "utf8");
  await writeLocalBookFeed(bookDir, config);
  await writeLocalToc(bookDir, config, log, contents);
  log("Success.");
  return true;
}

module.exports = {
  previewChapter,
};
