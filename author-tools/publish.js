const vscode = require("vscode");

const { localChapterSourceHtml } = require("./markdown");
const { getTitle, runPreProcess, htmlContentEquals } = require("./html");
const { getIdsFromFeed } = require("./blogger");
const { postToPublishApi } = require("./deployment");
const { updateToc, writeLocalBookFeed } = require("./toc");
const { refreshLocalChapterPage } = require("./download");

/**
 * Converts a local markdown chapter to HTML the same way a published post
 * would render, including the ai-conversation preprocessing pass.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} chapterBase - Chapter id without extension, e.g. '1'.
 */
async function localChapterHtml(bookDir, chapterBase) {
  return runPreProcess(await localChapterSourceHtml(bookDir, chapterBase));
}

/**
 * Converts one chapter markdown file to HTML and publishes it to the blog —
 * unless the post already carries that exact content, in which case it's
 * left alone. Resolving the post's ids and reading its current content are
 * the same feed fetch, so this check costs no extra request.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} deploymentId - Apps Script deployment id.
 * @param {string} chapterBase - Chapter id without extension, e.g. '1'.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function process(bookDir, config, deploymentId, chapterBase, log) {
  const html = await localChapterHtml(bookDir, chapterBase);
  const title = getTitle(html, chapterBase);
  const [blogId, postId, remoteHtml] = await getIdsFromFeed(config.blogUrl, chapterBase, "chapter");
  if (!blogId || !postId) {
    log(`Could not resolve post ids for chapter ${chapterBase} — skipped.`);
    return false;
  }
  if (remoteHtml !== undefined && htmlContentEquals(html, remoteHtml)) {
    log(`Chapter ${chapterBase} is unchanged — not republished.`);
    return false;
  }

  log("Updating");
  log(`    title: ${title}`);
  log(`  Blog ID: ${blogId}`);
  log(`  Post ID: ${postId}`);

  const payload = { mode: "publish", title, content: html, blogId, postId };
  return postToPublishApi(deploymentId, payload, log);
}

/**
 * Asks the user to confirm before publishing the listed chapters, warning
 * loudly when more than one chapter is about to go out in one run.
 * @param {string[]} chapters - Chapter ids that will be published.
 */
async function confirmPublish(chapters) {
  const n = chapters.length;
  const chapterList = chapters.join(", ");
  const tail =
    `Will publish ${n} chapter(s): ${chapterList}\n` +
    "Chapters whose content already matches the blog are skipped. " +
    "The table of contents will be rebuilt afterward, and local previews refreshed for anything actually published.";
  const message =
    n > 1
      ? `Bulk publish warning\n\nYou're about to publish ${n} chapters in one run. Each chapter calls the blog publish API — only do this if you really mean to update the whole book. That endpoint is not meant for heavy or repeated use.\n\n${tail}`
      : tail;
  const choice = await vscode.window.showWarningMessage(message, { modal: true }, "Publish");
  return choice === "Publish";
}

/**
 * Confirms, publishes each chapter that actually changed, refreshes that
 * chapter's local mirror, then rebuilds the TOC and the local TOC feed.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} deploymentId - Apps Script deployment id.
 * @param {string[]} chapters - Chapter ids to publish.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function publishChapters(bookDir, config, deploymentId, chapters, log) {
  const confirmed = await confirmPublish(chapters);
  if (!confirmed) {
    log("Aborted — no chapters published.");
    return false;
  }

  let publishedAny = false;
  for (const base of chapters) {
    log("");
    if (await process(bookDir, config, deploymentId, base, log)) {
      publishedAny = true;
      await refreshLocalChapterPage(bookDir, config, base, log);
    }
  }

  if (publishedAny) {
    log("");
    await updateToc(bookDir, config, deploymentId, log);
    await writeLocalBookFeed(bookDir, config);
  }
  return publishedAny;
}

module.exports = {
  localChapterHtml,
  process,
  confirmPublish,
  publishChapters,
};
