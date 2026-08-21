/**
 * Resolves blog and post ids (and the post's current published content) for a
 * labeled post whose HTML slug matches label. Returns [null, null, undefined]
 * when no matching post is found. The content comes back from this same
 * fetch — the caller can compare it against local content without a second
 * request to decide whether the post actually needs republishing.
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
        const content = (item.content && item.content.$t) || "";
        return [blogId, postId, content];
      }
    }
  }
  return [null, null, undefined];
}

module.exports = {
  getIdsFromFeed,
};
