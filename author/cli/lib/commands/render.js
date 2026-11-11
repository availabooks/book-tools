const path = require("path");

const { resolveChapterRef, renderChapterHtml, htmlToText, chapterFile } = require("availabooks-author-core/chapters");
const { resolveBook } = require("../context");
const { usageError } = require("../output");

module.exports = {
  name: "render",
  summary: "Print one chapter as the reader will see it (text or HTML).",
  usage: `availabooks render <chapter> [--html] [--book <path>]

Builds one chapter from the working tree the same way the full build does
(pandoc, figure numbering, cross-chapter links) and prints the result —
plain text by default, or the chapter body's HTML with --html. Quick, needs
no sign-in, and doesn't switch branches. Use it to see what an edit
actually produces.

  chapter   File name (01-intro), path (chapters/01-intro.md), config.json
            id (intro), or published filename (1.html).
  --html    Print HTML instead of text.`,
  options: {
    html: { type: "boolean" },
  },
  async run({ args, flags, out }) {
    if (args.length !== 1) {
      throw usageError("Say which chapter: availabooks render <chapter>.");
    }
    const { bookDir, config } = resolveBook(flags.book);
    const base = resolveChapterRef(bookDir, config, args[0]);
    const html = await renderChapterHtml(bookDir, config, base);
    const format = flags.html ? "html" : "text";
    const content = flags.html ? html : htmlToText(html);
    out.result(
      { chapter: base, file: path.relative(bookDir, chapterFile(bookDir, base)), format, content },
      content,
    );
  },
};
