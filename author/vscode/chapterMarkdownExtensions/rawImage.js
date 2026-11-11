const { Extension } = require("@tiptap/core");

/** @param {string} attrString - The inside of an HTML tag's attribute list. */
function parseHtmlAttrs(attrString) {
  const attrs = {};
  const re = /(\w+)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(attrString))) {
    attrs[m[1]] = m[2];
  }
  return attrs;
}

/**
 * Normalizes a standalone raw <img .../> HTML block (used in the fithian
 * book instead of markdown image syntax) into a native image node, so it's
 * visually editable. Round-trips as plain ![]() markdown on save -- this
 * changes those chapters' on-disk markdown text the first time they're
 * re-saved through the new editor (a real, reviewable git diff), though the
 * rendered HTML is equivalent (verified against the pandoc CLI) except that
 * pandoc's implicit_figures extension then wraps a solo image paragraph in
 * a <figure>/<figcaption>, which raw HTML passthrough never triggered.
 */
const RawImageBlock = Extension.create({
  name: "rawImageBlock",
  markdownTokenizer: {
    name: "rawImageBlock",
    level: "block",
    start(src) {
      return src.search(/^<img\s[^>]*>/m);
    },
    tokenize(src) {
      const m = src.match(/^<img\s([^>]*?)\/?>\n?/);
      if (!m) return undefined;
      const attrs = parseHtmlAttrs(m[1]);
      return { type: "rawImageBlock", raw: m[0], attrs };
    },
  },
  parseMarkdown: (token, h) => {
    const { src, title, alt, width, height } = token.attrs;
    return h.createNode("paragraph", {}, [
      h.createNode(
        "image",
        {
          src: src || null,
          title: title || null,
          alt: alt || null,
          width: width || null,
          height: height || null,
        },
        [],
      ),
    ]);
  },
});

module.exports = { RawImageBlock };
