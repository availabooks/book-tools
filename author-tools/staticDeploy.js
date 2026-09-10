const path = require("path");
const vscode = require("vscode");

const { buildStaticSite } = require("./staticSite");
const { manuscriptOutDirFor } = require("./book");
const { isGitRepo, checkoutForBuild, returnToOwnDraft, MANUSCRIPT_BRANCH } = require("./git");
const { ensurePagesProject, deployToPages } = require("./wrangler");
const authClient = require("./authClient");

// Cloudflare Pages project names: lowercase letters, digits, hyphens; can't
// start/end with a hyphen. Validating here also keeps this value safe to
// pass through wrangler.js's shell:true invocation.
const PROJECT_NAME_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

// Reader-facing origin that router/src/worker.js proxies
// availabooks.com/<slug>/... from — the book's public URL, as opposed to the
// book-<slug>.pages.dev origin it proxies to or the per-deploy *.pages.dev
// URL wrangler prints (see deployToPages).
const PUBLIC_SITE_ORIGIN = "https://availabooks.com";

/**
 * Resolves the Cloudflare Pages project name for a book: config.json's
 * pagesProjectName if set, otherwise book-<folderName>.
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
 * Publishes a book to production: for a git-backed book, only ever from the
 * shared "manuscript" branch — never a draft. Checks out manuscript (synced
 * to origin/manuscript, so a stale local copy can never get published over a
 * newer shared one), builds it fresh into manuscriptOutDirFor(bookDir), then
 * deploys that to Cloudflare Pages on the book's own dedicated project.
 *
 * "manuscript" is only ever checked out for the duration of this function —
 * everything after the checkout runs inside a try/finally, so a thrown error
 * partway through (a build failure, a Cloudflare API error, ...) can never
 * strand the repo on "manuscript": returnToOwnDraft always runs before this
 * function returns or throws, returning the author to her own draft branch.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function deployPreview(bookDir, config, log) {
  const outDir = manuscriptOutDirFor(bookDir);
  const projectName = pagesProjectNameFor(bookDir, config);
  const accountId = config.cloudflareAccountId;
  const slug = appSlugFor(config);

  const gitBacked = isGitRepo(bookDir);
  let authorName = null;
  let stashInfo;
  if (gitBacked) {
    authorName = authClient.signedInName();
    if (!authorName || !authorName.firstName || !authorName.lastName) {
      throw new Error("Sign in to Availabooks before publishing.");
    }
    log(`\nSwitching to the shared '${MANUSCRIPT_BRANCH}' branch...`);
    try {
      stashInfo = await checkoutForBuild(bookDir, MANUSCRIPT_BRANCH, log);
    } catch (error) {
      throw new Error(
        `Could not check out the shared '${MANUSCRIPT_BRANCH}' branch — has a draft ever been merged into it? (${error.message || error})`,
      );
    }
  }

  try {
    log(`\nBuilding the manuscript into ${outDir}...`);
    const { chapterCount } = await buildStaticSite(bookDir, config, outDir, log);
    log(`Built ${chapterCount} chapter page(s).`);

    const { token } = await authClient.requestPublishToken(slug, log);

    log(`\nEnsuring Cloudflare Pages project '${projectName}'...`);
    await ensurePagesProject(projectName, log, accountId, token);

    log("\nPublishing to production...");
    const deployUrl = await deployToPages(outDir, projectName, log, accountId, token);
    log(`Cloudflare deployment: ${deployUrl}`);
    const liveUrl = `${PUBLIC_SITE_ORIGIN}/${slug}/`;
    log(`\nPublished: ${liveUrl}`);

    // Not awaited: the toast stays up until the author dismisses or clicks
    // it, and this function's caller (the webview's run-action flow) is
    // waiting on this promise to flip the status line back to Idle —
    // blocking on the toast would leave it stuck on "Deploying..." until
    // that dismissal.
    vscode.window.showInformationMessage(`Published '${projectName}' to production.`, "Open Site").then((choice) => {
      if (choice === "Open Site") {
        vscode.env.openExternal(vscode.Uri.parse(liveUrl));
      }
    });

    return liveUrl;
  } finally {
    if (gitBacked) {
      await returnToOwnDraft(bookDir, authorName.firstName, authorName.lastName, log, stashInfo);
    }
  }
}

module.exports = {
  pagesProjectNameFor,
  appSlugFor,
  deployPreview,
};
