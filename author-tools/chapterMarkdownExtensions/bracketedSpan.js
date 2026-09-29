const { Mark } = require("@tiptap/core");

/**
 * Pandoc bracketed span, `[text]{.class key="value"}`: inline text with
 * attributes and no link. Books use it to tag a list item with a learner
 * skill (`- [the item's text]{.k7m}`, see skills.js). Without this mark the
 * editor would read the brackets as literal text and escape them on save
 * (`\[text\]{.k7m}`), silently turning the span into plain text. The
 * attribute list is kept as written, so any span round-trips.
 */
const BracketedSpan = Mark.create({
  name: "bracketedSpan",
  // a span may hold bold, code and so on, and can sit inside a link
  excludes: "",

  addAttributes() {
    return {
      pandocAttrs: { default: "" },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-pandoc-span]", getAttrs: (el) => ({ pandocAttrs: el.getAttribute("data-pandoc-span") || "" }) }];
  },

  renderHTML({ mark }) {
    return ["span", { "data-pandoc-span": mark.attrs.pandocAttrs || "" }, 0];
  },

  parseMarkdown: (token, h) => {
    return h.applyMark("bracketedSpan", h.parseInline(token.tokens || []), { pandocAttrs: token.pandocAttrs });
  },

  renderMarkdown: (node, h) => {
    return `[${h.renderChildren(node)}]{${node.attrs?.pandocAttrs || ""}}`;
  },

  markdownTokenizer: {
    name: "bracketedSpan",
    level: "inline",
    start(src) {
      // a "[" that isn't a footnote ([^1]) or crossref ([@fig:...]) opener;
      // tokenize() below decides whether it really closes with "]{...}"
      const m = src.match(/\[(?![\^@])/);
      return m ? m.index : undefined;
    },
    tokenize(src, _tokens, lexer) {
      const end = closingBracket(src);
      if (end < 0 || src[end + 1] !== "{") return undefined;
      const close = src.indexOf("}", end + 2);
      if (close < 0) return undefined;
      const attrs = src.slice(end + 2, close);
      // only attribute lists pandoc accepts: .class, #id and key=value parts
      if (!/^\s*(?:(?:\.[^\s{}]+|#[^\s{}]+|[\w-]+=(?:"[^"]*"|[^\s{}"]+))\s*)+$/.test(attrs)) return undefined;
      const inner = src.slice(1, end);
      return {
        type: "bracketedSpan",
        raw: src.slice(0, close + 1),
        pandocAttrs: attrs.trim(),
        tokens: lexer.inlineTokens(inner),
      };
    },
  },
});

/**
 * Index of the "]" that closes the "[" at src[0], skipping nested brackets,
 * backslash escapes and `code spans`, or -1. A "]" followed by "(" or "["
 * belongs to a link, so a nested link's brackets are skipped as a unit.
 * @param {string} src - Inline source starting with "[".
 */
function closingBracket(src) {
  if (src[0] !== "[") return -1;
  let depth = 0;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "\\") {
      i += 1;
    } else if (ch === "`") {
      const run = /^`+/.exec(src.slice(i))[0];
      const closeAt = src.indexOf(run, i + run.length);
      if (closeAt < 0) return -1;
      i = closeAt + run.length - 1;
    } else if (ch === "\n" && src[i + 1] === "\n") {
      return -1; // spans don't cross paragraphs
    } else if (ch === "[") {
      depth += 1;
    } else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

module.exports = { BracketedSpan };
