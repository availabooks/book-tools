const { deployPreview } = require("availabooks-author-core/staticDeploy");
const { shareBeforePublish } = require("availabooks-author-core/publishFlow");
const { initAuth, resolveBook, authorNameFor, translateAuthError } = require("../context");
const { conflictStrategy } = require("../merge");

module.exports = {
  name: "publish",
  summary: "Publish the manuscript to production (availabooks.com/<slug>).",
  usage: `availabooks publish [--share] [--on-conflict draft|manuscript|abort] [--book <path>]

Builds the shared manuscript and deploys it to production, listing it at
availabooks.com/<slug>. For a git-backed book it publishes the "manuscript"
branch, never a draft, then returns you to your own draft. Chapter
interviews go out with it. Needs \`availabooks login\` and wrangler.

  --share        First save your draft and merge it into the manuscript, so
                 what you've written is what gets published (\`draft merge\`).
  --on-conflict  With --share, how to settle a merge conflict: draft (keep
                 your text), manuscript (keep the shared text), or abort
                 (default: change nothing, publish nothing, exit 3).`,
  options: {
    share: { type: "boolean" },
    "on-conflict": { type: "string" },
  },
  async run({ flags, out }) {
    const { bookDir, config } = resolveBook(flags.book);
    initAuth(out);
    await authorNameFor(bookDir, out.log);
    const strategy = conflictStrategy(flags["on-conflict"]);
    let url;
    try {
      if (flags.share) {
        await shareBeforePublish(bookDir, config, out.log, strategy.resolve);
      }
      url = await deployPreview(bookDir, config, out.log);
    } catch (error) {
      throw strategy.explain() || translateAuthError(error);
    }
    out.result({ bookDir, url }, `Published: ${url}`);
  },
};
