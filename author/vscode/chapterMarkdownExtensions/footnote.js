const { Node } = require("@tiptap/core");

// Footnote content is threaded through module-level state rather than node
// attrs because pandoc keeps a footnote's definition text physically
// separate from its `[^n]` reference point (grouped at the chapter's end),
// while this node's ProseMirror content holds the definition inline for
// WYSIWYG editing. chapterMarkdown.js's extractFootnoteDefs/footnote-render
// pair set these immediately before each parse/serialize call.
let currentDefs = null;
let renderState = null;

/**
 * A footnote, modeled as a single node carrying its own definition content
 * inline (rather than as pandoc's own separate reference+definition pair),
 * so its text can be edited directly at its point of use instead of by
 * scrolling to the bottom of the file -- the main WYSIWYG win over
 * hand-writing `[^1]` / `[^1]: ...` pairs. v1 keeps this content directly
 * editable in the main flow (atom: false) rather than behind a floating
 * popup NodeView (ProseMirror's own footnote example uses a nested
 * EditorView for that; out of scope here for now). Content is inline-only
 * (no nested paragraphs) -- matches every footnote in the corpus today
 * (each is a single short sentence).
 */
const Footnote = Node.create({
  name: "footnote",
  group: "inline",
  inline: true,
  content: "inline*",
  atom: false,

  parseHTML() {
    return [{ tag: "sup[data-footnote]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["sup", { "data-footnote": true, ...HTMLAttributes }, 0];
  },

  addCommands() {
    return {
      insertFootnote:
        () =>
        ({ chain }) =>
          chain()
            .insertContent({ type: this.name, content: [{ type: "text", text: "note" }] })
            .run(),
    };
  },

  parseMarkdown: (token, h) => {
    return h.createNode("footnote", {}, h.parseInline(token.defTokens || []));
  },

  renderMarkdown: (node, h) => {
    if (!renderState) {
      throw new Error("footnote renderMarkdown called outside a beginFootnoteRender/endFootnoteRender pair");
    }
    renderState.counter += 1;
    const n = renderState.counter;
    const content = h.renderChildren(node.content || []);
    renderState.defs.push(`[^${n}]: ${content}`);
    return `[^${n}]`;
  },

  markdownTokenizer: {
    name: "footnote",
    level: "inline",
    start(src) {
      const m = src.match(/\[\^([^\]]+)\]/);
      return m ? m.index : undefined;
    },
    tokenize(src, _tokens, lexer) {
      const m = src.match(/^\[\^([^\]]+)\]/);
      if (!m) return undefined;
      const label = m[1];
      // Falls through to plain text (rather than an empty footnote) when
      // the label has no matching definition -- e.g. a literal "[^x]" typed
      // as prose, or defs not loaded outside a parseChapterMarkdown call.
      if (!currentDefs || !currentDefs.has(label)) return undefined;
      const defText = currentDefs.get(label);
      return {
        type: "footnote",
        raw: m[0],
        label,
        defTokens: lexer.inlineTokens(defText),
      };
    },
  },
});

/** @param {Map<string, string>|null} map - label -> definition markdown text. */
function setFootnoteDefs(map) {
  currentDefs = map;
}

/** Starts a render pass: numbers footnotes in document order, collects their defs. */
function beginFootnoteRender() {
  renderState = { counter: 0, defs: [] };
}

/** Ends the current render pass, returning { counter, defs: string[] }. */
function endFootnoteRender() {
  const result = renderState;
  renderState = null;
  return result;
}

module.exports = { Footnote, setFootnoteDefs, beginFootnoteRender, endFootnoteRender };
