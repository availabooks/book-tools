const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const authClient = require("availabooks-author-core/authClient");
const { findBooks, readConfig } = require("availabooks-author-core/book");
const { isGitRepo, ensureOnOwnDraftBranch, draftBranchNameFor, MANUSCRIPT_BRANCH } = require("availabooks-author-core/git");
const session = require("./session");
const { CliError, usageError, notSignedIn } = require("./output");

/**
 * Best-effort: opens `url` in this machine's default browser. Never throws —
 * the URL is always printed too, for an agent driving a browser some other way.
 * @param {string} url
 */
function openInBrowser(url) {
  const [command, args] =
    process.platform === "darwin" ? ["open", [url]]
      : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The printed URL is the fallback.
  }
}

/**
 * Sets up sign-in for this process. API calls never start a browser sign-in
 * on their own (autoSignIn: false) — they fail with a "run availabooks login"
 * hint instead, so a command never hangs waiting on a browser.
 * @param {{ log: (text: string) => void }} out
 * @param {{ browser?: boolean, onUrl?: (url: string) => void }} [options]
 */
function initAuth(out, options = {}) {
  authClient.init({
    secrets: session.secrets,
    state: session.state,
    returnTo: "your terminal",
    autoSignIn: false,
    async openUrl(url) {
      if (options.onUrl) {
        options.onUrl(url);
      } else {
        out.log(`\nOpen this URL to sign in to Availabooks:\n\n  ${url}\n\nWaiting for the browser (up to 5 minutes)...`);
      }
      if (options.browser !== false) {
        openInBrowser(url);
      }
      return true;
    },
  });
}

/** Maps core's NotSignedInError to the CLI's exit-code-4 error; passes others through. */
function translateAuthError(error) {
  if (error && error.name === "NotSignedInError") {
    return notSignedIn(error.message);
  }
  return error;
}

/**
 * The book folder a command works on: --book if given; otherwise the nearest
 * folder at or above the current directory with a config.json; otherwise the
 * only book under ./ or ./books/.
 * @param {string | undefined} bookFlag
 * @returns {{ bookDir: string, config: object }}
 */
function resolveBook(bookFlag) {
  let bookDir;
  if (bookFlag) {
    bookDir = path.resolve(bookFlag);
    if (!fs.existsSync(path.join(bookDir, "config.json"))) {
      throw usageError(`${bookDir} isn't a book folder (no config.json).`);
    }
  } else {
    for (let dir = process.cwd(); ; dir = path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, "config.json")) && fs.existsSync(path.join(dir, "chapters"))) {
        bookDir = dir;
        break;
      }
      if (path.dirname(dir) === dir) {
        break;
      }
    }
    if (!bookDir) {
      const books = findBooks([process.cwd()]);
      if (books.length === 1) {
        bookDir = books[0].path;
      } else if (books.length > 1) {
        throw usageError(
          `Found ${books.length} books here; say which one with --book.`,
          `Books: ${books.map((b) => path.relative(process.cwd(), b.path) || ".").join(", ")}`,
        );
      } else {
        throw usageError(
          "No book found: run this inside a book folder (one with config.json and chapters/), or pass --book <path>.",
          "To start a new book, an admin creates its repo; clone it and open its folder.",
        );
      }
    }
  }
  const config = readConfig(bookDir);
  if (!config) {
    throw new CliError(`Couldn't read ${path.join(bookDir, "config.json")} — is it valid JSON?`, {
      hint: "Run `availabooks check` to see where.",
    });
  }
  return { bookDir, config };
}

/**
 * The signed-in author's { firstName, lastName }, which names their draft
 * branch. Only needed for a git-backed book; fetched from the server once if
 * the cache doesn't have it yet.
 * @param {string} bookDir
 * @param {(text: string) => void} log
 */
async function authorNameFor(bookDir, log) {
  if (!isGitRepo(bookDir)) {
    return undefined;
  }
  if (!authClient.signedInEmail()) {
    throw notSignedIn("This book uses git drafts, which are named after you — sign in first.");
  }
  let name = authClient.signedInName();
  if (!name || !name.firstName || !name.lastName) {
    try {
      name = await authClient.getProfile(log);
    } catch (error) {
      throw translateAuthError(error);
    }
  }
  if (!name || !name.firstName || !name.lastName) {
    throw new CliError("Your Availabooks profile has no first and last name, which your draft branch is named after.", {
      hint: "Add your name to your profile at availabooks.org, then run `availabooks login` again.",
    });
  }
  return name;
}

/**
 * For a git-backed book: makes sure the author is on their own draft branch
 * (the extension does this before every edit, so edits never land on
 * manuscript or a co-author's branch). Returns their name, or undefined for
 * a book with no git repo.
 * @param {string} bookDir
 * @param {{ log: (text: string) => void }} out
 */
async function ensureDraft(bookDir, out) {
  const name = await authorNameFor(bookDir, out.log);
  if (name) {
    await ensureOnOwnDraftBranch(bookDir, name.firstName, name.lastName, out.log);
  }
  return name;
}

/** Throws the exit-code-4 error unless signed in; returns the account email. */
function requireSignedIn(message = "Sign in first.") {
  const email = authClient.signedInEmail();
  if (!email) {
    throw notSignedIn(message);
  }
  return email;
}

/**
 * Which branch a command works on, from --branch: "mine" (default) is the
 * author's own draft, "manuscript" the shared one, "draft-<name>" a
 * co-author's. A book with no git repo only has its working folder.
 * @param {string} bookDir
 * @param {string | undefined} branchFlag
 * @param {{ log: (text: string) => void }} out
 * @returns {Promise<{ target: string, authorName: object | undefined }>}
 */
async function resolveTarget(bookDir, branchFlag, out) {
  if (!isGitRepo(bookDir)) {
    if (branchFlag && branchFlag !== MANUSCRIPT_BRANCH && branchFlag !== "mine") {
      throw usageError("This book has no git repo, so there are no branches to choose from.");
    }
    return { target: MANUSCRIPT_BRANCH, authorName: undefined };
  }
  const authorName = await authorNameFor(bookDir, out.log);
  const requested = branchFlag || "mine";
  const target = requested === "mine" ? draftBranchNameFor(authorName.firstName, authorName.lastName) : requested;
  if (target !== MANUSCRIPT_BRANCH && !/^draft-[a-z0-9-]+$/.test(target)) {
    throw usageError(`--branch must be mine, ${MANUSCRIPT_BRANCH}, or draft-<name>; got '${requested}'.`);
  }
  return { target, authorName };
}

/**
 * What every command that edits the book starts with: finds the book, sets up
 * sign-in, and (for a git-backed book) switches to the author's own draft
 * branch first, as the extension does, so edits never land on another branch.
 * @param {object} flags
 * @param {{ log: (text: string) => void }} out
 */
async function prepareEdit(flags, out) {
  const { bookDir, config } = resolveBook(flags.book);
  initAuth(out);
  await ensureDraft(bookDir, out);
  return { bookDir, config };
}

module.exports = { prepareEdit, initAuth, translateAuthError, resolveBook, authorNameFor, openInBrowser, ensureDraft, requireSignedIn, resolveTarget };
