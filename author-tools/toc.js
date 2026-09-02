const { listChapters } = require("./book");
const { localChapterSourceHtml } = require("./markdown");
const { chapterTitleForToc, sectionsFromChapterHtml } = require("./html");

/**
 * Builds the toc post HTML (visible book title, author and chapter list).
 * @param {object} bookInfo - Parsed config.json.
 * @param {object[]} chapters - TOC chapter objects with label, id, text, sections,
 *   and optionally href (the chapter's page filename, when it differs from
 *   the classic `${id}.html` convention — see the versioned build in staticSite.js).
 */
function buildTocHtml(bookInfo, chapters) {
  const authors = bookInfo.authors || [];
  const authorLine = authors.join(" and ");
  const lines = [
    `<div class="book-title">${bookInfo.title || ""}</div>`,
    `<div class="book-author">${authorLine}</div>`,
    '<div class="book-toc">',
    '<div class="book-chapters">',
  ];
  for (const chapter of chapters) {
    lines.push(
      `<div class="book-chapter">${chapter.label}: ` +
        `<a href="${chapter.href || `${chapter.id}.html`}">${chapter.text}</a></div>`,
    );
  }
  lines.push("</div></div>");
  return lines.join("\n");
}

/**
 * Builds the pure-JSON content for the book post (bookInfo + chapters TOC data).
 * @param {object} bookInfo - Parsed config.json.
 * @param {object[]} chapters - TOC chapter objects with label, id, text, sections.
 */
function buildBookJson(bookInfo, chapters) {
  const withChapters = { ...bookInfo, chapters };
  return JSON.stringify(withChapters, null, 2);
}

/**
 * Builds the JSONP-shaped static book feed: a plain `initialize(...)` call
 * wrapping bookJson in the shape tools/system-files/dev/system.js's loadBook() expects.
 * Used by staticSite.js's buildStaticSite (Cloudflare Pages build).
 * @param {object} bookInfo - Parsed config.json.
 * @param {object[]} chapters - TOC chapter objects with label, id, text, sections.
 */
function buildBookFeedJs(bookInfo, chapters) {
  const bookJson = buildBookJson(bookInfo, chapters);
  const feed = { feed: { entry: [{ content: { $t: bookJson } }] } };
  return `initialize(${JSON.stringify(feed, null, 2)});\n`;
}

/**
 * Builds the TOC chapter list (label, id, title, sections) from local chapter
 * markdown, in chapter order.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 */
async function buildChaptersFromLocal(bookDir, config) {
  const chapterLabel = config.chapterLabel || "Chapter";
  const chapterBases = listChapters(bookDir);
  const chapters = [];
  for (const base of chapterBases) {
    const html = await localChapterSourceHtml(bookDir, base);
    chapters.push({
      label: `${chapterLabel} ${base}`,
      id: base,
      text: chapterTitleForToc(html, base),
      sections: sectionsFromChapterHtml(html),
    });
  }
  return chapters;
}

module.exports = {
  buildTocHtml,
  buildBookJson,
  buildBookFeedJs,
  buildChaptersFromLocal,
};
