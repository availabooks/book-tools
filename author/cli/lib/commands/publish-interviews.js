const { deployInterviews } = require("availabooks-author-core/staticDeploy");
const { initAuth, resolveBook, authorNameFor, translateAuthError } = require("../context");

module.exports = {
  name: "publish-interviews",
  summary: "Publish the book's interviews/ files to EPIC.",
  usage: `availabooks publish-interviews [--book <path>]

Publishes the interviews/ files from the shared manuscript to EPIC on their
own, without rebuilding or redeploying the book (\`availabooks publish\` does
this as part of a full publish). Prints the URL of each interview. Needs
\`availabooks login\`.`,
  options: {},
  async run({ flags, out }) {
    const { bookDir, config } = resolveBook(flags.book);
    initAuth(out);
    await authorNameFor(bookDir, out.log);
    let urls;
    try {
      urls = await deployInterviews(bookDir, config, out.log);
    } catch (error) {
      throw translateAuthError(error);
    }
    out.result({ bookDir, urls }, urls.length ? urls.join("\n") : "This book has no interviews to publish.");
  },
};
