const { Node, mergeAttributes } = require("@tiptap/core");
const { sanitizeFigureId } = require("./figureId");

// Cross-chapter form only (chapterId set) -- see renderMarkdown/tokenizer below.
const SAME_CHAPTER_RE = /^\[@fig:([^\]\s]+)\]/;
const SAME_CHAPTER_SEARCH_RE = /\[@fig:[^\]\s]+\]/;
const CROSS_CHAPTER_RE = /^\[[^\]]*\]\(([^)#\s]+)#fig:([^)\s]+)\)\{\.figure-link\}/;
const CROSS_CHAPTER_SEARCH_RE = /\[[^\]]*\]\([^)#\s]+#fig:[^)\s]+\)\{\.figure-link\}/;

/**
 * An inline reference to a formal (crossref'd) figure -- either elsewhere in
 * the same chapter, e.g. "as shown in [Figure: The old ledger]", or in a
 * *different* chapter of the same book. `chapterId` is null for the
 * same-chapter case (the far more common one) and the target chapter's id
 * (matching config.json's chapters[].id) for the cross-chapter case.
 *
 * The two cases serialize completely differently, because pandoc-crossref
 * can only ever resolve a `[@fig:some-id]` reference within the *same*
 * pandoc invocation (see pandoc.js: one chapter per invocation) -- it has no
 * way to know a figure's number in a different chapter's own separate
 * invocation:
 *   - same chapter: pandoc-crossref's own reference syntax, `[@fig:some-id]`
 *     -- pandoc-crossref repurposes pandoc's existing citation syntax
 *     (`[@key]`) rather than inventing its own, so this is plain pandoc
 *     markdown, not a custom extension of it; without the pandoc-crossref
 *     filter it round-trips as an unresolved citation instead of "fig. N",
 *     but never as literal text.
 *   - cross-chapter: an ordinary pandoc link tagged `.figure-link`, mirroring
 *     bookLink.js's own `.book-link` convention -- `[fig:some-id](chapter-id
 *     #fig:some-id){.figure-link}`. html.js's rewriteFigureLinks resolves
 *     this at build time, once every chapter (including the target) has been
 *     built and its figures' real chapter-prefixed numbers are known -- see
 *     staticSite.js's two-pass build. The link text pandoc sees is just a
 *     placeholder; rewriteFigureLinks always replaces it with the real
 *     "fig. C.N".
 *
 * `label` is a snapshot of the target figure's caption text, captured at
 * insert time purely so the editor has something readable to display --
 * it is not itself part of the document's meaning and is never read back
 * from markdown (parseMarkdown always sets it to null; the actual figure
 * number only exists after a real build). If the source figure's caption
 * changes later, existing references keep their old snapshot until
 * re-inserted -- matching footnote.js's own "content is a snapshot, not a
 * live link" tradeoff.
 */
const FigureRef = Node.create({
  name: "figureRef",
  group: "inline",
  inline: true,
  atom: true,

  addAttributes() {
    return {
      figureId: { default: null },
      chapterId: { default: null },
      label: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-figure-ref]" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, { "data-figure-ref": node.attrs.figureId || "" }),
      `Figure: ${node.attrs.label || node.attrs.figureId || "?"}`,
    ];
  },

  addCommands() {
    return {
      insertFigureRef:
        (figureId, label, chapterId) =>
        ({ chain }) =>
          chain()
            .insertContent({ type: this.name, attrs: { figureId, label: label || null, chapterId: chapterId || null } })
            .run(),
    };
  },

  parseMarkdown: (token, h) =>
    h.createNode("figureRef", { figureId: token.figureId, chapterId: token.chapterId || null, label: null }),

  renderMarkdown: (node) => {
    const figureId = sanitizeFigureId(node.attrs?.figureId);
    const chapterId = node.attrs?.chapterId;
    if (!chapterId) {
      return `[@fig:${figureId}]`;
    }
    return `[fig:${figureId}](${chapterId}#fig:${figureId}){.figure-link}`;
  },

  markdownTokenizer: {
    name: "figureRef",
    level: "inline",
    start(src) {
      const sameChapter = SAME_CHAPTER_SEARCH_RE.exec(src);
      const crossChapter = CROSS_CHAPTER_SEARCH_RE.exec(src);
      const indices = [sameChapter?.index, crossChapter?.index].filter((i) => i !== undefined);
      return indices.length ? Math.min(...indices) : undefined;
    },
    tokenize(src) {
      const cross = CROSS_CHAPTER_RE.exec(src);
      if (cross) {
        return { type: "figureRef", raw: cross[0], chapterId: cross[1], figureId: cross[2] };
      }
      const same = SAME_CHAPTER_RE.exec(src);
      if (same) {
        return { type: "figureRef", raw: same[0], figureId: same[1], chapterId: null };
      }
      return undefined;
    },
  },
});

module.exports = { FigureRef };
