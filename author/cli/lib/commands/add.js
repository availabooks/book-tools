const fs = require("fs");
const path = require("path");

const authClient = require("availabooks-author-core/authClient");
const { resolveCloneUrl, repoFolderNameFor } = require("availabooks-author-core/bookScaffold");
const { cloneRepo, isGitRepo } = require("availabooks-author-core/git");
const { readConfig } = require("availabooks-author-core/book");
const { initAuth, translateAuthError } = require("../context");
const { CliError, usageError } = require("../output");
const { scaffoldAndRegister } = require("./init");

module.exports = {
  name: "add",
  summary: "Clone a book's repo into ./books/ and set it up.",
  usage: `availabooks add <repo> [--title <title>] [--dir <path>]

Clones a book's GitHub repo into <dir>/books/<name>/ (creating it if needed),
where <dir> is the current directory unless --dir says otherwise.

  repo     A bare repo name (assumed to be under the availabooks org), an
           owner/repo pair, or a full clone URL.
  --title  Only for a brand-new, empty repo: its title (see \`availabooks
           init\`). Without it the clone still happens, and you re-run this
           with --title to finish.
  --dir    The folder that holds (or will hold) books/.

An existing book is just cloned, and if you're signed in it's also registered
with Availabooks if it somehow isn't yet. Safe to re-run: an
already-cloned book is picked up where it left off.`,
  options: {
    title: { type: "string" },
    dir: { type: "string" },
  },
  async run({ args, flags, out }) {
    if (args.length !== 1) {
      throw usageError("Say which repo: availabooks add <repo>.");
    }
    const input = args[0].trim();
    const url = resolveCloneUrl(input);
    const folderName = repoFolderNameFor(input);
    if (!folderName || folderName.includes("..") || /[\\/]/.test(folderName)) {
      throw usageError(`Couldn't work out a folder name from '${input}'.`);
    }
    const booksRoot = path.join(path.resolve(flags.dir || process.cwd()), "books");
    const bookDir = path.join(booksRoot, folderName);
    if (fs.existsSync(bookDir) && !isGitRepo(bookDir)) {
      throw new CliError(`'${folderName}' already exists in ${booksRoot} and isn't a git repo.`, {
        hint: "Remove it first, or choose a different name.",
      });
    }

    initAuth(out);
    try {
      let cloned = false;
      if (isGitRepo(bookDir)) {
        out.log(`\n${bookDir} is already cloned — resuming.`);
      } else {
        fs.mkdirSync(booksRoot, { recursive: true });
        await cloneRepo(booksRoot, url, folderName, out.log);
        cloned = true;
        out.log(`\nCloned into ${bookDir}.`);
      }

      if (fs.existsSync(path.join(bookDir, "config.json"))) {
        // config.json only proves the local scaffold worked, not that catalog
        // registration did, so quietly (re-)register when signed in.
        // "slug_taken" from an already-registered book is expected.
        const config = readConfig(bookDir);
        const email = authClient.signedInEmail();
        let registered = false;
        if (config && config.appSlug && email) {
          try {
            await authClient.createBook(config.appSlug, config.title || folderName, email, out.log);
            registered = true;
          } catch (error) {
            if (String(error.message || error) !== "slug_taken") {
              throw error;
            }
          }
        }
        out.result({ bookDir, cloned, initialized: false, registered }, `Added ${config && config.title ? `'${config.title}'` : folderName} at ${bookDir}.`);
        return;
      }

      if (!flags.title || !flags.title.trim()) {
        throw new CliError(`Cloned ${folderName} into ${bookDir}, but it's a brand-new empty repo and needs a title.`, {
          code: "needs_title",
          hint: `Run: availabooks add ${input} --title "Your Title"${flags.dir ? ` --dir ${flags.dir}` : ""}`,
        });
      }
      const result = await scaffoldAndRegister(bookDir, flags.title.trim(), out);
      out.result({ bookDir, cloned, initialized: true, ...result }, `Initialized '${result.title}' in ${bookDir}.`);
    } catch (error) {
      throw translateAuthError(error);
    }
  },
};
