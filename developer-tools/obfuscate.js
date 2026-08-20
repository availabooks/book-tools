const path = require("path");
const JavaScriptObfuscator = require("javascript-obfuscator");

/**
 * Obfuscates JS via the javascript-obfuscator npm package, in-process —
 * port of tools/obfuscate.js, which tools/obfuscate-api.py instead shells
 * out to via `node obfuscate.js`.
 *
 * identifiersPrefix is derived from fileName because several api files end
 * up loaded together on the same page (see api/websql.js and friends' fresh
 * <script> tags). With renameGlobals:false, javascript-obfuscator still
 * emits its own internal string-array/decoder helpers as top-level
 * `function` declarations, which become real `window` properties. Without a
 * per-file prefix, two files obfuscated separately can generate the same
 * helper name — whichever loads second silently clobbers the first's on
 * `window`, so the first file's string lookups start returning the second
 * file's strings.
 * @param {string} source - Raw JS source.
 * @param {string} fileName - Original file name (used only to derive the prefix).
 */
function obfuscateJs(source, fileName) {
  const baseName = path.basename(fileName, path.extname(fileName));
  const prefix = `${baseName.replace(/[^a-zA-Z0-9_]/g, "_") || "obf"}_`;

  const options = {
    compact: true,
    controlFlowFlattening: false,
    deadCodeInjection: false,
    stringArray: true,
    stringArrayThreshold: 0.75,
    numbersToExpressions: false,
    simplify: true,
    shuffleStringArray: true,
    splitStrings: false,
    renameGlobals: false,
    identifiersPrefix: prefix,
  };

  const result = JavaScriptObfuscator.obfuscate(source, options);
  return result.getObfuscatedCode();
}

module.exports = {
  obfuscateJs,
};
