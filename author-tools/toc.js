const { listChapters } = require("./book");
const { localChapterSourceHtml } = require("./markdown");
const { chapterTitleForToc, sectionsFromChapterHtml } = require("./html");
const { getIdsFromFeed } = require("./blogger");
const { postToPublishApi } = require("./deployment");

/**
 * Builds the toc post HTML (visible book title, author and chapter list).
 * @param {object} bookInfo - Parsed config.json.
 * @param {object[]} chapters - TOC chapter objects with label, id, text, sections.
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
      `<div class="book-chapter">${chapter.label}:` +
        `<a href="${chapter.id}.html">${chapter.text}</a></div>`,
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
 * Rebuilds the blog TOC from local chapter markdown and publishes the toc post.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} deploymentId - Apps Script deployment id.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function updateToc(bookDir, config, deploymentId, log) {
  log("\nUpdating table of contents...");
  const chapterLabel = config.chapterLabel || "Chapter";

  const chapterBases = listChapters(bookDir);
  if (chapterBases.length === 0) {
    log("No numeric chapter .md files found — TOC not updated.");
    return false;
  }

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

  const tocHtml = buildTocHtml(config, chapters);
  const [blogId, postId] = await getIdsFromFeed(config.blogUrl, "toc");
  if (!blogId || !postId) {
    log("Could not resolve toc post ids — TOC not updated.");
    return false;
  }

  log("Updating TOC");
  log(`  Blog ID: ${blogId}`);
  log(`  Post ID: ${postId}`);
  log(`  Chapters: ${chapters.length}`);

  const tocUpdated = await postToPublishApi(
    deploymentId,
    { mode: "publish", content: tocHtml, blogId, postId },
    log,
  );

  const bookJson = buildBookJson(config, chapters);
  const [bookBlogId, bookPostId] = await getIdsFromFeed(config.blogUrl, "book");
  if (!bookBlogId || !bookPostId) {
    log("Could not resolve book post ids — book post not updated.");
    return tocUpdated;
  }

  log("Updating book");
  log(`  Blog ID: ${bookBlogId}`);
  log(`  Post ID: ${bookPostId}`);

  const bookUpdated = await postToPublishApi(
    deploymentId,
    { mode: "publish", content: bookJson, blogId: bookBlogId, postId: bookPostId },
    log,
  );

  return tocUpdated && bookUpdated;
}

module.exports = {
  buildTocHtml,
  buildBookJson,
  updateToc,
};
