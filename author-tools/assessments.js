const fs = require("fs");
const path = require("path");
const vscode = require("vscode");

const { encryptAssessmentDoc, decryptJwe } = require("./assessmentCrypto");
const { postToPublishApi } = require("./deployment");

// Publish date for a brand-new assessment post. Assessment posts aren't
// meant to be read chronologically like a blog article, so they're backdated
// well before any real content — same idea as the blog's other non-article
// posts (toc, book, data feeds). Has no effect when updating a post that
// already exists; Blogger keeps that post's original publish date.
const NEW_ASSESSMENT_PUBLISHED_DATE = "2000-01-10T00:00:00.000Z";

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
 * @param {string} blogUrl - Hostname from config, e.g. sql.availabooks.com.
 */
async function getAssessmentBlogId(blogUrl) {
  const url = `http://${blogUrl}/feeds/posts/default?alt=json&max-results=1`;
  const blogData = await fetchJson(url);
  return blogData.feed.id.$t.split("blog-")[1];
}

/**
 * Resolves blog id, post id, and current published content for the
 * assessment post labeled with baseName. Returns null when no matching post
 * is found (a brand-new assessment). The content comes back from this same
 * fetch, so a caller can decrypt-and-compare without a second request.
 * @param {string} blogUrl - Hostname from config, e.g. sql.availabooks.com.
 * @param {string} baseName - Assessment file base name (its post label/id).
 */
async function getAssessmentIdsFromFeed(blogUrl, baseName) {
  const url = `http://${blogUrl}/feeds/posts/default/-/${baseName}?alt=json`;
  const blogData = await fetchJson(url);
  const entries = blogData.feed.entry;
  if (!entries || entries.length === 0) {
    return null;
  }
  const blogId = blogData.feed.id.$t.split("-")[1];
  const postId = entries[0].id.$t.split("-").pop();
  const content = (entries[0].content && entries[0].content.$t) || "";
  return { blogId, postId, content };
}

/**
 * Deep structural equality for plain JSON-shaped values (objects, arrays,
 * and primitives) — key order doesn't matter, unlike a naive JSON.stringify
 * comparison.
 * @param {*} a
 * @param {*} b
 */
function deepEqual(a, b) {
  if (a === b) {
    return true;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) {
    return false;
  }
  return aKeys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]));
}

/**
 * Decrypts a currently-published assessment post's content and compares it
 * to the local data about to be published. Returns true when they match
 * (nothing to do), false when they differ or the remote content can't be
 * decrypted (e.g. an older/incompatible format — treat as changed, so it
 * gets republished rather than silently left stale).
 * @param {string} remoteContent - The published post's raw content ($t).
 * @param {string} baseName - Assessment file base name (its post label/id).
 * @param {object} localData - Parsed local assessment JSON.
 */
async function assessmentUnchanged(remoteContent, baseName, localData) {
  let remoteDoc;
  try {
    remoteDoc = JSON.parse(remoteContent);
  } catch {
    return false;
  }
  if (!remoteDoc || typeof remoteDoc.data !== "string") {
    return false;
  }
  try {
    const remoteData = await decryptJwe(remoteDoc.data, baseName);
    return deepEqual(remoteData, localData);
  } catch {
    return false;
  }
}

/**
 * Blog labels for an assessment post: its own id and 'assessment', plus any
 * fields named in its own "labels" property — each of *their* values (or
 * each item, if that value is itself a list) also becomes a label, so e.g. a
 * "schema"/"assessmentType" field can double as one. Mirrors
 * publish-assessment.py's postLabels().
 * @param {string} baseName - Assessment file base name.
 * @param {object} data - Parsed assessment JSON.
 */
function assessmentPostLabels(baseName, data) {
  let labelKeys = data.labels || [];
  if (typeof labelKeys === "string") {
    labelKeys = labelKeys.split(",").map((key) => key.trim()).filter(Boolean);
  }
  const labels = [baseName, "assessment"];
  for (const key of labelKeys) {
    const value = data[key];
    if (value === undefined || value === null) {
      continue;
    }
    if (Array.isArray(value)) {
      labels.push(...value.map(String));
    } else {
      labels.push(String(value));
    }
  }
  return [...new Set(labels)];
}

