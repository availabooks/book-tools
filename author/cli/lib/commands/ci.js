const fs = require("fs");
const path = require("path");

const { githubRepoFor } = require("availabooks-author-core/github");
const { resolveBook } = require("../context");
const { runSubcommand } = require("../subcommand");
const { CliError, usageError } = require("../output");

const WORKFLOW_FILE = path.join(".github", "workflows", "publish.yml");
const SITE_REPOSITORY = "availabooks/site";
const SITE_CATALOG_URL = `https://github.com/${SITE_REPOSITORY}/blob/main/catalog.json`;

// The book repo's side of github.com/availabooks/site: a push to manuscript asks the site to
// rebuild, and the site builds every listed book from its manuscript branch. Nothing is built
// or uploaded here, so the book repo needs no Cloudflare access, only SITE_DISPATCH_TOKEN.
const CALLER_WORKFLOW = `# Asks availabooks.org to rebuild when the manuscript changes.
# The site (github.com/${SITE_REPOSITORY}) builds this book from its manuscript branch
# and serves it at availabooks.org/<appSlug>/ once it's listed in the site's catalog.json.
# Needs the SITE_DISPATCH_TOKEN repository secret: a token that can trigger github.com/availabooks/site.
name: Publish

on:
  push:
    branches: [manuscript]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - name: Ask availabooks.org to rebuild
        env:
          GH_TOKEN: \${{ secrets.SITE_DISPATCH_TOKEN }}
        run: |
          gh api repos/${SITE_REPOSITORY}/dispatches \\
            -f event_type=book-published \\
            -F "client_payload[repository]=\${{ github.repository }}" \\
            -F "client_payload[sha]=\${{ github.sha }}"
`;

function slugFor(config) {
  if (!config.appSlug) {
    throw new CliError("config.json is missing 'appSlug' — add the book's Availabooks app-catalog slug first.", {
      hint: 'For example: "appSlug": "js".',
    });
  }
  return config.appSlug;
}

async function show({ flags, out }) {
  const { bookDir, config } = resolveBook(flags.book);
  const slug = slugFor(config);
  const repository = githubRepoFor(bookDir);
  const hasWorkflow = fs.existsSync(path.join(bookDir, WORKFLOW_FILE));
  const lines = [
    repository ? `This book's repository is github.com/${repository}.` : "This book's git origin isn't on GitHub.",
    hasWorkflow
      ? `${WORKFLOW_FILE} is set up: pushes to manuscript rebuild availabooks.org/${slug}/.`
      : `No ${WORKFLOW_FILE} yet. Run \`availabooks ci setup\` to add it.`,
    `The book appears on availabooks.org once ${SITE_CATALOG_URL} lists { "slug": "${slug}", "repository": "${repository || "owner/repo"}" }.`,
  ];
  out.result({ slug, repository, workflow: hasWorkflow }, lines.join("\n"));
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
asks the site to rebuild when manuscript changes.

  show                Where this book publishes from and what's still missing.
  setup [--force]     Add .github/workflows/publish.yml to the book.`,
  options: {
    force: { type: "boolean" },
  },
  async run(ctx) {
    await runSubcommand("ci", ctx, { show, setup, link: retired, unlink: retired });
  },
};
