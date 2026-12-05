const fs = require("fs");
const path = require("path");

const {
  isGitRepo,
  checkoutForBuild,
  returnToOwnDraft,
  draftBranchNameFor,
  ensureOnOwnDraftBranch,
  saveDraftToCloud,
  pushFreshCommit,
  remoteFileText,
  runGit,
  unsharedDraftPaths,
  labelConflictingPaths,
  GitError,
  MANUSCRIPT_BRANCH,
} = require("./git");
const { githubRepoFor } = require("./github");
const { WORKFLOW_PATH, SITE_REPOSITORY, planWorkflow } = require("./ciWorkflow");
const authClient = require("./authClient");
const { publishInterviews } = require("./epicInterviews");

// Cloudflare Pages project names: lowercase letters, digits, hyphens; can't
// start/end with a hyphen.
const PROJECT_NAME_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

// Reader-facing origin: github.com/availabooks/site serves each listed book
// at availabooks.org/<slug>/, built from its manuscript branch.
const PUBLIC_SITE_ORIGIN = "https://availabooks.org";
const SITE_ACTIONS_URL = `https://github.com/${SITE_REPOSITORY}/actions`;
const SITE_CATALOG_URL = `https://github.com/${SITE_REPOSITORY}/blob/main/catalog.json`;

// How long stage waits for GitHub Actions, and how often it asks. for GitHub Actions, and how often they ask.
const RUN_TIMEOUT_MS = 20 * 60 * 1000;
const RUN_POLL_MS = 10 * 1000;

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

const NOT_A_REPO =
  "This book isn't a git repository. Books publish from GitHub, so it needs one: ask an AvailaBooks superuser to set it up (`availabooks admin repo`).";

/**
 * What to add to the commit pushed from origin/<branch> so GitHub can build
 * it: nothing when its workflow is set up, or the publish workflow when it
 * isn't (see ciWorkflow.planWorkflow). Logs when it sets the book up. Needs
 * a fetch first.
 * @param {string} bookDir
 * @param {string} branch
 * @param {boolean} staging
 * @param {(text: string) => void} log
 */
async function workflowFilesFor(bookDir, branch, staging, log) {
  const plan = planWorkflow(await remoteFileText(bookDir, branch, WORKFLOW_PATH), staging);
  if ("error" in plan) {
    throw new Error(plan.error);
  }
  if (Object.keys(plan.files).length) {
    log(
      staging
        ? `  '${branch}' can't stage from GitHub yet, so this stage adds ${WORKFLOW_PATH} (only to the scratch stage branch).`
        : `  Setting this book up to publish from GitHub: this publish adds ${WORKFLOW_PATH} to '${branch}'.`,
    );
  }
  return plan.files;
}

/**
 * Makes sure the book's GitHub repository is the one linked to it in the app
 * (see ci.js's `ci link`), linking it as the signed-in author if it isn't
 * linked yet. Linking again also records the signed-in author as who
 * vouches for the repository, which links made before that was recorded
 * need. Refuses, instead of relinking, when the book is linked to another
 * repository.
 * @param {string} bookDir
 * @param {string} slug
 * @param {(text: string) => void} log
 */
async function ensureRepositoryLinked(bookDir, slug, log) {
  const repository = githubRepoFor(bookDir);
  if (!repository) {
    throw new Error("This book's git origin isn't on GitHub, so GitHub can't publish it.");
  }
  const { repository: linked } = await authClient.getBookRepository(slug);
  if (linked && linked.toLowerCase() !== repository.toLowerCase()) {
    throw new Error(
      `'${slug}' publishes from github.com/${linked}, not this book's github.com/${repository}. If that's wrong, a book owner can run \`availabooks ci link\` here.`,
    );
  }
  if (!linked) {
    log(`  Linking github.com/${repository} to '${slug}', so its runs can publish it.`);
  }
  await authClient.setBookRepository(slug, repository);
}

/**
 * pushFreshCommit, explaining GitHub's refusal to take a workflow file from
 * a git login without the "workflow" permission.
 * @param {string} bookDir
 * @param {Parameters<typeof pushFreshCommit>[1]} options
 * @param {(text: string) => void} log
 */
