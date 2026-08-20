const vscode = require("vscode");

const { listChapters } = require("./book");
const { localChapterSourceHtml } = require("./markdown");
const { getTitle, runPreProcess, htmlContentEquals } = require("./html");
const { fetchChapterFeedEntries, remoteHtmlByChapter, getIdsFromFeed } = require("./blogger");
const { postToPublishApi } = require("./deployment");
const { updateToc } = require("./toc");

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
 * Converts one chapter markdown file to HTML and publishes it to the blog.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} deploymentId - Apps Script deployment id.
 * @param {string} chapterBase - Chapter id without extension, e.g. '1'.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function process(bookDir, config, deploymentId, chapterBase, log) {
  const html = await localChapterHtml(bookDir, chapterBase);
  const title = getTitle(html, chapterBase);
  const [blogId, postId] = await getIdsFromFeed(config.blogUrl, chapterBase, "chapter");
  if (!blogId || !postId) {
    log(`Could not resolve post ids for chapter ${chapterBase} — skipped.`);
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
 * Returns chapter ids whose generated HTML differs from the blog feed.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string[]} chapterBases - Local chapter ids to check.
 * @param {Record<string, string>} remoteByChapter - Published HTML keyed by chapter id.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function changedChapters(bookDir, chapterBases, remoteByChapter, log) {
  const changed = [];
  for (const base of chapterBases) {
    const localHtml = await localChapterHtml(bookDir, base);
    const remoteHtml = remoteByChapter[base];
    if (remoteHtml === undefined) {
      log(`  ${base}: not on blog — will publish`);
      changed.push(base);
      continue;
    }
    if (htmlContentEquals(localHtml, remoteHtml)) {
      log(`  ${base}: unchanged — skip`);
    } else {
      log(`  ${base}: content changed — will publish`);
      changed.push(base);
    }
  }
  return changed;
}

/**
 * Pulls the chapter feed and returns local chapter ids that differ from the blog.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function discoverChangedChapters(bookDir, config, log) {
  log("Fetching chapter feed from blog...");
  const entries = await fetchChapterFeedEntries(config.blogUrl);
  const remoteByChapter = remoteHtmlByChapter(entries);

  const chapterBases = listChapters(bookDir);
  if (chapterBases.length === 0) {
    log("No numeric chapter .md files found.");
    return [];
  }

  log("Comparing local markdown to published HTML...");
  return changedChapters(bookDir, chapterBases, remoteByChapter, log);
}

/**
 * When chapters were picked explicitly, still skip any whose HTML matches the feed.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string[]} chapters - Chapter ids requested for publishing.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function filterToChanged(bookDir, config, chapters, log) {
  log("Fetching chapter feed to compare content...");
  const entries = await fetchChapterFeedEntries(config.blogUrl);
  const remoteByChapter = remoteHtmlByChapter(entries);
  log("Comparing requested chapters to published HTML...");
  return changedChapters(bookDir, chapters, remoteByChapter, log);
}

/**
 * Asks the user to confirm before publishing the listed chapters, warning
 * loudly when more than one chapter is about to go out in one run.
 * @param {string[]} chapters - Chapter ids that will be published.
 */
async function confirmPublish(chapters) {
  const n = chapters.length;
  const chapterList = chapters.join(", ");
  const tail = `Will publish ${n} chapter(s): ${chapterList}\nThe table of contents will be rebuilt afterward.`;
  const message =
    n > 1
      ? `Bulk publish warning\n\nYou're about to publish ${n} chapters in one run. Each chapter calls the blog publish API — only do this if you really mean to update the whole book. That endpoint is not meant for heavy or repeated use.\n\n${tail}`
      : tail;
  const choice = await vscode.window.showWarningMessage(message, { modal: true }, "Publish");
  return choice === "Publish";
}

/**
 * Confirms, publishes each chapter, then rebuilds the TOC.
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
    }
  }

  if (publishedAny) {
    log("");
    await updateToc(bookDir, config, deploymentId, log);
  }
  return publishedAny;
}

module.exports = {
  localChapterHtml,
  process,
  changedChapters,
  discoverChangedChapters,
  filterToChanged,
  confirmPublish,
  publishChapters,
};
