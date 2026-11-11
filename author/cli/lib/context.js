const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const authClient = require("availabooks-author-core/authClient");
const { findBooks, readConfig } = require("availabooks-author-core/book");
const { isGitRepo } = require("availabooks-author-core/git");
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
      hint: "Add your name to your profile at availabooks.com, then run `availabooks login` again.",
    });
  }
  return name;
}

module.exports = { initAuth, translateAuthError, resolveBook, authorNameFor, openInBrowser };
