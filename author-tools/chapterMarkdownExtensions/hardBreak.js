const HardBreakBase = require("@tiptap/extension-hard-break").default;

/**
 * Two fixes over the stock @tiptap/extension-hard-break, both needed
 * because pandoc's reader/writer treat "\<newline>" and "<two
 * spaces><newline>" hard breaks asymmetrically when the break is the LAST
 * thing in a paragraph (confirmed against the fithian chapters, which sign
 * letters with a trailing backslash, e.g. "Philip V Fithian\"):
 *
 * 1. Parsing: marked's builtin rules don't treat a backslash immediately
 *    before a line ending (or end of paragraph) as a hard break at all --
 *    only the two-trailing-spaces form is recognized natively. This
 *    tokenizer teaches the lexer the backslash form by emitting the same
 *    "br" token type the hardBreak node already parses.
 * 2. Rendering: the stock node always serializes as "  \n" (two trailing
 *    spaces). Pandoc's reader silently drops trailing whitespace at the end
 *    of a paragraph, so a hard break in that position round-trips to
 *    nothing -- but a trailing backslash in that same position IS preserved
 *    by pandoc as a real <br>. So this always renders the backslash form
 *    instead, which is correct in every position, not just the
 *    paragraph-final one.
 */
const CustomHardBreak = HardBreakBase.extend({
  renderMarkdown: () => "\\\n",
  markdownTokenizer: {
    name: "backslashHardBreak",
    level: "inline",
    start(src) {
      return src.search(/\\(\n|$)/);
    },
    tokenize(src) {
      const m = src.match(/^\\(\n|$)/);
      if (!m) return undefined;
      return { type: "br", raw: m[0] };
    },
  },
});

module.exports = { CustomHardBreak };
