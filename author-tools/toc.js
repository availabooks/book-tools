const fs = require("fs");
const path = require("path");

const { listChapters, localDirFor } = require("./book");
const { localChapterSourceHtml } = require("./markdown");
const {
  chapterTitleForToc,
  sectionsFromChapterHtml,
  splitAroundPost,
  joinAroundPost,
  replacePostBodyContent,
} = require("./html");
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

/**
 * Writes a local mirror of the live "book" feed that tools/api/system.js's
 * initialize() reads (see its `feeds/posts/default/-/book?...&callback=initialize`
 * request) — local/book.js, whose only statement is a call to initialize()
 * shaped like that Blogger feed: bookInfoFeed.feed.entry[0].content.$t is
 * itself a JSON string, which initialize() JSON.parses back out. Rebuilt
 * from local chapter markdown so a local preview reflects unpublished
 * chapter edits.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 */
async function writeLocalBookFeed(bookDir, config) {
  const chapters = await buildChaptersFromLocal(bookDir, config);
  const bookJson = buildBookJson(config, chapters);
  const feed = { feed: { entry: [{ content: { $t: bookJson } }] } };
  const localDir = localDirFor(bookDir);
  fs.mkdirSync(localDir, { recursive: true });
  fs.writeFileSync(
    path.join(localDir, "book.js"),
    `initialize(${JSON.stringify(feed, null, 2)});\n`,
    "utf8",
  );
}

/**
 * Rebuilds local toc.html's post-body content from local chapter markdown,
 * leaving the rest of that page's template chrome untouched — mirrors how
 * previewChapter splices a chapter's own content into its local mirror page.
 * If there's no local toc.html yet, fallbackPageHtml (any other already-local
 * page, e.g. the chapter page previewChapter just wrote) is used as the
 * chrome/post-body shell to build it from instead — no network fetch needed,
 * since a toc page is just this same theme chrome around different content.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {string} [fallbackPageHtml] - Full HTML of an existing local page to
 *   use as the template when toc.html doesn't exist yet.
 */
async function writeLocalToc(bookDir, config, log, fallbackPageHtml) {
  const filePath = path.join(localDirFor(bookDir), "toc.html");
  let contents;
  try {
    contents = fs.readFileSync(filePath, "utf8");
  } catch {
    if (!fallbackPageHtml) {
      log(`  No local toc.html and no local page to build one from — toc.html not created.`);
      return false;
    }
    log(`  Local toc.html not found — creating it from a local page's template.`);
    contents = fallbackPageHtml;
  }

  const split = splitAroundPost(contents);
  if (!split) {
    log(`  Could not find the post-body div in '${filePath}' — toc.html not rebuilt.`);
    return false;
  }

  const chapters = await buildChaptersFromLocal(bookDir, config);
  const tocHtml = buildTocHtml(config, chapters);
  const updated = joinAroundPost(split.before, replacePostBodyContent(split.content, tocHtml), split.after);
  fs.writeFileSync(filePath, updated, "utf8");
  return true;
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

  const chapters = await buildChaptersFromLocal(bookDir, config);
  if (chapters.length === 0) {
    log("No numeric chapter .md files found — TOC not updated.");
    return false;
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
  writeLocalBookFeed,
  writeLocalToc,
  updateToc,
};