async function pushCommit(bookDir, options, log) {
  try {
    return await pushFreshCommit(bookDir, options, log);
  } catch (error) {
    if (options.files && Object.keys(options.files).length && /workflow/i.test(error instanceof GitError ? error.stderr : String(error))) {
      throw new Error(
        `GitHub won't take ${WORKFLOW_PATH} from this computer's git login, which lacks the "workflow" permission. Run \`gh auth refresh -s workflow\` (or sign git in to GitHub again), then try again, or ask a book owner to publish once.`,
      );
    }
    throw error;
  }
}

/**
 * The signed-in author's email and name, which a git-backed book needs to
 * commit as them.
 */
function signedInAuthor() {
  const email = authClient.signedInEmail();
  const name = authClient.signedInName();
  if (!email || !name || !name.firstName || !name.lastName) {
    throw new Error("Sign in to Availabooks before publishing.");
  }
  return { email, name };
}

/** The book's Actions page on GitHub, for "see the run there" messages. */
function actionsUrlFor(bookDir) {
  const repo = githubRepoFor(bookDir);
  return repo ? `https://github.com/${repo}/actions` : "the repository's Actions tab on GitHub";
}

/**
 * Waits until the app has a result for the run of `sha` on `branch` (the
 * shared workflow's report job sends it), returning the run when it
 * deployed and throwing when it failed or took too long.
 * @param {string} bookDir
 * @param {string} slug
 * @param {string} branch
 * @param {string} sha
 * @param {(text: string) => void} log
 * @param {{ timeoutMs?: number, pollMs?: number }} [options]
 */
