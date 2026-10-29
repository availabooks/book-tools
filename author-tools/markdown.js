const fs = require("fs");
const path = require("path");
const yaml = require("js-yaml");

const { convertMarkdownToHtml } = require("./pandoc");
const { runPreProcess, prefixFigureNumbers } = require("./html");

const CIRCUIT_LAB_CLASS = /(?:^|\s)\.circuit-lab(?=\s|$)/;
const CODE_FENCE_OPEN = /^(```+|~~~+)/;
const DIV_OPEN = /^(:+)\s*\{\s*([^}]*)\}\s*$/;
const DIV_CLOSE = /^(:+)\s*$/;

/**
 * Attribute list leftover after stripping `.circuit-lab`, or null when the
 * fenced div is not a circuit lab.
 * @param {string} inner - Content between `{` and `}`.
 */
function leftoverCircuitLabAttrs(inner) {
  if (!CIRCUIT_LAB_CLASS.test(inner)) {
    return null;
  }
  return inner.replace(CIRCUIT_LAB_CLASS, " ").replace(/\s+/g, " ").trim();
}

/**
 * Rewrites `::: {.circuit-lab ...}` YAML divs into fenced `circuit-lab` code
 * blocks so pandoc keeps the YAML as a `pre.circuit-lab`. Divs collapse to one
 * `<p>`, which the circuit-lab client cannot parse. Existing ` ```circuit-lab `
 * fences, and any `:::` nested inside a code fence, are left unchanged.
 * @param {string} markdown - Chapter markdown.
 */
function protectCircuitLabDivs(markdown) {
  const source = String(markdown);
  const newlineMatch = /\r\n|\n|\r/.exec(source);
  const newline = newlineMatch ? newlineMatch[0] : "\n";
  const lines = source.split(/\r\n|\n|\r/);
  const out = [];
  let i = 0;
  let codeFence = null;

  while (i < lines.length) {
    const line = lines[i];

    if (codeFence) {
      out.push(line);
      if (line.startsWith(codeFence) && /^(```+|~~~+)\s*$/.test(line)) {
        codeFence = null;
      }
      i += 1;
      continue;
    }

    const codeOpen = CODE_FENCE_OPEN.exec(line);
    if (codeOpen) {
      codeFence = codeOpen[1];
      out.push(line);
      i += 1;
      continue;
    }

    const divOpen = DIV_OPEN.exec(line);
    const leftover = divOpen ? leftoverCircuitLabAttrs(divOpen[2]) : null;
    if (!divOpen || leftover === null) {
      out.push(line);
      i += 1;
      continue;
    }

    const fenceLen = divOpen[1].length;
    const body = [];
    i += 1;
    while (i < lines.length) {
      const closer = DIV_CLOSE.exec(lines[i]);
      if (closer && closer[1].length >= fenceLen) {
        i += 1;
        break;
      }
      body.push(lines[i]);
      i += 1;
    }
    const info = leftover ? `circuit-lab {${leftover}}` : "circuit-lab";
    out.push("```" + info);
    out.push(...body);
    out.push("```");
  }

  return out.join(newline);
}

/**
 * Pulls "_$_"-prefixed pre-process params out of a chapter's YAML frontmatter.
 * Mirrors tools/utils.py's getPreProcessArgs, including its lenient split-on-"---".
 * @param {string} fileContents - Full markdown file contents.
 */
function getPreProcessArgs(fileContents) {
  if (fileContents.trim().slice(0, 3) !== "---") {
    return {};
  }
  const parts = fileContents.split("---");
  const parsed = yaml.load(parts[1] || "") || {};
  const preProcessArgs = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key.slice(0, 3) === "_$_") {
      preProcessArgs[key.slice(3)] = value;
    }
  }
  return preProcessArgs;
}

/**
 * Converts a chapter's markdown to HTML. Mirrors tools/utils.py's
 * processDocument, minus its "import" module divs — the static-site build
 * now reads those straight from frontmatter (see chapterModules) and turns
 * them into <script> tags in the page's <head> instead of markers for a
 * runtime loader to find (see tools/system-files/<version>/template.html).
 * Circuit-lab fenced divs are rewritten to code fences first
 * (see protectCircuitLabDivs) so pandoc keeps the YAML as pre.circuit-lab.
 * @param {string} fileContents - Full markdown file contents.
 * @param {string} chapterBase - Chapter id without extension, e.g. '1'.
 * @param {number} [chapterNumber] - Numeric heading offset for pandoc's -N
 *   (see pandoc.js's convertMarkdownToHtml). Defaults to Number(chapterBase),
 *   which only works when chapterBase is itself a plain number (e.g. '1' for
 *   1.md) — books whose chapter files are named descriptively (e.g.
 *   '01-welcome.md') must pass this explicitly (see staticSite.js's
 *   versioned build, which uses the chapter's position within its version).
 */
async function processDocument(fileContents, chapterBase, chapterNumber = Number(chapterBase)) {
  return convertMarkdownToHtml(protectCircuitLabDivs(fileContents), chapterNumber);
}

/**
 * Module names declared in a chapter's frontmatter (`_$_import: a, b`), used
 * to generate that chapter's <script> tags for the static site's <head>.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} chapterBase - Chapter id without extension, e.g. '1'.
 */
function chapterModules(bookDir, chapterBase) {
  const fileContents = fs.readFileSync(
    path.join(bookDir, "chapters", `${chapterBase}.md`),
    "utf8",
  );
  const { import: importValue } = getPreProcessArgs(fileContents);
  if (!importValue) {
    return [];
  }
  return String(importValue)
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
}

/**
 * Converts a local markdown chapter to HTML the same way a published post
 * would render, including the ai-conversation preprocessing pass. Pure (no
 * vscode dependency) so it's usable from both the vscode-aware publish path
 * and the static-site build path.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} chapterBase - Chapter id without extension, e.g. '1'.
 * @param {number} [chapterNumber] - See processDocument. Also used to prefix
 *   this chapter's formal figure numbers (see html.js's prefixFigureNumbers).
 */
async function localChapterHtml(bookDir, chapterBase, chapterNumber) {
  const fileContents = fs.readFileSync(
    path.join(bookDir, "chapters", `${chapterBase}.md`),
    "utf8",
  );
  const resolvedChapterNumber = chapterNumber === undefined ? Number(chapterBase) : chapterNumber;
  const html = await processDocument(fileContents, chapterBase, resolvedChapterNumber);
  return runPreProcess(prefixFigureNumbers(html, resolvedChapterNumber));
}

module.exports = {
  getPreProcessArgs,
  processDocument,
  protectCircuitLabDivs,
  chapterModules,
  localChapterHtml,
};
