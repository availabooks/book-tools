const { MarkdownManager } = require("@tiptap/markdown");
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
const { CustomImage } = require("./chapterMarkdownExtensions/image");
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
const mgr = new MarkdownManager({
  extensions: [
    StarterKit.configure({ hardBreak: false, link: false }),
    TableKit,
    CustomImage,
    CustomLink,
    Callout,
    Footnote,
    CustomHardBreak,
    RawImageBlock,
    RawCodeBlock,
  ],
});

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
 * Parses a full chapter markdown file into { frontmatter, doc }, where doc
 * is a ProseMirror-JSON document usable with this module's schema (e.g. via
 * TipTap's Editor in a webview). frontmatter is the raw text between the
 * `---` fences, or null when the chapter has none.
 * @param {string} fullText - Full chapter file contents.
 */
function parseChapterMarkdown(fullText) {
  const { frontmatter, body: afterFrontmatter } = splitFrontmatter(fullText);
  const { body, defs } = extractFootnoteDefs(afterFrontmatter.replace(/^\n+/, ""));
  setFootnoteDefs(defs);
  const doc = mgr.parse(body);
  setFootnoteDefs(null);
  return { frontmatter, doc };
}

/**
 * Inverse of parseChapterMarkdown: serializes { frontmatter, doc } back to a
 * full chapter markdown file, renumbering footnotes in document order and
 * regrouping their definitions at the end.
 * @param {{ frontmatter: string|null, doc: object }} parsed
 */
function serializeChapterMarkdown({ frontmatter, doc }) {
  beginFootnoteRender();
  let body = mgr.serialize(doc);
  const { defs } = endFootnoteRender();
  if (defs.length > 0) {
    body += `\n\n------------------------------------------------------------------------\n\n${defs.join("\n\n")}`;
  }
  if (frontmatter !== null && frontmatter !== undefined) {
    return `---${frontmatter}---\n\n${body}\n`;
  }
  return `${body}\n`;
}

module.exports = { parseChapterMarkdown, serializeChapterMarkdown, mgr };
