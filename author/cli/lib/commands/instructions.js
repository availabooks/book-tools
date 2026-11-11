const fs = require("fs");
const path = require("path");

const { writeAgentInstructions } = require("availabooks-author-core/bookScaffold");
const { prepareEdit, translateAuthError } = require("../context");

module.exports = {
  name: "instructions",
  summary: "Find (or create) the book's AGENTS.md of instructions for AI assistants.",
  usage: `availabooks instructions [--print]

The book's own instructions for AI assistants live in AGENTS.md (CLAUDE.md just
imports it). This makes sure the starter files exist — writing them for a book
that predates them — switches to your draft branch, and prints the path.

  --print  Also print the file's contents.`,
  options: {
    print: { type: "boolean" },
  },
  async run({ flags, out }) {
    let bookDir;
    let config;
    try {
      ({ bookDir, config } = await prepareEdit(flags, out));
    } catch (error) {
      throw translateAuthError(error);
    }
    writeAgentInstructions(bookDir, config.title || path.basename(bookDir));
    const file = path.join(bookDir, "AGENTS.md");
    const content = fs.readFileSync(file, "utf8");
    out.result({ file, ...(flags.print ? { content } : {}) }, flags.print ? content : file);
  },
};
