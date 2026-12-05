const { randomBytes } = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

/**
 * Error from a non-zero git exit, carrying its captured stdout/stderr so
 * callers can pattern-match on it (e.g. "would be overwritten by checkout").
 */
class GitError extends Error {
  constructor(message, stdout, stderr) {
    super(message);
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

/**
 * Runs one git command in bookDir and resolves with its stdout, or rejects
 * with a GitError on a non-zero exit. No shell:true — args are passed as an
 * array and git is a normal PATH executable, so no quoting concerns.
 * @param {string} bookDir - Absolute path to the book folder (a git repo).
 * @param {string[]} args - git CLI arguments, e.g. ["status", "--porcelain"].
 * @param {(text: string) => void} [log] - Output sink for progress lines.
 * @param {Record<string, string>} [env] - Extra environment variables (e.g. GIT_INDEX_FILE).
 */
function runGit(bookDir, args, log, env) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd: bookDir, windowsHide: true, ...(env ? { env: { ...process.env, ...env } } : {}) });
    const stdoutChunks = [];
    const stderrChunks = [];

    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));

    child.on("error", (error) => {
      if (error.code === "ENOENT") {
        reject(new Error("git was not found on PATH. Install Git and reload the window."));
        return;
      }
      reject(error);
    });

    child.on("close", (code) => {
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (code !== 0) {
        reject(new GitError(`git ${args.join(" ")} exited with code ${code}: ${stderr.trim()}`, stdout, stderr));
        return;
      }
      if (log) {
        const line = args.join(" ");
        log(`  $ git ${line}`);
      }
      resolve(stdout);
    });
  });
}

/**
 * True when bookDir directly contains a .git folder (a book cloned from its
 * own dedicated GitHub repo, as opposed to a plain, non-versioned folder).
 * @param {string} bookDir - Absolute path to a book folder.
 */
function isGitRepo(bookDir) {
  return fs.existsSync(path.join(bookDir, ".git"));
}

/**
 * Clones url into a new folder named folderName inside parentDir (which
 * must already exist) — e.g. cloning a book's repo into an open
 * workspace's "books" folder for the "Add Book" flow.
 * @param {string} parentDir
 * @param {string} url
 * @param {string} folderName
 * @param {(text: string) => void} [log]
 */
async function cloneRepo(parentDir, url, folderName, log) {
  await runGit(parentDir, ["clone", url, folderName], log);
}

/**
 * Lowercases text and collapses every run of non-alphanumeric characters
 * into a single hyphen, trimming leading/trailing hyphens — used for both
 * draft branch names and draft folder names so they stay consistent.
 * @param {string} text
 */
