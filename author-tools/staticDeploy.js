const path = require("path");
const vscode = require("vscode");

const { buildStaticSite } = require("./staticSite");
const { manuscriptOutDirFor } = require("./book");
const { isGitRepo, checkoutForBuild, returnToOwnDraft, MANUSCRIPT_BRANCH } = require("./git");
const { ensurePagesProject, deployToPages } = require("./wrangler");
const authClient = require("./authClient");
const { publishInterviews } = require("./epicInterviews");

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
 * Landing-page catalog details for a book, from config.json — the same
 * fields tools/developer-tools/bookAllowlist.js's catalogEntryFromConfig
 * copies, sent to app's catalog endpoint (see authClient.updateBookCatalog)
 * after each publish. Chapter count is the largest version's, since a
 * multi-version book publishes each version separately.
 * @param {object} config - Parsed config.json.
 */
function catalogEntryFor(config) {
  const entry = { title: config.title };
  if (Array.isArray(config.authors) && config.authors.length) {
    entry.authors = config.authors;
  }
  if (config.subject) {
    entry.subject = config.subject;
  }
  if (config.description) {
    entry.description = config.description;
  }
  const chapterCounts = Object.values(config.versions || {}).map((version) => (version.chapters || []).length);
  if (chapterCounts.length) {
    entry.chapters = Math.max(...chapterCounts);
  }
  return entry;
}

/**
 * Adds/refreshes the book's entry in the availabooks.com allowlist that
 * router/src/worker.js routes by, returning the URL readers can actually
 * reach it at: availabooks.com/<slug>/ once listed, otherwise the project's
 * own production *.pages.dev alias. Never throws — the deploy itself has
 * already succeeded by the time this runs, so a listing failure is only
 * logged.
 * @param {string} slug - config.json's appSlug.
 * @param {string} projectName - Cloudflare Pages project name.
 * @param {object} config - Parsed config.json.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function updatePublicListing(slug, projectName, config, log) {
  const listedUrl = `${PUBLIC_SITE_ORIGIN}/${slug}/`;
  const pagesUrl = `https://${projectName}.pages.dev/`;

  // The router always proxies availabooks.com/<slug>/ to book-<slug> — a
  // book deployed under any other project name can't be served there.
  if (projectName !== `book-${slug}`) {
    log(
      `\nNot listing on availabooks.com: the router serves /${slug}/ from 'book-${slug}', but this book deploys to '${projectName}'. Set config.json's pagesProjectName to 'book-${slug}' (or remove it) to publish at ${listedUrl}.`,
    );
    return pagesUrl;
  }
  if (!config.title) {
    log("\nNot listing on availabooks.com: config.json has no 'title'.");
    return pagesUrl;
  }

  log("");
  try {
    const { status } = await authClient.updateBookCatalog(slug, catalogEntryFor(config), log);
    if (status === "unlisted") {
      log(
        `'${slug}' isn't approved for availabooks.com yet, and only a superuser can add it — ask one to publish it once (or approve it with the developer tools' "Manage Book Access"). Until then it's only at ${pagesUrl}`,
      );
      return pagesUrl;
    }
    log(status === "added" ? `Added '${slug}' to availabooks.com.` : `Refreshed the availabooks.com listing for '${slug}'.`);
    // The router caches the allowlist for up to a minute (see worker.js).
    if (status === "added") {
      log("It can take up to a minute before the new URL starts working.");
    }
    return listedUrl;
  } catch (error) {
    log(`Could not update the availabooks.com listing: ${error.message || error}`);
    return pagesUrl;
  }
}

/**
 * Publishes a book to production: for a git-backed book, only ever from the
 * shared "manuscript" branch — never a draft. Checks out manuscript (synced
 * to origin/manuscript, so a stale local copy can never get published over a
 * newer shared one), builds it fresh into manuscriptOutDirFor(bookDir), then
 * deploys that to Cloudflare Pages on the book's own dedicated project and
 * lists it on availabooks.com (see updatePublicListing).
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
    const liveUrl = await updatePublicListing(slug, projectName, config, log);
    log(`\nPublished: ${liveUrl}`);

    // The chapters link to these pages, so they go out with the manuscript.
    // A failure here leaves the book published and says how to retry.
    try {
      await publishInterviews(bookDir, config, log);
    } catch (error) {
      log(`\nWarning: ${error.message || error} Run "Availabooks: Publish Interviews to EPIC" to try again.`);
    }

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

/**
 * Publishes the book's interviews/ files to EPIC on their own, from the shared
 * manuscript (as deployPreview does), without rebuilding the book.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function deployInterviews(bookDir, config, log) {
  const gitBacked = isGitRepo(bookDir);
  let authorName = null;
  let stashInfo;
  if (gitBacked) {
    authorName = authClient.signedInName();
    if (!authorName || !authorName.firstName || !authorName.lastName) {
      throw new Error("Sign in to Availabooks before publishing.");
    }
    log(`\nSwitching to the shared '${MANUSCRIPT_BRANCH}' branch...`);
    stashInfo = await checkoutForBuild(bookDir, MANUSCRIPT_BRANCH, log);
  }
  try {
    const urls = await publishInterviews(bookDir, config, log);
    if (!urls.length) {
      log("\nThis book has no interviews/ folder, so there was nothing to publish.");
    }
    return urls;
  } finally {
    if (gitBacked) {
      await returnToOwnDraft(bookDir, authorName.firstName, authorName.lastName, log, stashInfo);
    }
  }
}

// Pages branch names for staging: git branch names like "manuscript" or
// "draft-first-last". Validating here keeps the value safe to pass through
// wrangler.js's shell:true invocation.
const STAGING_BRANCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Stages an already-built preview online: uploads outDir to the book's
 * Cloudflare Pages project as a preview deployment on `branch`, reachable at
 * <branch-alias>.<project>.pages.dev. Unlike deployPreview, this never
 * deploys to "main" and never touches the availabooks.com listing, so
 * availabooks.com/<slug> keeps serving the last published manuscript.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} outDir - Absolute path to the built static site to upload.
 * @param {string} branch - MANUSCRIPT_BRANCH or a "draft-*" branch name.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function stagePreview(bookDir, config, outDir, branch, log) {
  if (branch === "main" || !STAGING_BRANCH_PATTERN.test(branch)) {
    throw new Error(`Can't stage a preview on the branch '${branch}'.`);
  }
  const projectName = pagesProjectNameFor(bookDir, config);
  const accountId = config.cloudflareAccountId;
  const slug = appSlugFor(config);

  const { token } = await authClient.requestPublishToken(slug, log);

  log(`\nEnsuring Cloudflare Pages project '${projectName}'...`);
  await ensurePagesProject(projectName, log, accountId, token);

  log(`\nStaging '${branch}' online...`);
  const stagedUrl = await deployToPages(outDir, projectName, log, accountId, token, branch);
  log(`\nStaged: ${stagedUrl} (${PUBLIC_SITE_ORIGIN}/${slug}/ is unchanged)`);

  // Not awaited, for the same reason as deployPreview's toast.
  vscode.window.showInformationMessage(`Staged a preview of '${branch}' online.`, "Open Staged Preview").then((choice) => {
    if (choice === "Open Staged Preview") {
      vscode.env.openExternal(vscode.Uri.parse(stagedUrl));
    }
  });

  return stagedUrl;
}

module.exports = {
  pagesProjectNameFor,
  appSlugFor,
  deployPreview,
  deployInterviews,
  stagePreview,
};
