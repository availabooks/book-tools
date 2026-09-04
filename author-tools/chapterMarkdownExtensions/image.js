const ImageBase = require("@tiptap/extension-image").default;

/**
 * Extends the stock Image node to round-trip width/height via pandoc's
 * link_attributes syntax (`{width=400 height=310}`), which the default
 * renderMarkdown drops even though the node already tracks these attrs
 * (verified against the pandoc CLI: this attribute suffix produces
 * identical width="..."/height="..." on the rendered <img>).
 */
const CustomImage = ImageBase.extend({
  renderMarkdown: (node) => {
    const { src = "", alt = "", title = "", width, height } = node.attrs || {};
    const base = title ? `![${alt}](${src} "${title}")` : `![${alt}](${src})`;
    const attrParts = [];
    if (width) attrParts.push(`width=${width}`);
    if (height) attrParts.push(`height=${height}`);
    return attrParts.length > 0 ? `${base}{${attrParts.join(" ")}}` : base;
  },
});

module.exports = { CustomImage };
