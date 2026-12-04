const fs = require("fs");
const path = require("path");

const authClient = require("availabooks-author-core/authClient");
const { githubRepoFor } = require("availabooks-author-core/github");
const { CALLER_WORKFLOW, WORKFLOW_PATH } = require("availabooks-author-core/ciWorkflow");
const { initAuth, resolveBook, translateAuthError } = require("../context");
const { runSubcommand } = require("../subcommand");
const { CliError, usageError } = require("../output");

const WORKFLOW_FILE = path.join(...WORKFLOW_PATH.split("/"));

function slugFor(config) {
  if (!config.appSlug) {
    throw new CliError("config.json is missing 'appSlug' — add the book's Availabooks app-catalog slug first.", {
      hint: 'For example: "appSlug": "js".',
    });
  }
  return config.appSlug;
}

async function show({ flags, out }) {
  const { config } = resolveBook(flags.book);
  initAuth(out);
  const slug = slugFor(config);
  const { repository } = await authClient.getBookRepository(slug, out.log);
  out.result(
    { slug, repository },
    repository
      ? `'${slug}' publishes from github.com/${repository} (pushes to its manuscript branch go live).`
      : `No repository publishes '${slug}' yet. Link one with \`availabooks ci link\`.`,
  );
}

async function link({ args, flags, out }) {
  if (args.length > 1) {
    throw usageError("availabooks ci link [owner/repo]");
  }
  const { bookDir, config } = resolveBook(flags.book);
  const repository = args[0] || githubRepoFor(bookDir);
  if (!repository) {
    throw usageError(
      "This book's git origin isn't on GitHub, so say which repository publishes it: availabooks ci link <owner/repo>.",
    );
  }
  initAuth(out);
  const slug = slugFor(config);
  const result = await authClient.setBookRepository(slug, repository, out.log);
  out.result(
    result,
    `Linked github.com/${result.repository} to '${slug}'. Its Actions runs of availabooks/book-ci can now publish this book.`,
  );
}

async function unlink({ flags, out }) {
  const { config } = resolveBook(flags.book);
  initAuth(out);
  const slug = slugFor(config);
  const result = await authClient.setBookRepository(slug, null, out.log);
  out.result(result, `No repository publishes '${slug}' now.`);
}

async function setup({ flags, out }) {
  const { bookDir } = resolveBook(flags.book);
  const file = path.join(bookDir, WORKFLOW_FILE);
  if (fs.existsSync(file) && !flags.force) {
    throw new CliError(`${WORKFLOW_FILE} already exists.`, { hint: "Pass --force to replace it." });
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, CALLER_WORKFLOW, "utf8");
  out.result(
    { file },
    `Wrote ${file}.\nCommit it, link the repository with \`availabooks ci link\`, and the next push to manuscript publishes.`,
  );
}

module.exports = {
  name: "ci",
  summary: "Publish from GitHub Actions instead of this computer.",
  usage: `availabooks ci <show|link|unlink|setup> [options]

Books publish from GitHub Actions with AvailaBooks' shared workflow
(github.com/availabooks/book-ci): every push to the manuscript branch builds
and publishes the book, on the minutes of whoever owns the repository (free
for public repositories). Nothing needs installing here.

\`publish\` sets a book up by itself the first time (it adds the workflow and
links the repository), so these are for doing it by hand or changing it.

  show                The repository linked to this book, if any.
  link [owner/repo]   Let that repository's runs publish this book (default:
                      this book's GitHub origin). Only a book owner can.
  unlink              Stop any repository publishing it.
  setup [--force]     Add .github/workflows/publish.yml to the book.

show, link and unlink need \`availabooks login\`.`,
  options: {
    force: { type: "boolean" },
  },
  async run(ctx) {
    try {
      await runSubcommand("ci", ctx, { show, link, unlink, setup });
    } catch (error) {
      throw translateAuthError(error);
    }
  },
};
