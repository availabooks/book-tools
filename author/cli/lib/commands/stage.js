const { buildAndStage } = require("availabooks-author-core/preview");
const { initAuth, resolveBook, resolveTarget, translateAuthError } = require("../context");

module.exports = {
  name: "stage",
  summary: "Build a branch and put it online as an unlisted preview URL (the usual way to review changes).",
  usage: `availabooks stage [--branch mine|manuscript|draft-<name>] [--book <path>]

Builds the branch (like \`availabooks build\`) and uploads it to the book's
Cloudflare Pages project as a preview deployment, then prints its
*.pages.dev URL. The published site at availabooks.org/<slug> is not
changed. Needs \`availabooks login\` and wrangler (\`npm install -g wrangler\`).

  --branch  mine (default), manuscript, or draft-<name> — see \`build --help\`.

The URL is remembered, so \`availabooks audio\` can narrate a staged site.`,
  options: {
    branch: { type: "string" },
  },
  async run({ flags, out }) {
    const { bookDir, config } = resolveBook(flags.book);
    initAuth(out);
    const { target, authorName } = await resolveTarget(bookDir, flags.branch, out);
    let staged;
    try {
      staged = await buildAndStage(bookDir, config, target, authorName, out.log);
    } catch (error) {
      throw translateAuthError(error);
    }
    out.result(
      { bookDir, branch: staged.branch, url: staged.url, chapterCount: staged.chapterCount, outDir: staged.outDir },
      `Staged ${staged.branch}: ${staged.url}`,
    );
  },
};
