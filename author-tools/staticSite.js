const fs = require("fs");
const path = require("path");

const { listChapters } = require("./book");
const { localChapterHtml } = require("./markdown");
const { getTitle, splitAroundPost, joinAroundPost, replacePostBodyContent, setTitleSpanText } = require("./html");
const { buildChaptersFromLocal, buildTocHtml, buildBookFeedJs } = require("./toc");
const { buildAssessmentFiles } = require("./staticAssessments");

const TEMPLATE_PATH = path.join(__dirname, "staticSiteTemplate.html");

/**
 * Splices bodyHtml into templateHtml's post-body div and sets its title
 * span, the same way preview.js splices a chapter into a downloaded Blogger
 * mirror page — except templateHtml here is the checked-in canonical
 * template (see staticSiteTemplate.html), not a page fetched from Blogger.
 * @param {string} templateHtml - Canonical page template.
 * @param {string} bodyHtml - Replacement content for the post-body div.
 * @param {string} title - Text for the page's id='title' span.
 */
function splicePage(templateHtml, bodyHtml, title) {
  const split = splitAroundPost(templateHtml);
  if (!split) {
    throw new Error("Could not find the post-body div in staticSiteTemplate.html.");
  }
  const spliced = joinAroundPost(split.before, replacePostBodyContent(split.content, bodyHtml), split.after);
  return setTitleSpanText(spliced, title);
}

/**
 * Builds one chapter's full static page.
 * @param {string} templateHtml - Canonical page template.
 * @param {string} chapterHtml - Chapter HTML (from localChapterHtml).
 * @param {string} title - Chapter title (from html.js's getTitle).
 */
function chapterPageHtml(templateHtml, chapterHtml, title) {
  return splicePage(templateHtml, chapterHtml, title);
}

/**
 * Builds the book's static table-of-contents page.
 * @param {string} templateHtml - Canonical page template.
 * @param {string} tocHtml - TOC HTML (from toc.js's buildTocHtml).
 * @param {string} title - Page title, typically the book's title.
 */
function tocPageHtml(templateHtml, tocHtml, title) {
  return splicePage(templateHtml, tocHtml, title);
}

/**
 * Builds a book's full static site (chapter pages, toc.html + a copy at
 * index.html, book.js, assessments/*.json) into outDir, ready to deploy
 * as-is to Cloudflare Pages. Reuses the same
 * markdown->HTML conversion the Blogger publish path uses (localChapterHtml,
 * buildChaptersFromLocal, buildTocHtml) so generated output matches what a
 * Blogger publish would produce, just wrapped in staticSiteTemplate.html
 * instead of spliced into a page downloaded from Blogger.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} outDir - Absolute path to write the built site into.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {string[]} [chapterBases] - Chapter ids to (re)build, e.g. from a
 *   picker selection. Defaults to every chapter in the book. toc.html/book.js
 *   are always rebuilt from the full chapter list regardless, since they
 *   describe the whole book and are cheap (no network calls) to regenerate.
 */
async function buildStaticSite(bookDir, config, outDir, log, chapterBases) {
  const rawTemplate = fs.readFileSync(TEMPLATE_PATH, "utf8");
  const templateHtml = rawTemplate.replace("{{BOOK_TITLE}}", config.title || "Availabooks");
  fs.mkdirSync(outDir, { recursive: true });

  const basesToBuild = chapterBases || listChapters(bookDir);
  for (const base of basesToBuild) {
    const html = await localChapterHtml(bookDir, base);
    const title = getTitle(html, base);
    const page = chapterPageHtml(templateHtml, html, title);
    fs.writeFileSync(path.join(outDir, `${base}.html`), page, "utf8");
    log(`  Wrote ${base}.html`);
  }

  const chapters = await buildChaptersFromLocal(bookDir, config);
  const tocHtml = buildTocHtml(config, chapters);
  const tocPage = tocPageHtml(templateHtml, tocHtml, config.title || "Table of Contents");
  fs.writeFileSync(path.join(outDir, "toc.html"), tocPage, "utf8");
  log("  Wrote toc.html");
  // Also served as the site root — visiting the bare domain shows the TOC.
  // Kept as toc.html too since tools/api/system.js has two hardcoded
  // href='toc.html' links (buildMenu()'s book-title link, and showSection()'s
  // "before chapter 1" back-link) that would otherwise 404.
  fs.writeFileSync(path.join(outDir, "index.html"), tocPage, "utf8");
  log("  Wrote index.html");

  fs.writeFileSync(path.join(outDir, "book.js"), buildBookFeedJs(config, chapters), "utf8");
  log("  Wrote book.js");

  const { fileCount: assessmentCount } = await buildAssessmentFiles(bookDir, outDir, log);

  return { chapterCount: basesToBuild.length, assessmentCount, outDir };
}

module.exports = {
  chapterPageHtml,
  tocPageHtml,
  buildStaticSite,
};
