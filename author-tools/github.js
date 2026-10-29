const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const { AVAILABOOKS_ORG } = require("./bookScaffold");

/**
 * Runs the GitHub CLI without a shell (so titles and usernames never need
 * quoting), echoing the command to log first when given. Resolves with
 * trimmed stdout; rejects with gh's own stderr on a non-zero exit.
 * @param {string[]} args
 * @param {(text: string) => void} [log]
 */
function runGh(args, log) {
  if (log) {
    log(`  $ gh ${args.join(" ")}`);
  }
  return new Promise((resolve, reject) => {
    execFile("gh", args, { windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(error.code === "ENOENT"
          ? "The GitHub CLI (gh) was not found on PATH. Install it from https://cli.github.com and reload the window."
          : String(stderr || "").trim() || error.message));
        return;
      }
      resolve(String(stdout || "").trim());
    });
  });
}

/**
 * The GitHub login gh is signed in as, or "" when gh is missing or signed
 * out.
 */
async function signedInGitHubUser() {
  try {
    return await runGh(["api", "user", "--jq", ".login"]);
  } catch {
    return "";
  }
}

/**
 * True when github.com/<repo> already exists (and is visible to gh's account).
 * @param {string} repo - "owner/repo".
 */
async function repoExists(repo) {
  try {
    await runGh(["repo", "view", repo, "--json", "name"]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates an empty repo under the availabooks org and returns its clone URL.
 * @param {string} name - Repo name (the book's slug).
 * @param {{ description: string, visibility: 'private'|'public' }} options
 * @param {(text: string) => void} log
 */
async function createOrgRepo(name, { description, visibility }, log) {
  await runGh(
    ["repo", "create", `${AVAILABOOKS_ORG}/${name}`, `--${visibility}`, "--description", description, "--disable-wiki"],
    log,
  );
  return `https://github.com/${AVAILABOOKS_ORG}/${name}.git`;
}

/**
 * Invites a GitHub user to a repo with write ("push") access — enough to
 * push draft branches and merge into manuscript. GitHub emails them the
 * invitation; nothing changes until they accept.
 * @param {string} repo - "owner/repo".
 * @param {string} username - GitHub login.
 * @param {(text: string) => void} log
 */
async function inviteCollaborator(repo, username, log) {
  await runGh(["api", "--method", "PUT", `repos/${repo}/collaborators/${username}`, "-f", "permission=push", "--silent"], log);
}

/**
 * "owner/repo" for a book clone's origin remote, read straight from
 * .git/config so it's cheap enough for every pushState — undefined when the
 * book isn't a clone of a GitHub repo.
 * @param {string} bookDir
 */
function githubRepoFor(bookDir) {
  let text;
  try {
    text = fs.readFileSync(path.join(bookDir, ".git", "config"), "utf8");
  } catch {
    return undefined;
  }
  const origin = /\[remote "origin"\][^[]*?url\s*=\s*(\S+)/.exec(text);
  if (!origin) {
    return undefined;
  }
  const match = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/i.exec(origin[1]);
  return match ? match[1] : undefined;
}

module.exports = {
  signedInGitHubUser,
  repoExists,
  createOrgRepo,
  inviteCollaborator,
  githubRepoFor,
};
