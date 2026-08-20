/**
 * Fetches all Blogger posts labeled "chapter".
 *
 * Requests a large max-results instead of following the feed's own "next"
 * link: for this label-filtered feed, Blogger's self-generated next-page URL
 * duplicates the label segment (.../-/chapter/-/chapter?...) and comes back
 * with zero entries, silently dropping every chapter past the first page
 * (e.g. chapter 1, being the oldest post, lands on page 2).
 * @param {string} blogUrl - Hostname from config, e.g. book1007.blogspot.com.
 */
async function fetchChapterFeedEntries(blogUrl) {
  const url = `https://${blogUrl}/feeds/posts/default/-/chapter?alt=json&max-results=500`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Fetching chapter feed failed: ${response.status} ${response.statusText}`);
  }
  const body = await response.json();
  return body.feed.entry || [];
}

/**
 * Returns the markdown chapter number from a Blogger feed entry's categories.
 * @param {object} entry - One item from feed entry[].
 */
function chapterNumberFromEntry(entry) {
  for (const category of entry.category || []) {
    const term = category.term || "";
    if (/^\d+$/.test(term)) {
      return term;
    }
  }
  return null;
}

/**
 * Maps chapter number to published HTML from feed entries.
 * @param {object[]} entries - Blogger feed entry objects.
 */
function remoteHtmlByChapter(entries) {
  const byChapter = {};
  for (const entry of entries) {
    const chapterNum = chapterNumberFromEntry(entry);
    if (chapterNum === null) {
      continue;
    }
    byChapter[chapterNum] = (entry.content && entry.content.$t) || "";
  }
  return byChapter;
}

/**
 * Resolves blog and post ids for a labeled post whose HTML slug matches label.
 * Returns [null, null] when no matching post is found.
 * @param {string} blogUrl - Hostname from config, e.g. book1007.blogspot.com.
 * @param {string} label - Slug without .html (e.g. '1' or 'toc').
 * @param {string} [extraLabel] - A second label the post must also carry,
 *   e.g. 'chapter' — a chapter-number label alone can be ambiguous when
 *   another post (like an assessment) reuses the same number.
 */
async function getIdsFromFeed(blogUrl, label, extraLabel) {
  const labelPath = extraLabel ? `${label}/${extraLabel}` : label;
  const url = `http://${blogUrl}/feeds/posts/default/-/${labelPath}?alt=json`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Fetching '${label}' feed failed: ${response.status} ${response.statusText}`);
  }
  const blogData = await response.json();
  for (const item of blogData.feed.entry || []) {
    for (const link of item.link || []) {
      const filename = link.href.split("/").pop();
      if (filename === `${label}.html`) {
        const entryId = item.id.$t;
        const afterBlogPrefix = entryId.split("blog-")[1];
        const [blogId, postId] = afterBlogPrefix.split(".post-");
        return [blogId, postId];
      }
    }
  }
  return [null, null];
}

module.exports = {
  fetchChapterFeedEntries,
  chapterNumberFromEntry,
  remoteHtmlByChapter,
  getIdsFromFeed,
};
