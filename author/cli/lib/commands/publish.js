const { deployPreview } = require("availabooks-author-core/staticDeploy");
const { shareBeforePublish } = require("availabooks-author-core/publishFlow");
const { initAuth, resolveBook, authorNameFor, translateAuthError } = require("../context");
const { conflictStrategy } = require("../merge");

module.exports = {
  name: "publish",
  summary: "Publish the manuscript to production (availabooks.org/<slug>).",
  usage: `availabooks publish [--skip-draft] [--on-conflict draft|manuscript|abort] [--no-wait] [--book <path>]

Saves your draft, merges it into the shared "manuscript" branch, and pushes
the manuscript to GitHub, which asks availabooks.org (github.com/availabooks/site)
to rebuild. Prints the live URL; the page updates a few minutes later. Chapter
interviews go out with it. Nothing is built or uploaded from this computer.
Needs \`availabooks login\` and push access to the book's repository. A book not
set up on GitHub yet is set up by its first publish: the publish commit adds
.github/workflows/publish.yml. A new book shows on availabooks.org once it's
listed in the site's catalog.json.

  --skip-draft   Publish the manuscript as it is, without merging your draft
                 into it. Any draft changes left out are listed at the end.
  --on-conflict  How to settle a conflict merging your draft: draft (keep
                 your text), manuscript (keep the shared text), or abort
                 (default: change nothing, publish nothing, exit 3).
  --no-wait      Push and return, without publishing the chapter interviews.`,
  options: {
    share: { type: "boolean" }, // the default; still accepted
    "skip-draft": { type: "boolean" },
    "on-conflict": { type: "string" },
    "no-wait": { type: "boolean" },
  },
  async run({ flags, out }) {
    const { bookDir, config } = resolveBook(flags.book);
    initAuth(out);
    await authorNameFor(bookDir, out.log);
    const strategy = conflictStrategy(flags["on-conflict"]);
    let url;
    try {
      if (!flags["skip-draft"]) {
        await shareBeforePublish(bookDir, config, out.log, strategy.resolve);
      }
      url = await deployPreview(bookDir, config, out.log, { wait: !flags["no-wait"] });
    } catch (error) {
      throw strategy.explain() || translateAuthError(error);
    }
    out.result({ bookDir, url }, `Publishing: ${url} (live in a few minutes)`);
  },
};
