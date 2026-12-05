const fs = require("fs");
const path = require("path");

const authClient = require("availabooks-author-core/authClient");
const { scaffoldBook, SLUG_PATTERN } = require("availabooks-author-core/bookScaffold");
const { initializeManuscriptBranch, isGitRepo } = require("availabooks-author-core/git");
const { initAuth, authorNameFor, translateAuthError, requireSignedIn } = require("../context");
const { CliError, usageError } = require("../output");

/**
 * Scaffolds config.json + a first chapter into `folder` (must not already be
 * a book), makes the book's first commit/push, and registers it with the
 * Availabooks catalog. Shared with `availabooks add` for a brand-new repo.
 * @param {string} folder
 * @param {string} title
 * @param {{ log: (text: string) => void }} out
 */
async function scaffoldAndRegister(folder, title, out) {
  const slug = path.basename(folder);
  if (!SLUG_PATTERN.test(slug)) {
    throw new CliError(
      `The folder name '${slug}' isn't a valid book slug — use only lowercase letters, digits, and hyphens (not leading/trailing).`,
      { hint: "The slug is the repo's name. Rename the GitHub repo and clone it again." },
    );
  }
  const email = requireSignedIn("Sign in first: a new book is registered to your account.");
  // Needs a first and last name too: the author's draft branch is named after them.
  const profile = await authorNameFor(folder, out.log);
  scaffoldBook(folder, { title, slug, authorName: `${profile.firstName} ${profile.lastName}` });
  await initializeManuscriptBranch(folder, email, profile.firstName, profile.lastName, out.log);
  await authClient.createBook(slug, title, email, out.log);
  return { slug, title };
}

module.exports = {
  name: "init",
  summary: "Turn a freshly cloned, empty book repo into a new book.",
  usage: `availabooks init --title <title> [--dir <path>]

Run in (or with --dir pointing at) a freshly cloned, empty repo that an admin
created for you. Writes config.json, a first chapter, and AGENTS.md; makes the
first commit and pushes your draft branch and "manuscript"; then registers the
book with Availabooks and gives you publish access. The book's slug is the
folder's name. Needs \`availabooks login\`.

  --title  The book's title.
  --dir    The repo folder (default: the current directory).

Afterwards: edit book info (\`availabooks info\`) to add co-authors, then
preview with \`availabooks build\` and \`availabooks serve\`, and \`availabooks publish\` when ready.`,
  options: {
    title: { type: "string" },
    dir: { type: "string" },
  },
  async run({ flags, out }) {
    if (!flags.title || !flags.title.trim()) {
      throw usageError("A title is required: availabooks init --title \"My Book\".");
    }
    const folder = path.resolve(flags.dir || process.cwd());
    if (!fs.existsSync(folder) || !isGitRepo(folder)) {
      throw usageError(`${folder} isn't a git repo.`, "Clone the new book's empty GitHub repo first, then run this inside it.");
    }
    initAuth(out);
    let result;
    try {
      result = await scaffoldAndRegister(folder, flags.title.trim(), out);
    } catch (error) {
      throw translateAuthError(error);
    }
    out.result({ bookDir: folder, ...result }, `Initialized '${result.title}' in ${folder}.`);
  },
  scaffoldAndRegister,
};
