const fs = require("fs");
const path = require("path");

const { githubRepoFor } = require("availabooks-author-core/github");
const {
  CALLER_WORKFLOW,
  WORKFLOW_PATH,
  SITE_REPOSITORY,
  planWorkflow,
  BETA_WORKFLOW,
  BETA_WORKFLOW_PATH,
  betaWorkflowState,
} = require("availabooks-author-core/ciWorkflow");
const { resolveBook } = require("../context");
const { runSubcommand } = require("../subcommand");
const { CliError, usageError } = require("../output");

const WORKFLOW_FILE = path.join(...WORKFLOW_PATH.split("/"));
const BETA_FILE = path.join(...BETA_WORKFLOW_PATH.split("/"));
// What a repository needs, once, before its beta can deploy.
const BETA_SETTINGS =
  'Settings → Pages → Source: "GitHub Actions"; and Settings → Environments → github-pages → ' +
  'Deployment branches: add "beta".';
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
  const betaFile = path.join(bookDir, BETA_FILE);
  const beta = betaWorkflowState(fs.existsSync(betaFile) ? fs.readFileSync(betaFile, "utf8") : null);
  const [owner, repo] = (repository || "owner/repo").split("/");
  const betaUrl = `https://${owner.toLowerCase()}.github.io/${repo}/`;
  const lines = [
    repository ? `This book's repository is github.com/${repository}.` : "This book's git origin isn't on GitHub.",
    {
      ok: `${WORKFLOW_FILE} is set up: pushes to manuscript rebuild availabooks.org/${slug}/.`,
      outdated: `${WORKFLOW_FILE} is an older copy; the next \`availabooks publish\` updates it.`,
      other: `${WORKFLOW_FILE} is a workflow AvailaBooks didn't write. \`availabooks ci setup --force\` replaces it.`,
      missing: `No ${WORKFLOW_FILE} yet. The first \`availabooks publish\` adds it, or run \`availabooks ci setup\`.`,
    }[workflow],
    `The book appears on availabooks.org once ${SITE_CATALOG_URL} lists { "slug": "${slug}", "repository": "${repository || "owner/repo"}" }.`,
    {
      ok: `${BETA_FILE} is set up: pushes to beta rebuild ${betaUrl} (the repository needs ${BETA_SETTINGS})`,
      outdated: `${BETA_FILE} is an older copy; \`availabooks ci setup --force\` updates it.`,
      other: `${BETA_FILE} is a workflow AvailaBooks didn't write; it's left alone.`,
      missing: `No ${BETA_FILE} yet, so the book has no beta. \`availabooks ci setup\` adds it.`,
    }[beta],
  ];
  out.result({ slug, repository, workflow, beta, betaUrl }, lines.join("\n"));
}

/**
 * Writes the publish and beta workflows. One that's already there is kept
 * unless --force; with both there and no --force, it's an error.
 */
async function setup({ flags, out }) {
  const { bookDir } = resolveBook(flags.book);
  const wanted = [
    { name: WORKFLOW_FILE, file: path.join(bookDir, WORKFLOW_FILE), text: CALLER_WORKFLOW },
    { name: BETA_FILE, file: path.join(bookDir, BETA_FILE), text: BETA_WORKFLOW },
  ];
  const writing = wanted.filter(({ file }) => flags.force || !fs.existsSync(file));
  if (!writing.length) {
    throw new CliError(`${WORKFLOW_FILE} and ${BETA_FILE} already exist.`, { hint: "Pass --force to replace them." });
  }
  for (const { file, text } of writing) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, "utf8");
  }
  const kept = wanted.filter((w) => !writing.includes(w)).map(({ name }) => name);
  const lines = [
    `Wrote ${writing.map(({ file }) => file).join(" and ")}.` +
      (kept.length ? ` Kept the existing ${kept.join(" and ")} (--force replaces it).` : ""),
    "Commit them to manuscript (and to beta, if the book has that branch).",
    `Publishing: the repository needs the SITE_DISPATCH_TOKEN secret (Settings → Secrets and variables → Actions), ` +
      `and the book must be listed in ${SITE_CATALOG_URL}.`,
    `Beta: push a branch named beta (start it from manuscript). The repository must be public, and needs ${BETA_SETTINGS}`,
  ];
  out.result(
    { file: path.join(bookDir, WORKFLOW_FILE), files: writing.map(({ file }) => file), kept },
    lines.join("\n"),
  );
}

function retired() {
  throw usageError(
    `Books aren't linked through the app any more: ${SITE_CATALOG_URL} lists which repository publishes each book.`,
  );
}

module.exports = {
  name: "ci",
  summary: "Publish from GitHub: pushes to manuscript update availabooks.org, pushes to beta the book's beta.",
  usage: `availabooks ci <show|setup> [options]

availabooks.org is built on GitHub (github.com/${SITE_REPOSITORY}) from each
listed book's manuscript branch. A book repo only needs a small workflow that
asks the site to rebuild when manuscript changes; \`publish\` adds it by itself
the first time, so these are for checking it or doing it by hand.

A second workflow builds the book's beta branch into the repo's own GitHub
Pages site (<owner>.github.io/<repo>/), with narration from its audio branch:
an early-access edition, and the place to check changes before they go live.

  show                Where this book publishes from and what's still missing.
  setup [--force]     Add .github/workflows/publish.yml and beta.yml to the book
                      (keeping either one that's already there, unless --force).`,
  options: {
    force: { type: "boolean" },
  },
  async run(ctx) {
    await runSubcommand("ci", ctx, { show, setup, link: retired, unlink: retired });
  },
};