/**
 * Encrypts and publishes one assessment file to the book's own blog: creates
 * a new post the first time, updates it after — unless the currently-
 * published post already decrypts to the same data, in which case it's left
 * alone. Resolving the post's ids and reading its current content are the
 * same feed fetch, so this check costs no extra request. Mirrors
 * publish-assessment.py's process(), but targeting config.blogUrl instead of
 * the fixed availabooks-assessments blog.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} deploymentId - Apps Script deployment id.
 * @param {string} fileName - Exact filename inside the book's assessments/ folder.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {(baseName: string) => Promise<boolean>} confirmCreate - Asked when no matching post exists yet.
 */
async function publishAssessmentFile(bookDir, config, deploymentId, fileName, log, confirmCreate) {
  const filePath = path.join(bookDir, "assessments", fileName);
  const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const baseName = path.basename(fileName, path.extname(fileName));

  const existing = await getAssessmentIdsFromFeed(config.blogUrl, baseName);

  if (!existing) {
    const proceed = await confirmCreate(baseName);
    if (!proceed) {
      log("Aborting.");
      return false;
    }

    const encryptedContent = await encryptAssessmentDoc(baseName, data);
    const blogId = await getAssessmentBlogId(config.blogUrl);
    const payload = {
      mode: "make-post",
      content: encryptedContent,
      title: baseName,
      labels: assessmentPostLabels(baseName, data),
      blogId,
      published: NEW_ASSESSMENT_PUBLISHED_DATE,
    };

    log("Creating");
    log(`    title: ${baseName}`);
    log(`   labels: ${payload.labels.join(", ")}`);
    log(`  Blog ID: ${blogId}`);
    return postToPublishApi(deploymentId, payload, log);
  }

  if (await assessmentUnchanged(existing.content, baseName, data)) {
    log(`Assignment ${baseName} is unchanged — not republished.`);
    return false;
  }

  const encryptedContent = await encryptAssessmentDoc(baseName, data);
  const { blogId, postId } = existing;
  const payload = { mode: "publish", content: encryptedContent, blogId, postId };

  log("Updating");
  log(`     file: ${fileName}`);
  log(`  Blog ID: ${blogId}`);
  log(`  Post ID: ${postId}`);
  return postToPublishApi(deploymentId, payload, log);
}

/**
 * Warns before publishing, since content is encrypted but this still posts live.
 * @param {string[]} fileNames - Assessment files that will be published.
 */
async function confirmPublishAssessments(fileNames) {
  const n = fileNames.length;
  const fileList = fileNames.join(", ");
  const message =
    `Will publish ${n} assessment file(s): ${fileList}\n\n` +
    "Content is encrypted before it's sent, so graded data (answer keys, etc.) isn't visible to a " +
    "casual viewer — but this still posts live to the book's blog.";
  const choice = await vscode.window.showWarningMessage(message, { modal: true }, "Publish");
  return choice === "Publish";
}

/**
 * Confirms, then encrypts and publishes each listed assessment file.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} deploymentId - Apps Script deployment id.
 * @param {string[]} fileNames - Assessment files to publish.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {(baseName: string) => Promise<boolean>} confirmCreate - Asked when no matching post exists yet.
 */
async function publishAssessments(bookDir, config, deploymentId, fileNames, log, confirmCreate) {
  const confirmed = await confirmPublishAssessments(fileNames);
  if (!confirmed) {
    log("Aborted — no assessments published.");
    return false;
  }

  let publishedAny = false;
  for (const fileName of fileNames) {
    log("");
    if (await publishAssessmentFile(bookDir, config, deploymentId, fileName, log, confirmCreate)) {
      publishedAny = true;
    }
  }
  return publishedAny;
}

module.exports = {
  assessmentPostLabels,
  getAssessmentBlogId,
  getAssessmentIdsFromFeed,
  publishAssessmentFile,
  publishAssessments,
};
