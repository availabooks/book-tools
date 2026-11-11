/**
 * Raw Hunspell dictionary text, inlined at build time by esbuild's text
 * loader (see scripts/buildChapterEditor.js) so chapterEditorCore.bundle.js
 * carries the whole en_US dictionary with it -- no runtime file read, no
 * network fetch, which the chapter editor webview's CSP (default-src 'none')
 * wouldn't allow anyway. Pulled from dictionary-en's own data files by
 * relative path rather than through the package's `dictionary-en` import
 * itself, since that package's index.js reads them asynchronously off disk
 * (fine for Node, not bundleable into a single browser script).
 */
module.exports = {
  aff: require("../../node_modules/dictionary-en/index.aff"),
  dic: require("../../node_modules/dictionary-en/index.dic"),
};
