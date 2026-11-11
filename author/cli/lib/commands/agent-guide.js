const guide = require("../agentGuide");

module.exports = {
  name: "agent-guide",
  summary: "How an AI agent should use this CLI: the whole workflow, start to publish.",
  usage: `availabooks agent-guide

Prints the workflow: sign-in, the edit/check/render loop,
local preview (build + serve), sharing drafts, staging an unlisted preview
online, publishing to production, audio, and what to do when a command fails.
Read it before working on a book. (For how to write chapters, run
\`availabooks guide\`.)`,
  options: {},
  async run({ out }) {
    out.result({ content: guide }, guide.trimEnd());
  },
};
