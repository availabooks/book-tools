const fs = require("fs");
const path = require("path");
const cheerio = require("cheerio");

/**
 * Fetches url as text and saves it to <bookDir>/local/<basename-of-url-path>.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} url - Absolute URL of the page to mirror.
 */
async function saveOnePage(bookDir, url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Fetching ${url} failed: ${response.status} ${response.statusText}`);
  }
  const page = await response.text();
  const filename = path.basename(new URL(url).pathname);
  const localDir = path.join(bookDir, "local");
  fs.mkdirSync(localDir, { recursive: true });
  fs.writeFileSync(path.join(localDir, filename), page, "utf8");
  return page;
}

/**
 * Downloads every Blogger post labeled "data" into its own JSON file under
 * local/feeds/, walking the feed's rel=next pagination.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} startUrl - First page of the "data"-labeled feed.
 */
async function saveDataFiles(bookDir, startUrl) {
  const feedsDir = path.join(bookDir, "local", "feeds");
  fs.mkdirSync(feedsDir, { recursive: true });

  let url = startUrl;
  while (url) {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Fetching ${url} failed: ${response.status} ${response.statusText}`);
    }
    const body = await response.json();
    const feed = body.feed;

    for (const entry of feed.entry || []) {
      const categories = entry.category || [];
      let label = categories[0] && categories[0].term;
      if (label === "data") {
        label = categories[1] && categories[1].term;
      }
      const feedToSave = JSON.parse(JSON.stringify(body));
      feedToSave.feed.entry = [entry];
      fs.writeFileSync(path.join(feedsDir, `${label}.json`), JSON.stringify(feedToSave), "utf8");
    }

    const nextLink = (feed.link || []).find((link) => link.rel === "next");
    url = nextLink ? nextLink.href : null;
  }
}

/**
 * Downloads a single chapter's live page, found by its Blogger label.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} chapter - Chapter label, e.g. '1'.
 */
async function downloadChapter(bookDir, config, chapter) {
  const labelUrl = `http://${config.blogUrl}/feeds/posts/default/-/${chapter}?alt=json&max-results=1`;
  const response = await fetch(labelUrl);
  if (!response.ok) {
    throw new Error(`Fetching ${labelUrl} failed: ${response.status} ${response.statusText}`);
  }
  const body = await response.json();
  const entries = (body.feed && body.feed.entry) || [];
  if (entries.length === 0) {
    return false;
  }
  const altLink = entries[0].link.find((link) => link.rel === "alternate");
  await saveOnePage(bookDir, altLink.href);
  return true;
}

/**
 * Downloads the TOC page, every chapter page it links to, and all "data"-
 * labeled feed entries — mirrors the live blog into <bookDir>/local/.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 */
async function downloadAll(bookDir, config) {
  const urlPrefix = `http://${config.blogUrl}/2000/02/`;
  const toc = await saveOnePage(bookDir, `${urlPrefix}toc.html`);

  const $ = cheerio.load(toc);
  const chapterHrefs = [];
  $("div.book-chapters a").each((_, el) => {
    const href = $(el).attr("href");
    if (href) {
      chapterHrefs.push(href);
    }
  });
  for (const href of chapterHrefs) {
    await saveOnePage(bookDir, urlPrefix + href);
  }

  const dataFeedUrl = `http://${config.blogUrl}/feeds/posts/default/-/data?alt=json`;
  await saveDataFiles(bookDir, dataFeedUrl);
}

module.exports = {
  saveOnePage,
  saveDataFiles,
  downloadChapter,
  downloadAll,
};
