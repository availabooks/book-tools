const { stage } = require("availabooks-author-core/preview");
const { initAuth, resolveBook, resolveTarget, translateAuthError } = require("../context");

module.exports = {
  name: "stage",
  summary: "Put a branch online as an unlisted preview URL (the usual way to review changes).",
  usage: `availabooks stage [--branch mine|manuscript|draft-<name>] [--book <path>]

Saves your draft (when staging it), and has the book's GitHub repository
build and deploy the branch as a preview at stage-<name>.book-<slug>.pages.dev
(github.com/availabooks/book-ci). Waits for it (usually 2-4 minutes) and
prints the URL. The published site at availabooks.org/<slug> is not changed.
Needs \`availabooks login\` and publish access to the book. A branch whose
workflow can't stage yet gets it in the preview commit only.

  --branch  mine (default), manuscript, or draft-<name> — see \`build --help\`.

The URL is remembered, so \`availabooks audio\` can narrate a staged site.`,
  options: {
    branch: { type: "string" },
  },
  async run({ flags, out }) {
    const { bookDir, config } = resolveBook(flags.book);
    initAuth(out);
    const { target } = await resolveTarget(bookDir, flags.branch, out);
    let staged;
    try {
      staged = await stage(bookDir, config, target, out.log);
    } catch (error) {
      throw translateAuthError(error);
    }
    out.result({ bookDir, branch: staged.branch, url: staged.url }, `Staged ${staged.branch}: ${staged.url}`);
  },
};
