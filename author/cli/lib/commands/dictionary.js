const { readDictionary, addDictionaryWord } = require("availabooks-author-core/book");
const { resolveBook, prepareEdit, translateAuthError } = require("../context");
const { runSubcommand } = require("../subcommand");
const { usageError } = require("../output");

async function list({ flags, out }) {
  const { bookDir } = resolveBook(flags.book);
  const words = readDictionary(bookDir);
  out.result({ words }, words.join("\n") || "(no custom words)");
}

async function add({ args, flags, out }) {
  if (args.length < 1) {
    throw usageError("Give one or more words: availabooks dictionary add <word>...");
  }
  const { bookDir } = await prepareEdit(flags, out);
  let words = [];
  for (const word of args) {
    words = addDictionaryWord(bookDir, word);
  }
  out.result({ added: args, words }, `Added ${args.join(", ")} (${words.length} custom word(s) now).`);
}

module.exports = {
  name: "dictionary",
  summary: "The book's custom spell-check words.",
  usage: `availabooks dictionary <list|add> [options]

  list           The words in dictionary.json.
  add <word>...  Adds words the spell checker should accept (names, places,
                 terms). Kept sorted and shared with co-authors.`,
  options: {},
  async run(ctx) {
    try {
      await runSubcommand("dictionary", ctx, { list, add });
    } catch (error) {
      throw translateAuthError(error);
    }
  },
};
