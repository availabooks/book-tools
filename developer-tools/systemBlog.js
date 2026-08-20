const BLOG_URL = "https://system.availabooks.com/";

/**
 * GETs a URL and parses it as JSON, throwing on a non-2xx response.
 * @param {string} url
 */
async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Fetching ${url} failed: ${response.status} ${response.statusText}`);
  }
  return response.json();
}

/**
 * Feed-level blog id ("tag:blogger.com,1999:blog-<blogId>"), independent of
 * any single post.
 */
async function getBlogId() {
  const url = `${BLOG_URL}feeds/posts/default?alt=json&max-results=1`;
  const blogData = await fetchJson(url);
  return blogData.feed.id.$t.split("blog-")[1];
}

/**
 * Published date of an existing post labeled with version, so a newly
 * created post for the same version can inherit it.
 * @param {string} version - Version label, e.g. 'dev' or 'stable'.
 */
async function getPublishedDateForVersion(version) {
  const url = `${BLOG_URL}feeds/posts/default/-/${version}?alt=json`;
  const blogData = await fetchJson(url);
  const entries = blogData.feed.entry || [];
  if (entries.length > 0) {
    return entries[0].published.$t;
  }
  throw new Error(`'${version}' is not a valid version: no existing posts are labeled with it.`);
}

/**
 * Resolves blog and post ids for the post labeled with both fileName and
 * version. Returns null when no matching post is found.
 * @param {string} fileName - API module base name (without extension).
 * @param {string} version - Version label, e.g. 'dev' or 'stable'.
 */
async function getIdsFromFeed(fileName, version) {
  const url = `${BLOG_URL}feeds/posts/default/-/${fileName}/${version}?alt=json`;
  const blogData = await fetchJson(url);
  const entries = blogData.feed.entry;
  if (!entries || entries.length === 0) {
    return null;
  }
  const blogId = blogData.feed.id.$t.split("-")[1];
  const postId = entries[0].id.$t.split("-").pop();
  return [blogId, postId];
}

module.exports = {
  getBlogId,
  getPublishedDateForVersion,
  getIdsFromFeed,
};
