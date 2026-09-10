const ImageBase = require("@tiptap/extension-image").default;
const { mergeAttributes } = require("@tiptap/core");
const { parsePandocAttrs } = require("./callout");
const { sanitizeFigureId } = require("./figureId");

const FIG_ID_PREFIX = "fig:";

// A solo `![alt](src "title")` optionally followed, with no intervening
// space, by a pandoc bracketed attribute list (`{#fig:id width=400 ...}`).
// Anchored (^) for tokenize() itself; IMAGE_ATTRS_SEARCH_RE below is the
// same shape unanchored, used only to find where it starts within a larger
// string (mirrors bookLink.js's own start()/tokenize() regex pair).
const IMAGE_ATTRS_RE = /^!\[([^\]]*)\]\((\S+?)(?:\s+"([^"]*)")?\)\s*\{([^}\n]*)\}/;
const IMAGE_ATTRS_SEARCH_RE = /!\[[^\]]*\]\([^)\s]+(?:\s+"[^"]*")?\)\s*\{[^}\n]*\}/;

/**
 * Extends the stock Image node to round-trip width/height and a formal
 * figure id via pandoc's bracketed attribute list syntax
 * (`{#fig:some-id width=400 height=310}`, verified against the pandoc CLI).
 * An image's `alt` text doubles as its pandoc figure caption -- pandoc's
 * implicit_figures extension (on by default) wraps any solo image with
 * non-empty alt text in a `<figure>/<figcaption>` regardless of whether it
 * carries a `fig:`-prefixed id; the id is what pandoc-crossref (see
 * pandoc.js) keys off of to actually number a figure and make it
 * cross-referenceable via `[@fig:some-id]` (see figureRef.js) -- a solo
 * image with alt text but no such id still renders as a plain (unnumbered)
 * captioned figure. `figureId` stores the id with the "fig:" prefix
 * stripped (editor UI concern only); it's re-added on render.
 *
 * Also adds a `resolveSrc` option, used only by the live editing webview
 * (chapterEditorCore.js's CustomImage.configure) to display a book's local
 * "images/<fileName>" references as an actual on-disk image -- a webview
 * can't load a relative filesystem path directly, so resolveSrc there maps
 * it to that file's asWebviewUri. This only affects the rendered <img>'s
 * src attribute (renderHTML, DOM-only); node.attrs.src -- what
 * renderMarkdown reads -- and the extension-host's own parse/serialize
 * (chapterMarkdown.js, which never configures resolveSrc) are unaffected.
 */
const CustomImage = ImageBase.extend({
  addOptions() {
    return {
      ...this.parent?.(),
      resolveSrc: (src) => src,
    };
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      figureId: { default: null },
    };
  },
  // Editor-display concern only (DOM rendering never happens on the
  // extension-host side, which only ever calls parseMarkdown/renderMarkdown
  // above) -- an <img>'s alt attribute isn't visible in a browser, so
  // without this a captioned figure would look identical to an uncaptioned
  // one while editing. Wraps in a <figure>/<figcaption> once there's a
  // caption to show, prefixed with "Figure:" for a formal (numbered) one so
  // it reads the same way figureRef.js's own reference chip does -- the
  // real "Figure N" only exists after a pandoc-crossref build.
  renderHTML({ node, HTMLAttributes }) {
    const attrs = mergeAttributes(this.options.HTMLAttributes, HTMLAttributes);
    if (attrs.src) {
      attrs.src = this.options.resolveSrc(attrs.src);
    }
    const caption = node.attrs.alt;
    if (!caption) {
      return ["img", attrs];
    }
    return [
      "figure",
      { class: "editor-image-figure" },
      ["img", attrs],
      ["figcaption", {}, node.attrs.figureId ? `Figure: ${caption}` : caption],
    ];
  },
  renderMarkdown: (node) => {
    const { src = "", alt = "", title = "", width, height, figureId } = node.attrs || {};
    const base = title ? `![${alt}](${src} "${title}")` : `![${alt}](${src})`;
    const attrParts = [];
    const safeFigureId = figureId ? sanitizeFigureId(figureId) : "";
    if (safeFigureId) attrParts.push(`#${FIG_ID_PREFIX}${safeFigureId}`);
    if (width) attrParts.push(`width=${width}`);
    if (height) attrParts.push(`height=${height}`);
    return attrParts.length > 0 ? `${base}{${attrParts.join(" ")}}` : base;
  },

  parseMarkdown: (token, h) => {
    return h.createNode("image", {
      src: token.href,
      title: token.title || null,
      alt: token.text,
      width: token.width || null,
      height: token.height || null,
      figureId: token.figureId || null,
    });
  },

  // Only claims images followed by a bracketed attribute list; a plain
  // `![alt](src)` (the vast majority of the corpus) falls through
  // (tokenize returns undefined) to the stock image tokenizer inherited
  // from ImageBase, which this shares parseMarkdown with (both produce a
  // token of type "image" -- see bookLink.js for the same sharing pattern).
  markdownTokenizer: {
    name: "imageAttrs",
    level: "inline",
    start(src) {
      const m = IMAGE_ATTRS_SEARCH_RE.exec(src);
      return m ? m.index : undefined;
    },
    tokenize(src) {
      const m = IMAGE_ATTRS_RE.exec(src);
      if (!m) return undefined;
      const attrs = parsePandocAttrs(m[4]);
      const figureId = attrs.id && attrs.id.startsWith(FIG_ID_PREFIX) ? attrs.id.slice(FIG_ID_PREFIX.length) : null;
      return {
        type: "image",
        raw: m[0],
        href: m[2],
        title: m[3] || null,
        text: m[1],
        width: attrs.width || null,
        height: attrs.height || null,
        figureId,
      };
    },
  },
});

module.exports = { CustomImage };
