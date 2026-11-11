const { MarkdownManager } = require("@tiptap/markdown");
const { getSchema } = require("@tiptap/core");
const { Node: PMNode } = require("prosemirror-model");
const StarterKit = require("@tiptap/starter-kit").default;
const { TableKit } = require("@tiptap/extension-table");
const { Callout } = require("./chapterMarkdownExtensions/callout");
const {
  Footnote,
  setFootnoteDefs,
  beginFootnoteRender,
  endFootnoteRender,
} = require("./chapterMarkdownExtensions/footnote");
const { CustomHardBreak } = require("./chapterMarkdownExtensions/hardBreak");
const { CustomLink } = require("./chapterMarkdownExtensions/bookLink");
const { BracketedSpan } = require("./chapterMarkdownExtensions/bracketedSpan");
const { CustomImage } = require("./chapterMarkdownExtensions/image");
const { FigureRef } = require("./chapterMarkdownExtensions/figureRef");
const { RawImageBlock } = require("./chapterMarkdownExtensions/rawImage");
const { RawCodeBlock } = require("./chapterMarkdownExtensions/rawCodeBlock");

const FOOTNOTE_DEF_RE = /^\[\^([^\]]+)\]:\s*([\s\S]*)$/;
const THEMATIC_BREAK_RE = /^(-{3,}|\*{3,}|_{3,})\s*$/;

