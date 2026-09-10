/**
 * Normalizes a figure id into something safe to embed in pandoc's bracketed
 * attribute syntax (`{#fig:some-id}`) and its citation-shaped reference
 * syntax (`[@fig:some-id]`) -- both of those break silently (pandoc rejects
 * the whole attribute list or citation as malformed and leaves it as
 * literal, broken text in the output) if the id contains whitespace or
 * other punctuation. Applied at render time in image.js/figureRef.js (not
 * just in the editor UI that first suggests an id) so a doc carrying an
 * unsanitized figureId -- from hand-editing, an older save, or a UI bug --
 * can never actually reach the .md file in a way that corrupts a build.
 * @param {string} id
 */
function sanitizeFigureId(id) {
  return String(id || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

module.exports = { sanitizeFigureId };