async function waitForRun(bookDir, slug, branch, sha, log, { timeoutMs = RUN_TIMEOUT_MS, pollMs = RUN_POLL_MS } = {}) {
  const started = Date.now();
  let noted = started;
  log(`Building on GitHub Actions (${actionsUrlFor(bookDir)}). This usually takes 2-4 minutes...`);
  for (;;) {
    const { run } = await authClient.getBookRun(slug, branch);
    if (run && run.sha === sha) {
      if (run.status === "deployed") {
        return run;
      }
      throw new Error(`The GitHub Actions run failed, so nothing changed. See why: ${run.runUrl}`);
    }
    const elapsed = Date.now() - started;
    if (elapsed > timeoutMs) {
      throw new Error(
        `GitHub Actions hasn't finished after ${Math.round(elapsed / 60000)} minutes. It goes live when the run finishes: ${actionsUrlFor(bookDir)}`,
      );
    }
    if (Date.now() - noted >= 60 * 1000) {
      log(`  Still building (${Math.round(elapsed / 60000)} min)...`);
      noted = Date.now();
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/**
 * The note a publish ends with when the author's own draft has work the
 * manuscript doesn't (publish ships only the manuscript), or null. Never
 * fails the publish: if git can't tell, it says nothing.
 * @param {string} bookDir
 * @param {object} config - Parsed config.json, for chapter titles.
 * @param {string} draftBranch - The signed-in author's draft branch.
 * @returns {Promise<string | null>}
 */
async function unsharedDraftNotice(bookDir, config, draftBranch) {
  let paths;
  try {
    paths = await unsharedDraftPaths(bookDir, draftBranch);
  } catch {
    return null;
  }
  if (!paths.length) return null;
  const labels = [...new Set(labelConflictingPaths(paths, config).map((file) => file.label))];
  const shown = labels.slice(0, 8).map((label) => `  - ${label}`);
  if (labels.length > shown.length) shown.push(`  - and ${labels.length - shown.length} more`);
  return [
    `\nNote: your draft (${draftBranch}) has changes the manuscript doesn't, so they were not published:`,
    ...shown,
    "To include them, merge your draft into the manuscript and publish again",
    "(`availabooks publish` does both unless given --skip-draft).",
  ].join("\n");
}

/**
 * Publishes the shared "manuscript" branch — never a draft — to
 * availabooks.org/<slug>. availabooks.org is built by github.com/availabooks/site
 * from every listed book's manuscript branch: this pushes one fresh commit to
 * manuscript, whose workflow asks the site to redeploy, then publishes the
 * chapter interviews to EPIC, which link from the chapters. The site doesn't
 * report back, so this doesn't wait for the deploy; it takes a few minutes.
 *
 * To publish your own work, merge it into manuscript first
 * (publishFlow.shareBeforePublish). Nothing builds or deploys on this
 * computer, and no Cloudflare credential ever reaches it.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {{ wait?: boolean }} [options] - wait: false skips publishing the interviews.
 * @returns {Promise<string>} Where the book goes live.
 */
async function deployPreview(bookDir, config, log, { wait = true } = {}) {
  const slug = appSlugFor(config);
  if (!isGitRepo(bookDir)) {
    throw new Error(NOT_A_REPO);
  }
  const { email, name } = signedInAuthor();

  log(`\nStarting a publish of '${MANUSCRIPT_BRANCH}' on GitHub...`);
  await runGit(bookDir, ["fetch", "origin", "--prune"], log);
  const leftOut = await unsharedDraftNotice(bookDir, config, draftBranchNameFor(name.firstName, name.lastName));
  const files = await workflowFilesFor(bookDir, MANUSCRIPT_BRANCH, false, log);
  if (!githubRepoFor(bookDir)) {
    throw new Error("This book's git origin isn't on GitHub, so availabooks.org can't publish it.");
  }
  await pushCommit(
    bookDir,
    {
      from: MANUSCRIPT_BRANCH,
      to: MANUSCRIPT_BRANCH,
      email,
      message: `Publish (${name.firstName} ${name.lastName})${Object.keys(files).length ? " and set up publishing from GitHub" : ""}`,
      files,
    },
    log,
  );
  const liveUrl = `${PUBLIC_SITE_ORIGIN}/${slug}/`;
  log(
    `Pushed. ${liveUrl} updates in a few minutes, once ${SITE_ACTIONS_URL} has rebuilt the site. ` +
      `A new book shows there only after it's added to ${SITE_CATALOG_URL}.`,
  );

  if (wait && fs.existsSync(path.join(bookDir, "interviews"))) {
    // A failure here leaves the book published and says how to retry.
    try {
      await deployInterviews(bookDir, config, log);
    } catch (error) {
      log(`\nWarning: ${error.message || error} Publish the interviews again to retry.`);
    }
  }
  if (leftOut) log(leftOut);
  return liveUrl;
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

/**
 * The scratch branch a branch is staged from: stage-manuscript, or
 * stage-<first>-<last> for draft-<first>-<last>. GitHub builds stage-*
 * branches as previews at stage-<name>.<project>.pages.dev.
 * @param {string} branch - MANUSCRIPT_BRANCH or a "draft-*" branch.
 */
function stageBranchFor(branch) {
  return `stage-${branch === MANUSCRIPT_BRANCH ? MANUSCRIPT_BRANCH : branch.replace(/^draft-/, "")}`;
}

/**
 * Stages `branch` online as an unlisted preview, without changing
 * availabooks.org/<slug>: saves the signed-in author's own draft first (when
 * that's the branch), pushes a fresh commit of it to its stage-* branch, and
 * waits for GitHub Actions to build and deploy it.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} branch - MANUSCRIPT_BRANCH or a "draft-*" branch name.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @returns {Promise<string>} The preview's URL.
 */
async function stagePreview(bookDir, config, branch, log) {
  const slug = appSlugFor(config);
  if (!isGitRepo(bookDir)) {
    throw new Error(NOT_A_REPO);
  }
  const { email, name } = signedInAuthor();
  if (branch === draftBranchNameFor(name.firstName, name.lastName)) {
    await ensureOnOwnDraftBranch(bookDir, name.firstName, name.lastName, log);
    await saveDraftToCloud(bookDir, email, branch, log);
  }

  const stageBranch = stageBranchFor(branch);
  log(`\nStaging '${branch}' on GitHub (branch ${stageBranch})...`);
  await runGit(bookDir, ["fetch", "origin", "--prune"], log);
  const files = await workflowFilesFor(bookDir, branch, true, log);
  await ensureRepositoryLinked(bookDir, slug, log);
  const sha = await pushCommit(
    bookDir,
    { from: branch, to: stageBranch, email, message: `Stage ${branch}`, force: true, files },
    log,
  );
  const run = await waitForRun(bookDir, slug, stageBranch, sha, log);
  return run.url;
}

module.exports = {
  pagesProjectNameFor,
  catalogEntryFor,
  appSlugFor,
  deployPreview,
  deployInterviews,
  stagePreview,
  stageBranchFor,
  waitForRun,
};
