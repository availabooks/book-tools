const fs = require("fs");
const path = require("path");

const { localChapterHtml } = require("./publish");
const { getTitle } = require("./html");

/**
 * Converts a chapter's markdown to HTML and splices it into the local mirror
 * page (local/<chapterBase>.html) downloaded by "Download Book". Replaces
 * the content between the <!--postBegin-->/<!--postEnd--> markers and the
 * text inside the id='title' span, leaving the rest of the theme chrome as-is.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} chapterBase - Chapter id without extension, e.g. '1'.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function previewChapter(bookDir, chapterBase, log) {
  const html = await localChapterHtml(bookDir, chapterBase);
  const title = getTitle(html, chapterBase);
  const filePath = path.join(bookDir, "local", `${chapterBase}.html`);

  log("Updating...");
  log(`    Title: ${title}`);
  log(`     Path: ${filePath}`);

  let contents;
  try {
    contents = fs.readFileSync(filePath, "utf8");
  } catch {
    log(`Error: '${filePath}' was not found. Run "Download Book" first.`);
    return false;
  }

  const bodyParts = contents.replace("<!--postEnd-->", "<!--postBegin-->").split("<!--postBegin-->");
  if (bodyParts.length < 3) {
    log(`Error: Could not find <!--postBegin-->/<!--postEnd--> markers in '${filePath}'.`);
    return false;
  }
  contents = `${bodyParts[0]}<!--postBegin-->${html}<!--postEnd-->${bodyParts[2]}`;

  const titleMarker = "id='title'>";
  const titleMarkerIndex = contents.indexOf(titleMarker);
  if (titleMarkerIndex === -1) {
    log("Error: Could not find title span in HTML template.");
    return false;
  }
  const beforeTitle = contents.slice(0, titleMarkerIndex);
  const afterMarker = contents.slice(titleMarkerIndex + titleMarker.length);
  const closingSpanIndex = afterMarker.indexOf("</span>");
  const afterTitle =
    closingSpanIndex === -1 ? afterMarker : afterMarker.slice(closingSpanIndex + "</span>".length);
  contents = `${beforeTitle}${titleMarker}${title}</span>${afterTitle}`;

  fs.writeFileSync(filePath, contents, "utf8");
  log("Success.");
  return true;
}

module.exports = {
  previewChapter,
};
