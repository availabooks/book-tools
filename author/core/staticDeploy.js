const path = require("path");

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

// Reader-facing origin: github.com/availabooks/site serves each listed book
// at availabooks.org/<slug>/, built from its manuscript branch. The per-book
// Pages projects below are only for staged previews.
const PUBLIC_SITE_ORIGIN = "https://availabooks.org";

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
 * Home-page catalog details for a book, from config.json. `ci-build --catalog`
 * writes them for github.com/availabooks/site, which lists the book on
 * availabooks.org with them. Chapter count is the largest version's.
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
 * Publishes a book to production. availabooks.org is built from each listed
 * book's shared "manuscript" branch on GitHub (github.com/availabooks/site):
 * a push to manuscript makes the book repo's workflow ask the site to
 * redeploy. So publishing here means checking out manuscript (synced to
 * origin/manuscript; shareBeforePublish has already merged and pushed the
 * author's draft) and building it locally the same way the site will, so a
 * chapter that doesn't build shows up now rather than in the site's run.
 * Nothing is uploaded from this machine.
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
  const slug = appSlugFor(config);

  const gitBacked = isGitRepo(bookDir);
  if (!gitBacked) {
    throw new Error(
      "availabooks.org publishes books from GitHub, so this book needs to be a git repository under github.com/availabooks first.",
    );
  }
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
    // Strict: a publish must know where the book's clips are served from.
    const { chapterCount } = await buildStaticSite(bookDir, config, outDir, log, undefined, { strictAudioHost: true });
    log(`Built ${chapterCount} chapter page(s).`);

    const liveUrl = `${PUBLIC_SITE_ORIGIN}/${slug}/`;
    log(
      `\nThe '${MANUSCRIPT_BRANCH}' branch on GitHub is what availabooks.org shows. Once it has your changes, ` +
        `${liveUrl} updates within a few minutes (watch the "Deploy availabooks.org" run in github.com/availabooks/site/actions). ` +
        `A new book appears there only after it's added to the site's catalog.json.`,
    );

    // The chapters link to these pages, so they go out with the manuscript.
    // A failure here leaves the book published and says how to retry.
    try {
      await publishInterviews(bookDir, config, log);
    } catch (error) {
      log(`\nWarning: ${error.message || error} Publish the interviews again to retry.`);
    }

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
 * deploys to "main" and never touches the availabooks.org listing, so
 * availabooks.org/<slug> keeps serving the last published manuscript.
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
  await ensurePagesProject(projectName, log, accountId, token, outDir);

  log(`\nStaging '${branch}' online...`);
  const stagedUrl = await deployToPages(outDir, projectName, log, accountId, token, branch);
  log(`\nStaged: ${stagedUrl} (${PUBLIC_SITE_ORIGIN}/${slug}/ is unchanged)`);

  return stagedUrl;
}

module.exports = {
  pagesProjectNameFor,
  catalogEntryFor,
  appSlugFor,
  deployPreview,
  deployInterviews,
  stagePreview,
};
