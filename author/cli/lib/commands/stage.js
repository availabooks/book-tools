const { usageError } = require("../output");

// Online staging (an unlisted *.pages.dev copy of a branch) was retired with
// the move to availabooks.org: it needed the app to hand out deploy tokens.
// Kept as a command so scripts and habits get a pointer instead of "unknown command".
module.exports = {
  name: "stage",
  summary: "Retired: preview locally with `build` and `serve` instead.",
  usage: `availabooks stage

Online staging was retired. Preview a branch on this computer instead:

  availabooks build [--branch mine|manuscript|draft-<name>]
  availabooks serve

To show readers, publish the manuscript (\`availabooks publish\`).`,
  options: {
    branch: { type: "string" },
  },
  async run() {
    throw usageError(
      "Online staging was retired. Preview on this computer with `availabooks build` then `availabooks serve`, or publish with `availabooks publish`.",
    );
  },
};
