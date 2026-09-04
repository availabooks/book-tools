const { Extension } = require("@tiptap/core");

/**
 * Normalizes a standalone raw <pre class="code" ...>...</pre> HTML block
 * (used in the js book for code samples) into a native codeBlock node, so
 * it's visually editable. Round-trips as a fenced code block on save --
 * pandoc's HTML writer then emits plain <pre><code> (no class="code") and
 * HTML-entity-escapes quotes/angle-brackets inside it, which is a cosmetic
 * source-level difference only: both forms render identically in a browser.
 * Deliberately anchored at the very start of the line ("^<pre") so it does
 * NOT match a commented-out example like "<!-- <pre class=...> ... -->",
 * which should pass through untouched as a raw HTML comment.
 */
const RawCodeBlock = Extension.create({
  name: "rawCodeBlock",
  markdownTokenizer: {
    name: "rawCodeBlock",
    level: "block",
    start(src) {
      return src.search(/^<pre\s+class="code"[^>]*>/m);
    },
    tokenize(src) {
      const m = src.match(/^<pre\s+class="code"[^>]*>\n?([\s\S]*?)\n?<\/pre>\n?/);
      if (!m) return undefined;
      return { type: "rawCodeBlock", raw: m[0], text: m[1] };
    },
  },
  parseMarkdown: (token, h) => {
    return h.createNode("codeBlock", {}, token.text ? [h.createTextNode(token.text)] : []);
  },
});

module.exports = { RawCodeBlock };
