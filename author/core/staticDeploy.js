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
  MANUSCRIPT_BRANCH,
} = require("./git");
const { githubRepoFor } = require("./github");
const authClient = require("./authClient");
const { publishInterviews } = require("./epicInterviews");

// Cloudflare Pages project names: lowercase letters, digits, hyphens; can't
// start/end with a hyphen.
const PROJECT_NAME_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

// The book's own workflow file, which calls availabooks/book-ci.
const WORKFLOW_FILE = ".github/workflows/publish.yml";
const SHARED_WORKFLOW = "availabooks/book-ci/.github/workflows/publish.yml";

// How long publish/stage wait for GitHub Actions, and how often they ask.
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
 * Why this book can't publish (or, with `staging`, stage) from GitHub Actions
 * as of origin/<branch>, or null when it can. Needs a fetch first.
 * @param {string} bookDir
 * @param {string} branch
 * @param {boolean} staging
 */
async function ciProblem(bookDir, branch, staging) {
  if (!isGitRepo(bookDir)) {
    return "This book isn't a git repository. Books publish from GitHub now, so it needs one: ask an AvailaBooks superuser to set it up (`availabooks admin repo`).";
  }
  const workflow = await remoteFileText(bookDir, branch, WORKFLOW_FILE);
  if (workflow === null || !workflow.includes(SHARED_WORKFLOW)) {
    return `'${branch}' has no ${WORKFLOW_FILE} that calls ${SHARED_WORKFLOW}, so GitHub can't publish it. Run \`availabooks ci setup\`, then \`availabooks ci link\`, then merge into manuscript.`;
  }
  if (staging && !/["']?stage-\*["']?/.test(workflow)) {
    return `'${branch}''s ${WORKFLOW_FILE} doesn't build stage-* branches yet. Run \`availabooks ci setup --force\` and merge it into manuscript (then into your draft), or use \`availabooks build\` and \`serve\` meanwhile.`;
  }
  return null;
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
 * Publishes the shared "manuscript" branch — never a draft — to
 * availabooks.com/<slug>. The book's GitHub repository does the build and
 * deploy (availabooks/book-ci): this pushes one fresh commit to manuscript,
 * which starts the run, waits for the run's result, then publishes the
 * chapter interviews to EPIC, which link from the chapters.
 *
 * To publish your own work, merge it into manuscript first
 * (publishFlow.shareBeforePublish). Nothing builds or deploys on this
 * computer, and no Cloudflare credential ever reaches it.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {{ wait?: boolean }} [options] - wait: false returns once the run has started.
 * @returns {Promise<string | null>} The live URL, or null without waiting.
 */
async function deployPreview(bookDir, config, log, { wait = true } = {}) {
  const slug = appSlugFor(config);
  if (!isGitRepo(bookDir)) {
    throw new Error(await ciProblem(bookDir, MANUSCRIPT_BRANCH, false));
  }
  const { email, name } = signedInAuthor();

  await runGit(bookDir, ["fetch", "origin", "--prune"], log);
  const problem = await ciProblem(bookDir, MANUSCRIPT_BRANCH, false);
  if (problem) {
    throw new Error(problem);
  }

  log(`\nStarting a publish of '${MANUSCRIPT_BRANCH}' on GitHub...`);
  const sha = await pushFreshCommit(
    bookDir,
    { from: MANUSCRIPT_BRANCH, to: MANUSCRIPT_BRANCH, email, message: `Publish (${name.firstName} ${name.lastName})` },
    log,
  );
  if (!wait) {
    log(`Publishing on GitHub Actions: ${actionsUrlFor(bookDir)}`);
    return null;
  }

  const run = await waitForRun(bookDir, slug, MANUSCRIPT_BRANCH, sha, log);
  log(`\nPublished: ${run.url}`);

  if (fs.existsSync(path.join(bookDir, "interviews"))) {
    // A failure here leaves the book published and says how to retry.
    try {
      await deployInterviews(bookDir, config, log);
    } catch (error) {
      log(`\nWarning: ${error.message || error} Publish the interviews again to retry.`);
    }
  }
  return run.url;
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
 * availabooks.com/<slug>: saves the signed-in author's own draft first (when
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
    throw new Error(await ciProblem(bookDir, branch, true));
  }
  const { email, name } = signedInAuthor();
  if (branch === draftBranchNameFor(name.firstName, name.lastName)) {
    await ensureOnOwnDraftBranch(bookDir, name.firstName, name.lastName, log);
    await saveDraftToCloud(bookDir, email, branch, log);
  }

  await runGit(bookDir, ["fetch", "origin", "--prune"], log);
  const problem = await ciProblem(bookDir, branch, true);
  if (problem) {
    throw new Error(problem);
  }

  const stageBranch = stageBranchFor(branch);
  log(`\nStaging '${branch}' on GitHub (branch ${stageBranch})...`);
  const sha = await pushFreshCommit(
    bookDir,
    { from: branch, to: stageBranch, email, message: `Stage ${branch}`, force: true },
    log,
  );
  const run = await waitForRun(bookDir, slug, stageBranch, sha, log);
  log(`\nStaged: ${run.url} (availabooks.com/${slug}/ is unchanged)`);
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