// @tiptap/markdown's default text-node serialization runs every text node
// through encodeHtmlEntities (unconditionally turning "&" into "&amp;", "<"
// into "&lt;", ">" into "&gt;") before escaping markdown syntax chars.
// That's backwards for a pandoc round trip: pandoc's markdown reader treats
// a bare "&"/"<"/">" in prose as literal text, so escaping them changes real
// chapter content (e.g. "Journal & Letters of" -> "Journal &amp; Letters
// of"). Escaping is only actually needed for the characters that pandoc's
// reader could otherwise misparse: "<" immediately before something that
// looks like a tag/autolink start, and "&" immediately before something
// that looks like an entity reference. Overriding this one method (rather
// than the framework exposing a config flag for it) is the only available
// hook -- confirmed against @tiptap/markdown@3.31.3's source.
MarkdownManager.prototype.encodeTextForMarkdown = function encodeTextForMarkdown(text, node, parentNode) {
  const isCode =
    (parentNode?.type != null && this.codeTypes.has(parentNode.type)) ||
    (node.marks || []).some((m) => this.codeTypes.has(typeof m === "string" ? m : m.type));
  if (isCode) {
    return text;
  }
  const pandocSafe = text.replace(/&(?=#?\w+;)/g, "&amp;").replace(/<(?=[a-zA-Z!?/])/g, "&lt;");
  return this.escapeMarkdownSyntax(pandocSafe);
};

/**
 * The chapter document schema, assembled once and shared by every parse and
 * serialize call. hardBreak and link are disabled in StarterKit and
 * replaced by CustomHardBreak/CustomLink (see chapterMarkdownExtensions/);
 * everything else in StarterKit (paragraphs, headings, emphasis/bold,
 * blockquotes, lists, horizontal rules, the default codeBlock node used by
 * RawCodeBlock's parseMarkdown) is used as-is.
 */
const chapterExtensions = [
  StarterKit.configure({ hardBreak: false, link: false }),
  TableKit,
  CustomImage,
  FigureRef,
  CustomLink,
  BracketedSpan,
  Callout,
  Footnote,
  CustomHardBreak,
  RawImageBlock,
  RawCodeBlock,
];

const mgr = new MarkdownManager({ extensions: chapterExtensions });

// Built once from the same extension list as mgr, purely so
// estimateBodyOffset (below) can construct a real prosemirror-model Node
// from a webview-sent doc JSON and use its position/text APIs -- mgr itself
// only exposes parse/serialize, not the underlying schema or Node class.
const schema = getSchema(chapterExtensions);

/**
 * Splits trailing footnote-definition paragraphs off the end of a chapter's
 * markdown body, matching the fithian convention (grouped at the bottom,
 * usually after a thematic break). Returns { body, defs: Map<label, text> }.
 * @param {string} text - Chapter markdown body (frontmatter already removed).
 */
function extractFootnoteDefs(text) {
  const blocks = text.split(/\n{2,}/);
  const defs = new Map();
  let cut = blocks.length;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const m = FOOTNOTE_DEF_RE.exec(blocks[i].trim());
    if (!m) break;
    defs.set(m[1], m[2]);
    cut = i;
  }
  if (cut === blocks.length) {
    return { body: text, defs };
  }
  if (cut > 0 && THEMATIC_BREAK_RE.test(blocks[cut - 1].trim())) {
    cut -= 1;
  }
  return { body: blocks.slice(0, cut).join("\n\n"), defs };
}

/**
 * Splits a chapter's optional `_$_`-prefixed YAML frontmatter block from its
 * body. Mirrors markdown.js's getPreProcessArgs's own lenient split-on
 * "---", but keeps the frontmatter text verbatim (untouched by the editor)
 * rather than parsing it -- frontmatter isn't authored prose.
 * @param {string} text - Full chapter file contents.
 */
function splitFrontmatter(text) {
  if (text.trim().slice(0, 3) !== "---") {
    return { frontmatter: null, body: text };
  }
  const parts = text.split("---");
  return { frontmatter: parts[1] || "", body: parts.slice(2).join("---") };
}

/**
 * Parses a chapter's body markdown (frontmatter already stripped) into a
 * ProseMirror-JSON doc, handling the same trailing-footnote-definitions
 * convention as parseChapterMarkdown. Split out of parseChapterMarkdown so
 * the raw-markdown-modal round trip (chapterEditor.js's "applyMarkdown"
 * handler) can reparse just the body text a webview textarea holds, without
 * needing to fabricate a frontmatter fence around it.
 * @param {string} bodyText - Chapter markdown body, no frontmatter fence.
 */
function parseChapterBody(bodyText) {
  const { body, defs } = extractFootnoteDefs(bodyText.replace(/^\n+/, ""));
  setFootnoteDefs(defs);
  const doc = mgr.parse(body);
  setFootnoteDefs(null);
  return doc;
}

/**
 * Inverse of parseChapterBody: serializes a ProseMirror-JSON doc to just its
 * markdown body text (no frontmatter fence), renumbering footnotes in
 * document order and regrouping their definitions at the end. Split out of
 * serializeChapterMarkdown so the raw-markdown-modal round trip
 * (chapterEditor.js's "getMarkdown" handler) can show/edit just the body --
 * frontmatter isn't authored prose and was never part of the live editor doc.
 * @param {object} doc - ProseMirror-JSON doc.
 */
function serializeChapterBody(doc) {
  beginFootnoteRender();
  let body = mgr.serialize(doc);
  const { defs } = endFootnoteRender();
  if (defs.length > 0) {
    body += `\n\n------------------------------------------------------------------------\n\n${defs.join("\n\n")}`;
  }
  return body;
}

/**
 * Parses a full chapter markdown file into { frontmatter, doc }, where doc
 * is a ProseMirror-JSON document usable with this module's schema (e.g. via
 * TipTap's Editor in a webview). frontmatter is the raw text between the
 * `---` fences, or null when the chapter has none.
 * @param {string} fullText - Full chapter file contents.
 */
function parseChapterMarkdown(fullText) {
  const { frontmatter, body: afterFrontmatter } = splitFrontmatter(fullText);
  const doc = parseChapterBody(afterFrontmatter);
  return { frontmatter, doc };
}

/**
 * Inverse of parseChapterMarkdown: serializes { frontmatter, doc } back to a
 * full chapter markdown file, renumbering footnotes in document order and
 * regrouping their definitions at the end.
 * @param {{ frontmatter: string|null, doc: object }} parsed
 */
function serializeChapterMarkdown({ frontmatter, doc }) {
  const body = serializeChapterBody(doc);
  if (frontmatter !== null && frontmatter !== undefined) {
    return `---${frontmatter}---\n\n${body}\n`;
  }
  return `${body}\n`;
}

/**
 * Best-effort estimate of where a ProseMirror doc position `pos` (e.g. the
 * live editor's current selection.from) lands as a character offset in that
 * same doc's serialized markdown body -- used to open the raw-markdown modal
 * (chapterEditor.js's "getMarkdown" handler) with its cursor already roughly
 * where the author was working, since there's no exact position mapping
 * between a ProseMirror doc and its markdown serialization (markdown syntax
 * characters like "**"/"#"/"> " have no corresponding doc position).
 *
 * Locates the top-level block node containing `pos`, serializes doc prefixes
 * up to (and through) that block to find the block's own span within the
 * full markdown text, then interpolates linearly within that span by how far
 * through the block's own plain-text content `pos` falls. Exact at block
 * boundaries; approximate within a block.
 * @param {object} doc - ProseMirror-JSON doc.
 * @param {number} pos - A ProseMirror document position (0..doc content size).
 */
function estimateBodyOffset(doc, pos) {
  const node = PMNode.fromJSON(schema, doc);
  const clamped = Math.max(0, Math.min(pos, node.content.size));
  if (node.childCount === 0) {
    return 0;
  }

  let childIndex = 0;
  let childOffset = 0;
  node.content.forEach((child, offset, index) => {
    if (clamped >= offset && clamped <= offset + child.nodeSize) {
      childIndex = index;
      childOffset = offset;
    }
  });
  const child = node.child(childIndex);

  const posWithinChild = Math.max(0, Math.min(clamped - childOffset - 1, child.content.size));
  const wholeChildText = child.textBetween(0, child.content.size, "\n", "￼");
  const prefixChildText = child.textBetween(0, posWithinChild, "\n", "￼");
  const ratio = wholeChildText.length > 0 ? prefixChildText.length / wholeChildText.length : 0;

  const beforeText = childIndex > 0 ? serializeChapterBody({ type: "doc", content: doc.content.slice(0, childIndex) }) : "";
  const throughText = serializeChapterBody({ type: "doc", content: doc.content.slice(0, childIndex + 1) });
  const blockText = throughText.slice(beforeText.length).replace(/^\n+/, "");
  const blockStart = throughText.length - blockText.length;

  return blockStart + Math.round(ratio * blockText.length);
}

module.exports = {
  parseChapterMarkdown,
  serializeChapterMarkdown,
  parseChapterBody,
  serializeChapterBody,
  estimateBodyOffset,
  mgr,
};
