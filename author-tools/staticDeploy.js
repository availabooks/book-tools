const fs = require("fs");
const path = require("path");
const vscode = require("vscode");

const { buildStaticSite } = require("./staticSite");
const { staticOutDirFor } = require("./book");
const { ensurePagesProject, deployToPages } = require("./wrangler");
const { requestPublishToken } = require("./authClient");

// Cloudflare Pages project names: lowercase letters, digits, hyphens; can't
// start/end with a hyphen. Validating here also keeps this value safe to
// pass through wrangler.js's shell:true invocation.
const PROJECT_NAME_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Resolves the Cloudflare Pages project name for a book: config.json's
 * pagesProjectName if set, otherwise book-<folderName> — distinct from the
 * unrelated config.pro.slug (app's paid-content namespace).
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 */
function pagesProjectNameFor(bookDir, config) {
  const name = config.pagesProjectName || `book-${path.basename(bookDir)}`;
  if (!PROJECT_NAME_PATTERN.test(name)) {
    throw new Error(
      `Invalid Cloudflare Pages project name '${name}' — use only lowercase letters, digits, and hyphens (not leading/trailing). Check config.json's pagesProjectName.`,
    );
  }
  return name;
}

/**
 * Resolves the book's app-catalog slug from config.json's appSlug — the
 * explicit link to `app`'s book-publish authorization API, independent of
 * blogUrl/folder name (neither reliably matches app's slug, e.g. books not
 * yet migrated off Blogger).
 * @param {object} config - Parsed config.json.
 */
function appSlugFor(config) {
  if (!config.appSlug) {
    throw new Error(
      "config.json is missing 'appSlug' — add the book's Availabooks app-catalog slug (e.g. \"appSlug\": \"js\") before deploying.",
    );
  }
  return config.appSlug;
}

/**
 * Deploys a book's already-built dist/ static site (see buildStaticSite) to
 * production on its own dedicated Cloudflare Pages project (--branch=main,
 * see wrangler.js's deployToPages), then offers to open the live site. The
 * author's review step happens locally first (build into dist/ + "View
 * Local Preview"), so this publishes for real — it does not rebuild dist/,
 * it publishes whatever is already there.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function deployPreview(bookDir, config, log) {
  const outDir = staticOutDirFor(bookDir);
  const projectName = pagesProjectNameFor(bookDir, config);

  if (!fs.existsSync(outDir)) {
    throw new Error(`No build found at ${outDir} — run "Build Local Preview" first.`);
  }

  const accountId = config.cloudflareAccountId;
  const slug = appSlugFor(config);
  const { token } = await requestPublishToken(slug, log);

  log(`\nEnsuring Cloudflare Pages project '${projectName}'...`);
  await ensurePagesProject(projectName, log, accountId, token);

  log("\nPublishing to production...");
  const url = await deployToPages(outDir, projectName, log, accountId, token);
  const liveUrl = `${url}/toc.html`;
  log(`\nPublished: ${liveUrl}`);

  // Not awaited: the toast stays up until the author dismisses or clicks it,
  // and this function's caller (the webview's run-action flow) is waiting on
  // this promise to flip the status line back to Idle — blocking on the toast
  // would leave it stuck on "Deploying..." until that dismissal.
  vscode.window.showInformationMessage(`Published '${projectName}' to production.`, "Open Site").then((choice) => {
    if (choice === "Open Site") {
      vscode.env.openExternal(vscode.Uri.parse(liveUrl));
    }
  });

  return liveUrl;
}

/**
 * Builds the book's static site into dist/ and then deploys it — see
 * buildStaticSite and deployPreview.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function buildAndDeployPreview(bookDir, config, log) {
  const outDir = staticOutDirFor(bookDir);

  log(`Building static site into ${outDir}...`);
  const { chapterCount } = await buildStaticSite(bookDir, config, outDir, log);
  log(`Built ${chapterCount} chapter page(s).`);

  return deployPreview(bookDir, config, log);
}

module.exports = {
  pagesProjectNameFor,
  deployPreview,
  buildAndDeployPreview,
};
