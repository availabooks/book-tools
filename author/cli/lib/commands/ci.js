const fs = require("fs");
const path = require("path");

const { githubRepoFor } = require("availabooks-author-core/github");
const { CALLER_WORKFLOW, WORKFLOW_PATH, SITE_REPOSITORY, planWorkflow } = require("availabooks-author-core/ciWorkflow");
const { resolveBook } = require("../context");
const { runSubcommand } = require("../subcommand");
const { CliError, usageError } = require("../output");

const WORKFLOW_FILE = path.join(...WORKFLOW_PATH.split("/"));
const SITE_CATALOG_URL = `https://github.com/${SITE_REPOSITORY}/blob/main/catalog.json`;

function slugFor(config) {
  if (!config.appSlug) {
    throw new CliError("config.json is missing 'appSlug' — add the book's Availabooks slug first.", {
      hint: 'For example: "appSlug": "js".',
    });
  }
  return config.appSlug;
}

async function show({ flags, out }) {
  const { bookDir, config } = resolveBook(flags.book);
  const slug = slugFor(config);
  const repository = githubRepoFor(bookDir);
  const file = path.join(bookDir, WORKFLOW_FILE);
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  const plan = text === null ? null : planWorkflow(text);
  const workflow = plan === null ? "missing" : "error" in plan ? "other" : Object.keys(plan.files).length ? "outdated" : "ok";
  const lines = [
    repository ? `This book's repository is github.com/${repository}.` : "This book's git origin isn't on GitHub.",
    {
      ok: `${WORKFLOW_FILE} is set up: pushes to manuscript rebuild availabooks.org/${slug}/.`,
      outdated: `${WORKFLOW_FILE} is an older copy; the next \`availabooks publish\` updates it.`,
      other: `${WORKFLOW_FILE} is a workflow AvailaBooks didn't write. \`availabooks ci setup --force\` replaces it.`,
      missing: `No ${WORKFLOW_FILE} yet. The first \`availabooks publish\` adds it, or run \`availabooks ci setup\`.`,
    }[workflow],
    `The book appears on availabooks.org once ${SITE_CATALOG_URL} lists { "slug": "${slug}", "repository": "${repository || "owner/repo"}" }.`,
  ];
  out.result({ slug, repository, workflow }, lines.join("\n"));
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
    `Wrote ${file}.\nCommit it to manuscript. The repository needs the SITE_DISPATCH_TOKEN secret (Settings → Secrets ` +
      `and variables → Actions), and the book must be listed in ${SITE_CATALOG_URL}.`,
  );
}

function retired() {
  throw usageError(
    `Books aren't linked through the app any more: ${SITE_CATALOG_URL} lists which repository publishes each book.`,
  );
}

module.exports = {
  name: "ci",
  summary: "Publish from GitHub: pushes to manuscript update availabooks.org.",
  usage: `availabooks ci <show|setup> [options]

availabooks.org is built on GitHub (github.com/${SITE_REPOSITORY}) from each
listed book's manuscript branch. A book repo only needs a small workflow that
asks the site to rebuild when manuscript changes; \`publish\` adds it by itself
the first time, so these are for checking it or doing it by hand.

  show                Where this book publishes from and what's still missing.
  setup [--force]     Add .github/workflows/publish.yml to the book.`,
  options: {
    force: { type: "boolean" },
  },
  async run(ctx) {
    await runSubcommand("ci", ctx, { show, setup, link: retired, unlink: retired });
  },
};
