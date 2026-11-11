const { checkBook } = require("availabooks-author-core/check");
const { resolveBook } = require("../context");
const { resolveChapterRef } = require("availabooks-author-core/chapters");
const { EXIT } = require("../output");

module.exports = {
  name: "check",
  summary: "Lint the book for broken links, figures, footnotes, images, and config.",
  usage: `availabooks check [chapter...] [--no-render] [--strict] [--book <path>]

Finds the mistakes that don't fail the build but leave a broken page:
.book-links and .figure-links to chapters or figures that don't exist,
[@fig:...] references with no matching figure, malformed {#fig:...}
attributes, footnotes without definitions, missing images, a stray # H1,
and config.json chapter ids that match no file. Also validates
config.json and assessments/*.json.

Each chapter is run through pandoc the same way the build does, so this
also catches chapters that fail to build at all.

  chapter       Only check these chapters (file name, config id, or path).
                config.json and assessments are always checked.
  --no-render   Skip pandoc: faster, but misses link and figure-ref problems.
  --strict      Exit with code 3 on warnings too, not just errors.

Prints file:line: severity [rule] message per problem. Exits with code 3
when there are errors.`,
  options: {
    "no-render": { type: "boolean" },
    strict: { type: "boolean" },
  },
  async run({ args, flags, out }) {
    const { bookDir, config } = resolveBook(flags.book);
    const chapters = args.length ? args.map((ref) => resolveChapterRef(bookDir, config, ref)) : undefined;
    const result = await checkBook(bookDir, { chapters, render: !flags["no-render"] });

    out.result({ bookDir, ...result }, () => {
      const lines = result.problems.map((p) => `${p.file}${p.line ? `:${p.line}` : ""}: ${p.severity} [${p.rule}] ${p.message}`);
      lines.push(`${result.chaptersChecked} chapter(s) checked: ${result.errors} error(s), ${result.warnings} warning(s).`);
      return lines.join("\n");
    });
    if (result.errors || (flags.strict && result.warnings)) {
      process.exitCode = EXIT.PROBLEMS;
    }
  },
};
