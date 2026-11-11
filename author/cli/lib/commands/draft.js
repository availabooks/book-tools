const {
  isGitRepo,
  draftBranchNameFor,
  listRemoteDraftBranches,
  saveDraftToCloud,
  discardDraft,
  mergeDraftToManuscript,
  MANUSCRIPT_BRANCH,
} = require("availabooks-author-core/git");
const authClient = require("availabooks-author-core/authClient");
const { initAuth, resolveBook, ensureDraft, translateAuthError } = require("../context");
const { runSubcommand } = require("../subcommand");
const { conflictStrategy } = require("../merge");
const { CliError, usageError } = require("../output");

function requireGit(bookDir) {
  if (!isGitRepo(bookDir)) {
    throw new CliError("This book has no git repo, so it has no drafts to manage.", { code: "no_git" });
  }
}

async function list({ flags, out }) {
  const { bookDir } = resolveBook(flags.book);
  initAuth(out);
  if (!isGitRepo(bookDir)) {
    out.result({ gitBacked: false, branches: [] }, "This book has no git repo — only the working folder exists.");
    return;
  }
  const name = authClient.signedInName();
  const own = name && name.firstName ? draftBranchNameFor(name.firstName, name.lastName) : undefined;
  const drafts = await listRemoteDraftBranches(bookDir, out.log);
  const branches = [
    { branch: MANUSCRIPT_BRANCH, name: "Manuscript", own: false },
    ...(own && !drafts.some((d) => d.branch === own) ? [{ branch: own, name: "My Draft", own: true }] : []),
    ...drafts.map((d) => ({ branch: d.branch, name: d.branch === own ? "My Draft" : d.displayName, own: d.branch === own })),
  ];
  out.result({ gitBacked: true, branches }, branches.map((b) => `${b.branch}  (${b.name}${b.own ? ", yours" : ""})`).join("\n"));
}

async function save({ flags, out }) {
  const { bookDir } = resolveBook(flags.book);
  requireGit(bookDir);
  initAuth(out);
  const name = await ensureDraft(bookDir, out);
  const branch = draftBranchNameFor(name.firstName, name.lastName);
  const committed = await saveDraftToCloud(bookDir, authClient.signedInEmail(), branch, out.log);
  out.result(
    { branch, committed },
    committed ? `Saved and pushed ${branch}.` : `Nothing new to save — ${branch} was already up to date on GitHub.`,
  );
}

async function discard({ flags, out }) {
  const { bookDir } = resolveBook(flags.book);
  requireGit(bookDir);
  if (!flags.yes) {
    throw usageError(
      "This throws away every uncommitted change on your draft, and can't be undone.",
      "Run `availabooks draft save` first to keep your work, or add --yes to discard.",
    );
  }
  initAuth(out);
  await ensureDraft(bookDir, out);
  await discardDraft(bookDir, out.log);
  out.result({ discarded: true }, "Discarded all uncommitted changes on your draft.");
}

async function merge({ flags, out }) {
  const { bookDir, config } = resolveBook(flags.book);
  requireGit(bookDir);
  initAuth(out);
  const name = await ensureDraft(bookDir, out);
  const strategy = conflictStrategy(flags["on-conflict"]);
  const result = await mergeDraftToManuscript(bookDir, authClient.signedInEmail(), name.firstName, name.lastName, config, out.log);
  if (!result.conflict) {
    out.result({ merged: true, conflicts: [] }, "Merged your draft into the manuscript and pushed it.");
    return;
  }
  const pick = await strategy.resolve(result.files);
  const outcome = await result.resolve(pick);
  if (outcome.aborted) {
    throw strategy.explain();
  }
  out.result(
    { merged: true, conflicts: strategy.conflicts, kept: pick },
    `Merged, keeping the ${pick}'s text for: ${strategy.conflicts.join(", ")}.`,
  );
}

module.exports = {
  name: "draft",
  summary: "Share your work: list branches, save to the cloud, merge, discard.",
  usage: `availabooks draft <list|save|merge|discard> [options]

Each author edits on their own draft branch (draft-<first>-<last>); the shared
branch is "manuscript". Needs \`availabooks login\` and a git-backed book.

  list     The manuscript and every draft that's been saved.
  save     Commit your changes and push your draft to GitHub.
  merge    Save, then merge your draft into the manuscript (sharing it with
           co-authors).
             --on-conflict draft|manuscript|abort   Settle a conflict by
             keeping your text, the shared text, or nothing (default: abort,
             which changes nothing and exits 3 naming the conflicting files).
  discard  Throw away your uncommitted changes. Needs --yes.`,
  options: {
    "on-conflict": { type: "string" },
    yes: { type: "boolean" },
  },
  async run(ctx) {
    try {
      await runSubcommand("draft", ctx, { list, save, merge, discard });
    } catch (error) {
      throw translateAuthError(error);
    }
  },
};
