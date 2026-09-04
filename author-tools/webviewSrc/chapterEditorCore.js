const { Editor } = require("@tiptap/core");
const StarterKit = require("@tiptap/starter-kit").default;
const { TableKit } = require("@tiptap/extension-table");
const { Callout } = require("../chapterMarkdownExtensions/callout");
const { Footnote } = require("../chapterMarkdownExtensions/footnote");
const { CustomHardBreak } = require("../chapterMarkdownExtensions/hardBreak");
const { CustomLink } = require("../chapterMarkdownExtensions/bookLink");
const { CustomImage } = require("../chapterMarkdownExtensions/image");

/**
 * The chapter document schema for the LIVE editing surface. This must stay
 * in lockstep with chapterMarkdown.js's own extension list (same node/mark
 * types) so a doc parsed on the extension-host side loads here without a
 * schema mismatch, and a doc produced here serializes back cleanly there.
 * The markdown-only extensions (RawImageBlock, RawCodeBlock) are
 * deliberately omitted -- they only normalize raw HTML on parse, which
 * already happened before this doc ever reaches the webview, and they
 * don't add any node type of their own.
 */
function chapterExtensions() {
  return [
    StarterKit.configure({ hardBreak: false, link: false }),
    TableKit,
    CustomImage,
    CustomLink,
    Callout,
    Footnote,
    CustomHardBreak,
  ];
}

/**
 * Creates a live TipTap editor bound to a DOM element.
 * @param {object} options
 * @param {HTMLElement} options.element - Mount point.
 * @param {object} options.content - ProseMirror-JSON doc (from chapterMarkdown.js's parseChapterMarkdown).
 * @param {(doc: object) => void} [options.onUpdate] - Called with editor.getJSON() after every edit.
 */
function createEditor({ element, content, onUpdate }) {
  return new Editor({
    element,
    extensions: chapterExtensions(),
    content,
    onUpdate: ({ editor }) => {
      if (onUpdate) onUpdate(editor.getJSON());
    },
  });
}

window.ChapterEditorCore = { createEditor };
