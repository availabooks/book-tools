const { Editor } = require("@tiptap/core");
const StarterKit = require("@tiptap/starter-kit").default;
const { TableKit } = require("@tiptap/extension-table");
const { Callout } = require("../chapterMarkdownExtensions/callout");
const { Footnote } = require("../chapterMarkdownExtensions/footnote");
const { CustomHardBreak } = require("../chapterMarkdownExtensions/hardBreak");
const { CustomLink } = require("../chapterMarkdownExtensions/bookLink");
const { BracketedSpan } = require("../chapterMarkdownExtensions/bracketedSpan");
const { CustomImage } = require("../chapterMarkdownExtensions/image");
const { FigureRef } = require("../chapterMarkdownExtensions/figureRef");
const { SpellCheck } = require("./spellcheck/spellcheckExtension");
const { Search } = require("./search/searchExtension");

/**
 * Resolves a node's stored `src` to something the webview can actually load:
 * a book-local "images/<fileName>" reference becomes that file's
 * asWebviewUri (imagesBaseUri, computed once by chapterEditor.js from the
 * book's images/ folder); anything else (an http(s)/data URL, or a path that
 * doesn't look like our local-images convention) passes through unchanged.
 * @param {string} imagesBaseUri - webview.asWebviewUri(bookDir/images), or "" if unknown.
 */
function makeResolveSrc(imagesBaseUri) {
  return (src) => {
    if (!src || !imagesBaseUri) return src;
    const match = /^\.?\/?images\/(.+)$/.exec(src);
    if (!match) return src;
    return `${imagesBaseUri}/${match[1]}`;
  };
}

/**
 * The chapter document schema for the LIVE editing surface. This must stay
 * in lockstep with chapterMarkdown.js's own extension list (same node/mark
 * types) so a doc parsed on the extension-host side loads here without a
 * schema mismatch, and a doc produced here serializes back cleanly there.
 * The markdown-only extensions (RawImageBlock, RawCodeBlock) are
 * deliberately omitted -- they only normalize raw HTML on parse, which
 * already happened before this doc ever reaches the webview, and they
 * don't add any node type of their own.
 * @param {string} [imagesBaseUri] - See makeResolveSrc.
 * @param {string[]} [customWords] - This book's accepted words (dictionary.json). See spellcheckExtension.js.
 * @param {(hit: object) => void} [onWordClick] - See spellcheckExtension.js.
 */
function chapterExtensions(imagesBaseUri, customWords, onWordClick) {
  return [
    StarterKit.configure({ hardBreak: false, link: false }),
    TableKit,
    CustomImage.configure({ resolveSrc: makeResolveSrc(imagesBaseUri) }),
    FigureRef,
    CustomLink,
    BracketedSpan,
    Callout,
    Footnote,
    CustomHardBreak,
    SpellCheck.configure({ customWords, onWordClick }),
    Search,
  ];
}

/**
 * Creates a live TipTap editor bound to a DOM element.
 * @param {object} options
 * @param {HTMLElement} options.element - Mount point.
 * @param {object} options.content - ProseMirror-JSON doc (from chapterMarkdown.js's parseChapterMarkdown).
 * @param {string} [options.imagesBaseUri] - See makeResolveSrc.
 * @param {(doc: object) => void} [options.onUpdate] - Called with editor.getJSON() after every edit.
 * @param {string[]} [options.customWords] - See chapterExtensions.
 * @param {(hit: object) => void} [options.onWordClick] - See chapterExtensions.
 */
function createEditor({ element, content, imagesBaseUri, onUpdate, customWords, onWordClick }) {
  return new Editor({
    element,
    extensions: chapterExtensions(imagesBaseUri, customWords, onWordClick),
    content,
    onUpdate: ({ editor }) => {
      if (onUpdate) onUpdate(editor.getJSON());
    },
  });
}

window.ChapterEditorCore = { createEditor };
