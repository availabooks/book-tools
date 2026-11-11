const path = require("path");

const { buildBranch } = require("availabooks-author-core/preview");
const { isGitRepo, draftBranchNameFor, MANUSCRIPT_BRANCH } = require("availabooks-author-core/git");
const { initAuth, resolveBook, authorNameFor, translateAuthError } = require("../context");
const { usageError } = require("../output");

module.exports = {
  name: "build",
  summary: "Build the whole book into a static site.",
  usage: `availabooks build [--branch mine|manuscript|draft-<name>] [--book <path>]

Builds every chapter, the table of contents, assessments, and the search
index into a static site under <repo>/local/, and prints where.

For a book with its own git repo, it builds a branch:
  mine (default)   Your own draft branch. Switches to it if you're elsewhere
                   (creating it the first time). Needs \`availabooks login\`,
                   since the branch is named after you.
  manuscript       The shared manuscript, as it would publish.
  draft-<name>     A co-author's draft.
Building a branch other than your own checks it out just for the build
(stashing any uncommitted work) and switches back afterwards.

A book with no git repo just builds its working folder.`,
  options: {
    branch: { type: "string" },
  },
  async run({ flags, out }) {
    const { bookDir, config } = resolveBook(flags.book);
    initAuth(out);

    let target = MANUSCRIPT_BRANCH;
    let authorName;
    if (isGitRepo(bookDir)) {
      authorName = await authorNameFor(bookDir, out.log);
      const requested = flags.branch || "mine";
      target = requested === "mine" ? draftBranchNameFor(authorName.firstName, authorName.lastName) : requested;
      if (target !== MANUSCRIPT_BRANCH && !/^draft-[a-z0-9-]+$/.test(target)) {
        throw usageError(`--branch must be mine, ${MANUSCRIPT_BRANCH}, or draft-<name>; got '${requested}'.`);
      }
    } else if (flags.branch && flags.branch !== MANUSCRIPT_BRANCH) {
      throw usageError("This book has no git repo, so there are no branches to choose from.");
    }

    let result;
    try {
      result = await buildBranch(bookDir, config, target, authorName, out.log);
    } catch (error) {
      throw translateAuthError(error);
    }
    const data = {
      bookDir,
      branch: isGitRepo(bookDir) ? target : null,
      outDir: result.outDir,
      index: path.join(result.outDir, "index.html"),
      chapterCount: result.chapterCount,
      assessmentCount: result.assessmentCount,
    };
    out.result(data, `Built ${data.chapterCount} chapter(s)${data.branch ? ` from ${data.branch}` : ""} into ${data.outDir}`);
  },
};
