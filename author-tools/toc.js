/**
 * Builds the toc post HTML (visible book title, author and chapter list).
 * @param {object} bookInfo - Parsed config.json.
 * @param {object[]} chapters - TOC chapter objects with label, id, text, sections,
 *   and optionally href (the chapter's page filename, when it differs from
 *   the classic `${id}.html` convention — see the versioned build in staticSite.js).
 * @param {(text: string) => void} [log] - Output sink for progress lines
 *   (see extension.js/outputChannel.js) — optional, so this can still be
 *   called without one (e.g. from a test).
 */
function buildTocHtml(bookInfo, chapters, log) {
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

module.exports = {
  buildTocHtml,
  buildBookJson,
};
