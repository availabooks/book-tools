const fs = require("fs");
const path = require("path");

const { obfuscateJs } = require("./obfuscate");
const { getBlogId, getPublishedDateForVersion, getIdsFromFeed } = require("./systemBlog");
const { resolveDeploymentId } = require("./repo");

/**
 * POSTs a publish/make-post payload to the Apps Script deployment. On
 * success this logs nothing but "Success." — the full HTTP status and raw
 * response are only surfaced when the request fails or returns something
 * unexpected, matching publish.py's behavior.
 * @param {string} deploymentId
 * @param {object} payload
 * @param {(text: string) => void} log
 */
async function postApiPayload(deploymentId, payload, log) {
  const url = `https://script.google.com/macros/s/${deploymentId}/exec`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const rawText = await response.text();

  let result;
  try {
    result = JSON.parse(rawText);
  } catch {
    log(`HTTP status: ${response.status}`);
    log(`Raw response: ${rawText}`);
    throw new Error(`Publish endpoint returned a non-JSON response: ${rawText}`);
  }

  if (result && result.error) {
    log(`HTTP status: ${response.status}`);
    log(`Raw response: ${rawText}`);
    log("============================== Update Failed ==============================");
    log(JSON.stringify(result, null, 2));
    return false;
  }
  log("Success.");
  return true;
}

/**
 * Publishes one tools/api/ file to the availabooks-system blog, unobfuscated
 * or (if opts.obfuscate) run through javascript-obfuscator first. Unified
 * port of tools/publish-api.py and tools/obfuscate-api.py's process() —
 * those two scripts are ~95% duplicated, differing only in this obfuscate step.
 * @param {string} repoRoot - Absolute path to the monorepo root.
 * @param {string} fileName - Exact filename inside tools/api/, e.g. 'system.js'.
 * @param {string} version - Version label, e.g. 'dev' or 'stable'.
 * @param {{ obfuscate: boolean }} opts
 * @param {(text: string) => void} log
 * @param {(baseName: string, version: string) => Promise<boolean>} confirmCreate - Asked when no matching post exists yet.
 */
async function publishApiFile(repoRoot, fileName, version, opts, log, confirmCreate) {
  const filePath = path.join(repoRoot, "tools", "api", fileName);
  let contents = fs.readFileSync(filePath, "utf8");
  if (opts.obfuscate && fileName.endsWith(".js")) {
    contents = obfuscateJs(contents, fileName);
  }

  const baseName = path.basename(fileName, path.extname(fileName));
  const ids = await getIdsFromFeed(baseName, version);
  const deploymentId = await resolveDeploymentId(repoRoot);

  if (!ids) {
    const proceed = await confirmCreate(baseName, version);
    if (!proceed) {
      log("Aborting.");
      return false;
    }

    const blogId = await getBlogId();
    const published = await getPublishedDateForVersion(version);
    const payload = {
      mode: "make-post",
      content: contents,
      title: baseName,
      labels: [baseName, version],
      blogId,
      published,
    };

    log("Creating");
    log(`    title: ${baseName}`);
    log(`   labels: ${payload.labels.join(", ")}`);
    log(`  Blog ID: ${blogId}`);
    return postApiPayload(deploymentId, payload, log);
  }

  const [blogId, postId] = ids;
  const payload = { mode: "publish", content: contents, blogId, postId, version };

  log("Updating");
  log(`     file: ${fileName}`);
  log(`  Blog ID: ${blogId}`);
  log(`  Post ID: ${postId}`);
  log(`  Version: ${version}`);
  return postApiPayload(deploymentId, payload, log);
}

module.exports = {
  publishApiFile,
};
