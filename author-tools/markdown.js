const fs = require("fs");
const path = require("path");
const yaml = require("js-yaml");

const { convertMarkdownToHtml } = require("./pandoc");
const { runPreProcess } = require("./html");

/**
 * Pulls "_$_"-prefixed pre-process params out of a chapter's YAML frontmatter.
 * Mirrors tools/utils.py's getPreProcessArgs, including its lenient split-on-"---".
 * @param {string} fileContents - Full markdown file contents.
 */
function getPreProcessArgs(fileContents) {
  if (fileContents.trim().slice(0, 3) !== "---") {
    return {};
  }
  const parts = fileContents.split("---");
  const parsed = yaml.load(parts[1] || "") || {};
  const preProcessArgs = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key.slice(0, 3) === "_$_") {
      preProcessArgs[key.slice(3)] = value;
    }
  }
  return preProcessArgs;
}

/**
 * Converts a chapter's markdown to HTML and prepends any "import" module divs
 * declared in its frontmatter. Mirrors tools/utils.py's processDocument.
 * @param {string} fileContents - Full markdown file contents.
 * @param {string} chapterBase - Chapter id without extension, e.g. '1'.
 * @param {number} [chapterNumber] - Numeric heading offset for pandoc's -N
 *   (see pandoc.js's convertMarkdownToHtml). Defaults to Number(chapterBase),
 *   which only works when chapterBase is itself a plain number (e.g. '1' for
 *   1.md) — books whose chapter files are named descriptively (e.g.
 *   '01-welcome.md') must pass this explicitly (see staticSite.js's
 *   versioned build, which uses the chapter's position within its version).
 */
async function processDocument(fileContents, chapterBase, chapterNumber = Number(chapterBase)) {
  const preProcessArgs = getPreProcessArgs(fileContents);
  let output = await convertMarkdownToHtml(fileContents, chapterNumber);
  if (preProcessArgs.import) {
    const importHtml = String(preProcessArgs.import)
      .split(",")
      .map((oneImport) => `<div class="module">${oneImport.trim()}</div>`);
    output = `${importHtml.join("\n")}\n${output}`;
  }
  return output;
}

/**
 * Converts a local markdown chapter to HTML without AI-conversation
 * preprocessing. Used where only the title/headings matter (TOC generation).
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} chapterBase - Chapter id without extension, e.g. '1'.
 * @param {number} [chapterNumber] - See processDocument.
 */
async function localChapterSourceHtml(bookDir, chapterBase, chapterNumber) {
  const fileContents = fs.readFileSync(
    path.join(bookDir, "chapters", `${chapterBase}.md`),
    "utf8",
  );
  return processDocument(fileContents, chapterBase, chapterNumber);
}

/**
 * Converts a local markdown chapter to HTML the same way a published post
 * would render, including the ai-conversation preprocessing pass. Pure (no
 * vscode dependency) so it's usable from both the vscode-aware publish path
 * and the static-site build path.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} chapterBase - Chapter id without extension, e.g. '1'.
 * @param {number} [chapterNumber] - See processDocument.
 */
async function localChapterHtml(bookDir, chapterBase, chapterNumber) {
  return runPreProcess(await localChapterSourceHtml(bookDir, chapterBase, chapterNumber));
}

module.exports = {
  getPreProcessArgs,
  processDocument,
  localChapterSourceHtml,
  localChapterHtml,
};