function slug(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const MANUSCRIPT_BRANCH = "manuscript";

/**
 * The signed-in author's draft branch name, e.g. "draft-gove-allen".
 * @param {string} firstName
 * @param {string} lastName
 */
function draftBranchNameFor(firstName, lastName) {
  return `draft-${slug(firstName)}-${slug(lastName)}`;
}

/**
 * True when a local branch with this name already exists.
 * @param {string} bookDir
 * @param {string} branch
 */
async function localBranchExists(bookDir, branch) {
  try {
    await runGit(bookDir, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when a branch with this name exists on the already-fetched origin.
 * @param {string} bookDir
 * @param {string} branch
 */
async function remoteBranchExists(bookDir, branch) {
  try {
    await runGit(bookDir, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

/**
 * The branch currently checked out in bookDir.
 * @param {string} bookDir
 */
async function currentBranch(bookDir) {
  const stdout = await runGit(bookDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return stdout.trim();
}

/**
 * Idempotent, local-only (no fetch): ensures the "manuscript" branch exists
 * and returns without switching to it if it's not already checked out —
 * callers that need to *be on* manuscript call this first, then checkout it
 * themselves once it's guaranteed to exist. Creates it from the already-known
 * `origin/manuscript` if this clone has one, else from current HEAD (covers a
 * book repo that hasn't been migrated to a "manuscript" branch yet).
 * @param {string} bookDir
 * @param {(text: string) => void} [log]
 */
async function ensureManuscriptBranch(bookDir, log) {
  if (await localBranchExists(bookDir, MANUSCRIPT_BRANCH)) {
    return;
  }
  if (await remoteBranchExists(bookDir, MANUSCRIPT_BRANCH)) {
    await runGit(bookDir, ["branch", MANUSCRIPT_BRANCH, `origin/${MANUSCRIPT_BRANCH}`], log);
    return;
  }
  const current = await currentBranch(bookDir);
  await runGit(bookDir, ["branch", MANUSCRIPT_BRANCH, current], log);
  if (log) {
    log(`  Created '${MANUSCRIPT_BRANCH}' from '${current}' (no manuscript branch existed yet).`);
  }
}

/**
 * Idempotent, local-only (no fetch): ensures the signed-in author's own
 * draft branch exists, creating it from "manuscript"'s current tip when it
 * must be created fresh (never from whatever happens to be checked out).
 * Does not switch to it — see ensureDraftBranch's caller in extension.js,
 * which checks out afterward.
 * @param {string} bookDir
 * @param {string} firstName
 * @param {string} lastName
 * @param {(text: string) => void} [log]
 */
async function ensureDraftBranchExists(bookDir, firstName, lastName, log) {
  const branch = draftBranchNameFor(firstName, lastName);
  if (await localBranchExists(bookDir, branch)) {
    return branch;
  }
  if (await remoteBranchExists(bookDir, branch)) {
    await runGit(bookDir, ["branch", branch, `origin/${branch}`], log);
    return branch;
  }
  await ensureManuscriptBranch(bookDir, log);
  await runGit(bookDir, ["branch", branch, MANUSCRIPT_BRANCH], log);
  if (log) {
    log(`  Created your draft branch '${branch}' from '${MANUSCRIPT_BRANCH}'.`);
  }
  return branch;
}

/**
 * Ensures both "manuscript" and the signed-in author's draft branch exist,
 * then checks out the draft branch — the state an author should always be
 * editing in. Safe to call repeatedly (a no-op checkout once already there).
 * @param {string} bookDir
 * @param {string} firstName
 * @param {string} lastName
 * @param {(text: string) => void} [log]
 */
async function ensureOnOwnDraftBranch(bookDir, firstName, lastName, log) {
  await ensureManuscriptBranch(bookDir, log);
  const branch = await ensureDraftBranchExists(bookDir, firstName, lastName, log);
  if ((await currentBranch(bookDir)) !== branch) {
    await runGit(bookDir, ["checkout", branch], log);
  }
  return branch;
}

/**
 * Stashes any uncommitted changes (including untracked files) before a
 * temporary checkout elsewhere. Without this, checking out a branch whose
 * *committed* version of a dirty file happens to match the current branch's
 * committed version leaves that dirty content sitting in the working tree
 * unchanged — silently leaking an author's uncommitted draft edits into a
 * manuscript/co-author preview build. No-ops (and reports no stash) on an
 * already-clean tree.
 * @param {string} bookDir
 * @param {(text: string) => void} [log]
 */
async function stashIfDirty(bookDir, log) {
  const status = await runGit(bookDir, ["status", "--porcelain"]);
  if (!status.trim()) {
    return false;
  }
  await runGit(bookDir, ["stash", "push", "--include-untracked", "-m", "author-tools: temporary preview stash"], log);
  return true;
}

/**
 * Restores a stash created by stashIfDirty, once safely back on the branch
 * it was taken from. No-ops when stashed is falsy.
 * @param {string} bookDir
 * @param {boolean} stashed
 * @param {(text: string) => void} [log]
 */
async function popStashIfNeeded(bookDir, stashed, log) {
  if (!stashed) {
    return;
  }
  await runGit(bookDir, ["stash", "pop"], log);
}

/**
 * Checks out the author's own draft branch — called at the end of every flow
 * that had to switch away (building someone else's preview, publishing) so
 * the repo is never left sitting on "manuscript" or a co-author's branch.
 * @param {string} bookDir
 * @param {string} firstName
 * @param {string} lastName
 * @param {(text: string) => void} [log]
 * @param {{ stashed?: boolean }} [stashInfo] - Result of the checkoutForBuild
 *   call this pairs with, so any stashed dirty changes are restored once
 *   safely back on this same branch.
 */
async function returnToOwnDraft(bookDir, firstName, lastName, log, stashInfo) {
  const branch = draftBranchNameFor(firstName, lastName);
  if ((await currentBranch(bookDir)) !== branch) {
    await runGit(bookDir, ["checkout", branch], log);
  }
  await popStashIfNeeded(bookDir, stashInfo && stashInfo.stashed, log);
}

/**
 * Parses "draft-first-last" into a Title Case display name, e.g.
 * "draft-gove-allen" -> "Gove Allen". Falls back to the raw branch name for
 * anything that doesn't fit the pattern.
 * @param {string} branch
 */
function displayNameForDraftBranch(branch) {
  const match = /^draft-(.+)$/.exec(branch);
  if (!match) {
    return branch;
  }
  return match[1]
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/**
 * Fetches origin, then lists every "draft-*" branch found there — the set of
 * co-authors with at least one saved draft — as
 * { branch, displayName }[], for the "Preview and Publish" branch picker.
 * @param {string} bookDir
 * @param {(text: string) => void} [log]
 */
async function listRemoteDraftBranches(bookDir, log) {
  await runGit(bookDir, ["fetch", "origin", "--prune"], log);
  const stdout = await runGit(bookDir, ["for-each-ref", "--format=%(refname:short)", "refs/remotes/origin/draft-*"]);
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((ref) => ref.replace(/^origin\//, ""))
    .map((branch) => ({ branch, displayName: displayNameForDraftBranch(branch) }));
}

/**
 * Used by "Build Preview" for any target that isn't the author's own current
 * branch ("manuscript", or a co-author's draft): stashes any dirty changes
 * (see stashIfDirty — without this, an uncommitted edit whose *committed*
 * content matches the target branch would silently leak into that build),
 * fetches, then force-syncs a local branch of the same name to match origin
 * exactly. Safe because this tool only ever *reads* branches other than the
 * author's own — nothing here ever pushes over someone else's work.
 * @param {string} bookDir
 * @param {string} targetBranch
 * @param {(text: string) => void} [log]
 * @returns {Promise<{ stashed: boolean }>} Pass this to returnToOwnDraft afterward.
 */
async function checkoutForBuild(bookDir, targetBranch, log) {
  const stashed = await stashIfDirty(bookDir, log);
  await runGit(bookDir, ["fetch", "origin", "--prune"], log);
  await runGit(bookDir, ["checkout", "-B", targetBranch, `origin/${targetBranch}`], log);
  return { stashed };
}

/**
 * Abandons all uncommitted changes (modified tracked files and new untracked
 * files) in bookDir. Callers must have already verified the repo is checked
 * out on the caller's own draft branch — this never touches "manuscript" or
 * another author's branch.
 * @param {string} bookDir
 * @param {(text: string) => void} [log]
 */
async function discardDraft(bookDir, log) {
  await runGit(bookDir, ["reset", "--hard", "HEAD"], log);
  await runGit(bookDir, ["clean", "-fd"], log);
}

/**
 * git -c user.name=<email> -c user.email=<email> ...rest — overrides the
 * commit identity for one invocation so history attributes to the signed-in
 * Availabooks author regardless of this machine's own global git config.
 * @param {string} email
 * @param {string[]} args
 */
function withIdentity(email, args) {
  return [`-c`, `user.name=${email}`, `-c`, `user.email=${email}`, ...args];
}

/**
 * Commits any dirty working-tree changes on the author's own draft branch
 * (if there are any) and pushes it to origin. Returns whether anything was
 * actually committed, so callers can log a clean "nothing to save" line.
 * @param {string} bookDir
 * @param {string} email - Signed-in author's email, used as the commit identity.
 * @param {string} branch - The author's own draft branch (must already be checked out).
 * @param {(text: string) => void} [log]
 */
async function saveDraftToCloud(bookDir, email, branch, log) {
  const status = await runGit(bookDir, ["status", "--porcelain"]);
  let committed = false;
  if (status.trim()) {
    await runGit(bookDir, withIdentity(email, ["add", "-A"]), log);
    const message = `Draft update — ${new Date().toISOString()}`;
    await runGit(bookDir, withIdentity(email, ["commit", "-m", message]), log);
    committed = true;
  }
  await runGit(bookDir, ["push", "-u", "origin", branch], log);
  return committed;
}

/**
 * Bootstraps a freshly scaffolded book's very first commit: commits the
 * scaffolded working-tree files directly on whatever's currently checked
 * out first — a brand-new GitHub repo can have zero commits (not even a
 * README), which leaves HEAD unresolvable ("ambiguous argument 'HEAD'")
 * until something is committed, so branch creation can't come first here
 * the way ensureOnOwnDraftBranch normally assumes. Once that commit exists,
 * creates the signed-in author's draft branch and "manuscript" from it,
 * pushes the draft, then fast-forwards "manuscript" to match and pushes
 * that too.
 *
 * Only used for a book's true first commit, when `origin/manuscript`
 * doesn't exist yet — mergeDraftToManuscript can't be reused here since it
 * does `git reset --hard origin/manuscript`, which requires that ref to
 * already exist.
 * @param {string} bookDir
 * @param {string} email - Signed-in author's email, used as the commit identity.
 * @param {string} firstName
 * @param {string} lastName
 * @param {(text: string) => void} [log]
 */
async function initializeManuscriptBranch(bookDir, email, firstName, lastName, log) {
  await runGit(bookDir, withIdentity(email, ["add", "-A"]), log);
  await runGit(bookDir, withIdentity(email, ["commit", "-m", "Initialize book"]), log);

  const draftBranch = await ensureOnOwnDraftBranch(bookDir, firstName, lastName, log);
  await saveDraftToCloud(bookDir, email, draftBranch, log);

  await runGit(bookDir, ["checkout", MANUSCRIPT_BRANCH], log);
  await runGit(bookDir, withIdentity(email, ["merge", "--ff-only", draftBranch]), log);
  await runGit(bookDir, ["push", "-u", "origin", MANUSCRIPT_BRANCH], log);
  await runGit(bookDir, ["checkout", draftBranch], log);
}

/**
 * Turns a freshly written (not yet versioned) book folder into a repo on
 * "manuscript", commits everything as "Initialize book", and pushes it to
 * remoteUrl — an admin's "New Availabook". Unlike initializeManuscriptBranch
 * it pushes no draft branch, so manuscript is the only branch on GitHub
 * (and therefore the repo's default); authors' draft branches get created
 * from it as usual once they open the book.
 * @param {string} bookDir
 * @param {string} remoteUrl
 * @param {string} email - Signed-in admin's email, used as the commit identity.
 * @param {(text: string) => void} [log]
 */
async function initializeNewRepo(bookDir, remoteUrl, email, log) {
  await runGit(bookDir, ["init", "-b", MANUSCRIPT_BRANCH], log);
  await runGit(bookDir, withIdentity(email, ["add", "-A"]), log);
  await runGit(bookDir, withIdentity(email, ["commit", "-m", "Initialize book"]), log);
  await runGit(bookDir, ["remote", "add", "origin", remoteUrl], log);
  await runGit(bookDir, ["push", "-u", "origin", MANUSCRIPT_BRANCH], log);
}

/**
 * Chapter/file titles for a merge-conflict summary: maps each conflicting
 * path to a human label (a chapter's title from config, or the bare filename
 * for anything else, e.g. config.json itself).
 * @param {string[]} paths - Repo-relative conflicting paths (as `git diff --name-only` reports).
 * @param {object} config - Parsed config.json (chapter titles come from its "versions", when present).
 */
function labelConflictingPaths(paths, config) {
  const chaptersById = new Map();
  for (const version of Object.values(config.versions || {})) {
    for (const chapter of version.chapters || []) {
      chaptersById.set(chapter.id, chapter.title);
    }
  }
  return paths.map((filePath) => {
    const base = path.basename(filePath, path.extname(filePath));
    const match = [...chaptersById.keys()].find((id) => base.endsWith(id));
    return { path: filePath, label: match ? chaptersById.get(match) : filePath };
  });
}

/**
 * Repo-relative paths git currently considers unmerged (mid-conflict).
 * @param {string} bookDir
 */
async function unmergedPaths(bookDir) {
  const stdout = await runGit(bookDir, ["diff", "--name-only", "--diff-filter=U"]);
  return stdout.split("\n").map((line) => line.trim()).filter(Boolean);
}

/**
 * Resolves every currently-unmerged path in favor of one side ("theirs" = the
 * branch being merged in, i.e. the draft; "ours" = the branch already checked
 * out, i.e. manuscript) and finalizes the merge commit. Handles the add/
 * delete-type conflicts a plain `-X ours/theirs` strategy option can't reach,
 * by explicitly checking out or removing each path.
 * @param {string} bookDir
 * @param {"ours" | "theirs"} side
 * @param {(text: string) => void} [log]
 */
async function resolveUnmergedPaths(bookDir, side, log) {
  const paths = await unmergedPaths(bookDir);
  for (const filePath of paths) {
    try {
      await runGit(bookDir, ["checkout", `--${side}`, "--", filePath], log);
      await runGit(bookDir, ["add", "--", filePath], log);
    } catch {
      // The chosen side deleted this path — checkout --ours/--theirs has
      // nothing to restore, so remove it instead.
      await runGit(bookDir, ["rm", "-f", "--", filePath], log);
    }
  }
  await runGit(bookDir, ["commit", "--no-edit"], log);
}

/**
 * Finishes a successful (already-merged, already-committed) merge into
 * manuscript: pushes it, fast-forwards the author's draft branch onto the
 * new manuscript tip (always a clean fast-forward, since manuscript's new
 * tip has the draft branch's pre-merge tip as a parent), and pushes the
 * draft branch too.
 * @param {string} bookDir
 * @param {string} draftBranch
 * @param {(text: string) => void} [log]
 */
async function finishMerge(bookDir, draftBranch, log) {
  await runGit(bookDir, ["push", "origin", MANUSCRIPT_BRANCH], log);
  await runGit(bookDir, ["checkout", draftBranch], log);
  await runGit(bookDir, ["merge", "--ff-only", MANUSCRIPT_BRANCH], log);
  await runGit(bookDir, ["push", "origin", draftBranch], log);
}

/**
 * Merges the signed-in author's draft branch into "manuscript" and pushes it
 * — this is what shares her work with co-authors. Always saves-to-cloud
 * first (commits + pushes the draft branch), so the draft is on GitHub
 * before the merge is attempted either way.
 *
 * On a clean merge, returns { conflict: false }. On a real conflict, leaves
 * the repo mid-merge on "manuscript" and returns
 * { conflict: true, files: {path, label}[], resolve }, where `resolve` is a
 * closure the caller invokes with the author's choice:
 * - "abort": aborts the merge, returns to the draft branch, nothing else changes.
 * - "draft": keeps the draft's text for every conflicting file, then finishes the merge.
 * - "manuscript": keeps manuscript's text for every conflicting file, then finishes the merge.
 *
 * Any unexpected failure aborts an in-progress merge and always returns to
 * the author's own draft branch before rethrowing.
 * @param {string} bookDir
 * @param {string} email
 * @param {string} firstName
 * @param {string} lastName
 * @param {object} config - Parsed config.json, for labeling conflicts by chapter title.
 * @param {(text: string) => void} [log]
 */
async function mergeDraftToManuscript(bookDir, email, firstName, lastName, config, log) {
  const draftBranch = draftBranchNameFor(firstName, lastName);
  let mergeStarted = false;
  try {
    // Never trust that the caller already left the repo on the draft branch
    // (e.g. the author may have switched to "manuscript" herself via VS
    // Code's own Source Control view since the last interaction) — without
    // this, saveDraftToCloud below would commit+push whatever's currently
    // checked out under the draft branch's name.
    await ensureOnOwnDraftBranch(bookDir, firstName, lastName, log);
    await saveDraftToCloud(bookDir, email, draftBranch, log);

    await runGit(bookDir, ["fetch", "origin", "--prune"], log);
    await runGit(bookDir, ["checkout", MANUSCRIPT_BRANCH], log);
    await runGit(bookDir, ["reset", "--hard", `origin/${MANUSCRIPT_BRANCH}`], log);

    mergeStarted = true;
    try {
      await runGit(bookDir, withIdentity(email, ["merge", "--no-edit", draftBranch]), log);
    } catch (mergeError) {
      const paths = await unmergedPaths(bookDir);
      if (paths.length === 0) {
        throw mergeError;
      }
      const files = labelConflictingPaths(paths, config);
      return {
        conflict: true,
        files,
        resolve: async (choice) => {
          try {
            if (choice === "abort") {
              await runGit(bookDir, ["merge", "--abort"], log);
              await runGit(bookDir, ["checkout", draftBranch], log);
              return { conflict: false, aborted: true };
            }
            const side = choice === "draft" ? "theirs" : "ours";
            await resolveUnmergedPaths(bookDir, side, log);
            await finishMerge(bookDir, draftBranch, log);
            return { conflict: false, aborted: false };
          } catch (resolveError) {
            try {
              await runGit(bookDir, ["merge", "--abort"]);
            } catch {
              // Nothing to abort, or already clean — fine either way.
            }
            try {
              await runGit(bookDir, ["checkout", draftBranch]);
            } catch {
              // Best-effort — surface the original error either way.
            }
            throw new Error(`Could not finish merging your draft into manuscript: ${resolveError.message || resolveError}`);
          }
        },
      };
    }
    mergeStarted = false;

    await finishMerge(bookDir, draftBranch, log);
    return { conflict: false };
  } catch (error) {
    if (mergeStarted) {
      try {
        await runGit(bookDir, ["merge", "--abort"]);
      } catch {
        // Nothing to abort, or already clean — fine either way.
      }
    }
    try {
      await runGit(bookDir, ["checkout", draftBranch]);
    } catch {
      // Best-effort — surface the original error either way.
    }
    throw new Error(`Could not merge your draft into manuscript: ${error.message || error}`);
  }
}

/**
 * The tree of `commit` with `files` (repo path -> text) added or replaced,
 * built in a throwaway index so the working tree and the real index are
 * never touched.
 * @param {string} bookDir
 * @param {string} commit
 * @param {Record<string, string>} files
 * @returns {Promise<string>} The new tree's id.
 */
async function treeWithFiles(bookDir, commit, files) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "availabooks-tree-"));
  const env = { GIT_INDEX_FILE: path.join(scratch, "index") };
  try {
    await runGit(bookDir, ["read-tree", `${commit}^{tree}`], undefined, env);
    for (const [filePath, text] of Object.entries(files)) {
      const source = path.join(scratch, "blob");
      fs.writeFileSync(source, text, "utf8");
      const blob = (await runGit(bookDir, ["hash-object", "-w", source])).trim();
      await runGit(bookDir, ["update-index", "--add", "--cacheinfo", `100644,${blob},${filePath}`], undefined, env);
    }
    return (await runGit(bookDir, ["write-tree"], undefined, env)).trim();
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Pushes one fresh commit to `to`, with origin/<from> as its parent: the same
 * files, plus any in `files` (repo path -> text), such as the publish
 * workflow when a book isn't set up yet. Pushing a commit is what starts the
 * shared publish workflow (availabooks/book-ci), so this starts exactly one
 * run even when nothing new was merged, and the returned sha is how the
 * author tools recognise that run's result. With `force`, `to` is
 * overwritten (stage-* branches are scratch).
 * @param {string} bookDir
 * @param {{ from: string, to: string, email: string, message: string, force?: boolean, files?: Record<string, string> }} options
 * @param {(text: string) => void} [log]
 * @returns {Promise<string>} The pushed commit's sha.
 */
async function pushFreshCommit(bookDir, { from, to, email, message, force = false, files = {} }, log) {
  await runGit(bookDir, ["fetch", "origin", "--prune"], log);
  const parent = (await runGit(bookDir, ["rev-parse", `origin/${from}`])).trim();
  const tree = Object.keys(files).length ? await treeWithFiles(bookDir, parent, files) : `${parent}^{tree}`;
  // Same files, parent, author and second would otherwise give the same sha
  // twice, and pushing a commit the branch already has starts no run.
  const unique = `Publish-Run: ${new Date().toISOString()} ${randomBytes(4).toString("hex")}`;
  const sha = (
    await runGit(
      bookDir,
      withIdentity(email, ["commit-tree", tree, "-p", parent, "-m", message, "-m", unique]),
    )
  ).trim();
  await runGit(bookDir, ["push", "origin", `${force ? "+" : ""}${sha}:refs/heads/${to}`], log);
  return sha;
}

/**
 * A file's text as of origin/<branch>, or null when it isn't there. Needs a
 * fetch first to be current.
 * @param {string} bookDir
 * @param {string} branch
 * @param {string} filePath - Path inside the repo, with forward slashes.
 */
async function remoteFileText(bookDir, branch, filePath) {
  try {
    return await runGit(bookDir, ["show", `origin/${branch}:${filePath}`]);
  } catch {
    return null;
  }
}

/**
 * Files on the author's own draft that the manuscript doesn't have yet: what
 * a plain publish leaves out. Counts commits on the draft since it last met
 * the manuscript (so a co-author's newer manuscript edits don't count) and,
 * when the draft is checked out, uncommitted and untracked files. Expects a
 * fresh fetch of origin/manuscript.
 * @param {string} bookDir
 * @param {string} draftBranch - The author's draft-<first>-<last> branch.
 * @returns {Promise<string[]>} Repo-relative paths, sorted; empty when none.
 */
async function unsharedDraftPaths(bookDir, draftBranch) {
  const paths = new Set();
  const lines = (stdout) => stdout.split("\n").map((line) => line.trim()).filter(Boolean);
  const draftRef = (await localBranchExists(bookDir, draftBranch))
    ? `refs/heads/${draftBranch}`
    : (await remoteBranchExists(bookDir, draftBranch)) ? `refs/remotes/origin/${draftBranch}` : null;
  if (draftRef && (await remoteBranchExists(bookDir, MANUSCRIPT_BRANCH))) {
    const committed = await runGit(bookDir, ["diff", "--name-only", `refs/remotes/origin/${MANUSCRIPT_BRANCH}...${draftRef}`]);
    lines(committed).forEach((filePath) => paths.add(filePath));
  }
  if ((await currentBranch(bookDir)) === draftBranch) {
    lines(await runGit(bookDir, ["diff", "--name-only", "HEAD"])).forEach((filePath) => paths.add(filePath));
    lines(await runGit(bookDir, ["ls-files", "--others", "--exclude-standard"])).forEach((filePath) => paths.add(filePath));
  }
  return [...paths].sort();
}

module.exports = {
  GitError,
  MANUSCRIPT_BRANCH,
  isGitRepo,
  cloneRepo,
  slug,
  draftBranchNameFor,
  currentBranch,
  ensureOnOwnDraftBranch,
  initializeManuscriptBranch,
  initializeNewRepo,
  returnToOwnDraft,
  listRemoteDraftBranches,
  checkoutForBuild,
  discardDraft,
  saveDraftToCloud,
  mergeDraftToManuscript,
  pushFreshCommit,
  remoteFileText,
  runGit,
  unsharedDraftPaths,
  labelConflictingPaths,
};
