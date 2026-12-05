const { buildStaticSite } = require("./staticSite");
const { stagePreview } = require("./staticDeploy");
const { rememberStagedPreview } = require("./stagedPreviews");
const { manuscriptOutDirFor, draftOutDirForBranch } = require("./book");
const {
  MANUSCRIPT_BRANCH,
  isGitRepo,
  draftBranchNameFor,
  ensureOnOwnDraftBranch,
  checkoutForBuild,
  returnToOwnDraft,
} = require("./git");

/**
 * Builds the whole book from `target` ("manuscript" or a draft branch name)
 * into the matching output folder, returning that folder. For a book with no
 * git repo, `target`/`authorName` are ignored and the book builds straight
 * into manuscriptOutDirFor (its only output location).
 *
 * A branch other than the author's own is only ever checked out for the
 * duration of this function — the build runs inside a try/finally so a
 * thrown build error (e.g. a pandoc failure) can never strand the repo on
 * "manuscript" or a co-author's branch: returnToOwnDraft always runs before
 * this function returns or throws.
 * @param {string} bookDir
 * @param {object} config
 * @param {string} target - MANUSCRIPT_BRANCH or a "draft-*" branch name.
 * @param {{firstName: string, lastName: string} | undefined} authorName - Signed-in author, required when bookDir is git-backed.
 * @param {(text: string) => void} log
 * @param {{standalone?: boolean}} [buildOptions] - Passed to buildStaticSite.
 * @returns {Promise<{ outDir: string, chapterCount: number, assessmentCount: number }>}
 */
async function buildBranch(bookDir, config, target, authorName, log, buildOptions) {
  const build = async (outDir) => {
    const { chapterCount, assessmentCount } = await buildStaticSite(bookDir, config, outDir, log, undefined, buildOptions);
    log(`\nBuilt ${chapterCount} chapter page(s) into ${outDir}`);
    return { outDir, chapterCount, assessmentCount };
  };

  if (!isGitRepo(bookDir)) {
    return build(manuscriptOutDirFor(bookDir));
  }

  const ownBranch = draftBranchNameFor(authorName.firstName, authorName.lastName);
  if (target === ownBranch) {
    await ensureOnOwnDraftBranch(bookDir, authorName.firstName, authorName.lastName, log);
    return build(draftOutDirForBranch(bookDir, ownBranch));
  }

  const outDir = target === MANUSCRIPT_BRANCH ? manuscriptOutDirFor(bookDir) : draftOutDirForBranch(bookDir, target);
  const stashInfo = await checkoutForBuild(bookDir, target, log);
  try {
    return await build(outDir);
  } finally {
    await returnToOwnDraft(bookDir, authorName.firstName, authorName.lastName, log, stashInfo);
  }
}

/**
 * Builds `target` fresh (see buildBranch) and stages it online as a Cloudflare
 * Pages preview deployment on the same-named branch (see stagePreview);
 * availabooks.org/<slug> is left alone. A book without a git repo only has
 * the manuscript, so it stages there. Remembers the URL (see stagedPreviews.js).
 * @param {string} bookDir
 * @param {object} config
 * @param {string} target
 * @param {{firstName: string, lastName: string} | undefined} authorName
 * @param {(text: string) => void} log
 * @returns {Promise<{ url: string, branch: string, outDir: string, chapterCount: number, assessmentCount: number }>}
 */
async function buildAndStage(bookDir, config, target, authorName, log) {
  const built = await buildBranch(bookDir, config, target, authorName, log, { standalone: true });
  const branch = isGitRepo(bookDir) ? target : MANUSCRIPT_BRANCH;
  const url = await stagePreview(bookDir, config, built.outDir, branch, log);
  rememberStagedPreview(bookDir, branch, url);
  return { ...built, url, branch };
}

module.exports = { buildBranch, buildAndStage };
