const LinkBase = require("@tiptap/extension-link").default;

/**
 * Extends the stock Link mark to recognize and round-trip the corpus's
 * internal cross-reference convention, `[text](chapter-id){.book-link}`
 * (used throughout the 18ce book) -- an ordinary link whose href is a bare
 * chapter id rather than a URL, tagged with a `.book-link` class that
 * html.js's rewriteBookLinks rewrites post-pandoc into the target chapter's
 * real filename/anchor plus a "Chapter N. Title:" prefix. The mark stores a
 * `bookLink` boolean so the editor's link UI can tell the two apart (e.g. to
 * offer a chapter picker instead of a free-text URL field).
 */
const CustomLink = LinkBase.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      bookLink: { default: false },
    };
  },

  addCommands() {
    return {
      ...this.parent?.(),
      // The stock setLink command validates href through isAllowedUri
      // (defaultProtocol "http"), which rejects a bare chapter id like
      // "greetings-and-address" as not a real URL. Book-link hrefs are
      // intentionally not URLs, so this sets the mark directly instead.
      setBookLink:
        (href) =>
        ({ chain }) =>
          chain().setMark(this.name, { href, bookLink: true }).setMeta("preventAutolink", true).run(),
    };
  },

  parseMarkdown: (token, h) => {
    return h.applyMark("link", h.parseInline(token.tokens || []), {
      href: token.href,
      title: token.title || null,
      bookLink: Boolean(token.isBookLink),
    });
  },

  renderMarkdown: (node, h) => {
    const { href = "", title = "", bookLink } = node.attrs || {};
    const text = h.renderChildren(node);
    const base = title ? `[${text}](${href} "${title}")` : `[${text}](${href})`;
    return bookLink ? `${base}{.book-link}` : base;
  },

  // Reuses the built-in Link mark's own "link" parse handler (above) for
  // both plain and book-link tokens -- this tokenizer only needs to claim
  // priority over the stock link tokenizer for the specific `{.book-link}`
  // suffixed form (falling through to it, via returning undefined, for
  // every plain link) and tag the resulting token so parseMarkdown can tell
  // the two apart.
  markdownTokenizer: {
    name: "bookLink",
    level: "inline",
    start(src) {
      return src.search(/\[[^\]]*\]\([^)]*\)\{\.book-link\}/);
    },
    tokenize(src, _tokens, lexer) {
      const m = src.match(/^\[([^\]]*)\]\(([^)]*)\)\{\.book-link\}/);
      if (!m) return undefined;
      return {
        type: "link",
        raw: m[0],
        href: m[2],
        title: null,
        isBookLink: true,
        tokens: lexer.inlineTokens(m[1]),
      };
    },
  },
});

module.exports = { CustomLink };
