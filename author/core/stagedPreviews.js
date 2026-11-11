const fs = require("fs");
const path = require("path");

const { outputRootFor } = require("./book");
const { MANUSCRIPT_BRANCH } = require("./git");

// Where each book's staged preview URLs are remembered, so audio can narrate
// a staged site before it's published. Under local/ with the build output:
// gitignored, and per checkout like the output itself.
function registryFile(bookDir) {
  return path.join(outputRootFor(bookDir), `staged-previews-${path.basename(bookDir)}.json`);
}

function readRegistry(bookDir) {
  try {
    return JSON.parse(fs.readFileSync(registryFile(bookDir), "utf8"));
  } catch {
    return {};
  }
}

/**
 * Records where `branch` was last staged for this book.
 * @param {string} bookDir
 * @param {string} branch
 * @param {string} url - The *.pages.dev alias URL wrangler printed.
 */
function rememberStagedPreview(bookDir, branch, url) {
  const previews = readRegistry(bookDir);
  previews[branch] = { url, stagedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(registryFile(bookDir)), { recursive: true });
  fs.writeFileSync(registryFile(bookDir), JSON.stringify(previews, null, 2), "utf8");
}

/**
 * This book's remembered staged previews, manuscript first, then newest.
 * @param {string} bookDir
 * @returns {{ branch: string, url: string, stagedAt: string }[]}
 */
function stagedPreviewsFor(bookDir) {
  return Object.entries(readRegistry(bookDir))
    .map(([branch, preview]) => ({ branch, ...preview }))
    .sort((a, b) => (b.branch === MANUSCRIPT_BRANCH) - (a.branch === MANUSCRIPT_BRANCH) || b.stagedAt.localeCompare(a.stagedAt));
}

module.exports = { rememberStagedPreview, stagedPreviewsFor };
