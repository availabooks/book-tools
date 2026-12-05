const { deployPreview } = require("availabooks-author-core/staticDeploy");
const { shareBeforePublish } = require("availabooks-author-core/publishFlow");
const { initAuth, resolveBook, authorNameFor, translateAuthError } = require("../context");
const { conflictStrategy } = require("../merge");

module.exports = {
  name: "publish",
  summary: "Publish the manuscript to production (availabooks.org/<slug>).",
  usage: `availabooks publish [--skip-draft] [--on-conflict draft|manuscript|abort] [--no-wait] [--book <path>]

Saves your draft, merges it into the shared "manuscript" branch, and
publishes the manuscript to availabooks.org/<slug>. The book's GitHub
repository builds and deploys it (github.com/availabooks/book-ci): this starts
the run, waits for it (usually 2-4 minutes), and prints the live URL. Chapter
interviews go out with it. Nothing is built or uploaded from this computer.
Needs \`availabooks login\` and publish access to the book. A book not set up
on GitHub yet is set up by its first publish: the publish commit adds
.github/workflows/publish.yml, and the repository gets linked to the book.

  --skip-draft   Publish the manuscript as it is, without merging your draft
                 into it. Any draft changes left out are listed at the end.
  --on-conflict  How to settle a conflict merging your draft: draft (keep
                 your text), manuscript (keep the shared text), or abort
                 (default: change nothing, publish nothing, exit 3).
  --no-wait      Start the run and return without waiting for it.`,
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
    out.result({ bookDir, url }, url ? `Published: ${url}` : "Publishing on GitHub Actions; it goes live when the run finishes.");
  },
};
