const fs = require("fs");
const path = require("path");

const { listChapters, versionNames } = require("./book");
const { localChapterHtml } = require("./markdown");
const {
  getTitle,
  splitAroundPost,
  joinAroundPost,
  replacePostBodyContent,
  setTitleSpanText,
  sectionsFromChapterHtml,
  removeDivsWithAnyClass,
  chapterNumberFromFilename,
  rewriteBookLinks,
} = require("./html");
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
 *
 * Delegates to buildVersionedStaticSite when config.json declares a
 * "versions" object — see that function for the versioned layout.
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
  if (versionNames(config).length > 0) {
    return buildVersionedStaticSite(bookDir, config, outDir, log, chapterBases);
  }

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

/**
 * The source chapter base (e.g. "01-welcome", for chapters/01-welcome.md) for
 * a version chapter's id (e.g. "welcome") — matched by suffix, since a
 * version's chapters are declared by id in config.json while source files
 * keep their own numeric-prefixed names.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} chapterId - A version chapter's id, from config.json.
 */
function sourceBaseForChapterId(bookDir, chapterId) {
  const bases = listChapters(bookDir);
  const match = bases.find((base) => base === chapterId) || bases.find((base) => base.endsWith(chapterId));
  if (!match) {
    throw new Error(`No chapter file in ${bookDir}'s chapters/ folder ends with id '${chapterId}'.`);
  }
  return match;
}

/**
 * Builds one version's static site into versionOutDir: its chapter pages (at
 * the filenames config.json declares for this version, not the source
 * chapter's own base name), toc.html + index.html, book.js, and
 * assessments/*.json. Chapter HTML is post-processed for this version: divs
 * belonging to a sibling version are stripped (removeDivsWithAnyClass), and
 * class="book-link" anchors are rewritten to point at this version's chapter
 * filenames (rewriteBookLinks) — see html.js for both.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} templateHtml - Canonical page template (BOOK_TITLE already substituted).
 * @param {string} versionOutDir - Absolute path to write this version's site into.
 * @param {string} versionName - This version's key in config.json's "versions" object.
 * @param {string[]} allVersionNames - Every declared version's key, for div stripping.
 * @param {string[] | undefined} chapterBases - Source chapter bases to (re)build, or
 *   undefined to build every chapter this version declares.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function buildOneVersion(bookDir, config, templateHtml, versionOutDir, versionName, allVersionNames, chapterBases, log) {
  const chapterLabel = config.chapterLabel || "Chapter";
  const versionChapters = config.versions[versionName].chapters || [];
  const otherVersionNames = allVersionNames.filter((name) => name !== versionName);
  const logPrefix = allVersionNames.length > 1 ? `${versionName}/` : "";

  fs.mkdirSync(versionOutDir, { recursive: true });

  const built = [];
  for (const [index, chapter] of versionChapters.entries()) {
    const base = sourceBaseForChapterId(bookDir, chapter.id);
    const rawHtml = await localChapterHtml(bookDir, base, index + 1);
    const stripped = removeDivsWithAnyClass(rawHtml, otherVersionNames);
    const html = rewriteBookLinks(stripped, chapterLabel, versionChapters);
    built.push({ chapter, base, html });
  }

  let writtenCount = 0;
  for (const { chapter, base, html } of built) {
    if (chapterBases && !chapterBases.includes(base)) {
      continue;
    }
    const page = chapterPageHtml(templateHtml, html, chapter.title);
    fs.writeFileSync(path.join(versionOutDir, chapter.filename), page, "utf8");
    log(`  Wrote ${logPrefix}${chapter.filename}`);
    writtenCount += 1;
  }

  const tocChapters = built.map(({ chapter, html }) => ({
    label: `${chapterLabel} ${chapterNumberFromFilename(chapter.filename)}`,
    id: chapter.id,
    href: chapter.filename,
    text: chapter.title,
    sections: sectionsFromChapterHtml(html),
  }));
  const tocHtml = buildTocHtml(config, tocChapters);
  const tocPage = tocPageHtml(templateHtml, tocHtml, config.title || "Table of Contents");
  fs.writeFileSync(path.join(versionOutDir, "toc.html"), tocPage, "utf8");
  log(`  Wrote ${logPrefix}toc.html`);
  fs.writeFileSync(path.join(versionOutDir, "index.html"), tocPage, "utf8");
  log(`  Wrote ${logPrefix}index.html`);

  fs.writeFileSync(path.join(versionOutDir, "book.js"), buildBookFeedJs(config, tocChapters), "utf8");
  log(`  Wrote ${logPrefix}book.js`);

  const { fileCount: assessmentCount } = await buildAssessmentFiles(bookDir, versionOutDir, log);

  return { chapterCount: writtenCount, assessmentCount };
}

/**
 * Builds every version config.json declares into outDir. With exactly one
 * version, it's written flat into outDir (published at the book's bare
 * appSlug); with more than one, each version gets its own outDir/<versionName>
 * subfolder (published at appSlug/<versionName>) plus a simple version-chooser
 * index.html at outDir's root, since deploying outDir as-is otherwise leaves
 * the bare appSlug URL with nothing to serve.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} outDir - Absolute path to write the built site into.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {string[]} [chapterBases] - Source chapter bases to (re)build, from a
 *   picker selection. Applies across every version being built.
 */
async function buildVersionedStaticSite(bookDir, config, outDir, log, chapterBases) {
  const rawTemplate = fs.readFileSync(TEMPLATE_PATH, "utf8");
  const templateHtml = rawTemplate.replace("{{BOOK_TITLE}}", config.title || "Availabooks");
  const allVersionNames = versionNames(config);
  const flat = allVersionNames.length === 1;
  fs.mkdirSync(outDir, { recursive: true });

  let chapterCount = 0;
  let assessmentCount = 0;
  for (const versionName of allVersionNames) {
    const versionOutDir = flat ? outDir : path.join(outDir, versionName);
    const result = await buildOneVersion(
      bookDir, config, templateHtml, versionOutDir, versionName, allVersionNames, chapterBases, log,
    );
    chapterCount += result.chapterCount;
    assessmentCount += result.assessmentCount;
  }

  if (!flat) {
    const links = allVersionNames
      .map((name) => `<div class="book-chapter"><a href="${name}/toc.html">${name}</a></div>`)
      .join("\n");
    const chooserHtml = `<div class="book-title">${config.title || ""}</div>\n<div class="book-toc"><div class="book-chapters">\n${links}\n</div></div>`;
    const chooserPage = tocPageHtml(templateHtml, chooserHtml, config.title || "Choose a version");
    fs.writeFileSync(path.join(outDir, "index.html"), chooserPage, "utf8");
    log("  Wrote index.html (version chooser)");
  }

  return { chapterCount, assessmentCount, outDir };
}

module.exports = {
  chapterPageHtml,
  tocPageHtml,
  buildStaticSite,
};
