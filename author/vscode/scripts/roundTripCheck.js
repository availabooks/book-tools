#!/usr/bin/env node
/**
 * Validates chapterMarkdown.js's markdown <-> doc round trip against every
 * chapter in every book: parses each chapter, serializes it straight back
 * out, and compares the pandoc-rendered HTML of the original against the
 * round-tripped text. A mismatch means the WYSIWYG editor would corrupt or
 * silently change that chapter's content on save -- this is the concrete
 * gate for "round-trips through pandoc cleanly" called for by the chapter
 * editor plan, not just a visual check in the editor itself.
 *
 * A handful of differences are expected and are not bugs (see the plan and
 * chapterMarkdownExtensions/*.js comments for why): normalizing a raw <img>
 * to native ![]() markdown makes pandoc's implicit_figures extension wrap it
 * in a <figure>/<figcaption>; normalizing a raw <pre class="code"> to a
 * fenced code block drops the "code" class and lets pandoc's HTML writer
 * HTML-entity-escape its contents; list "tightness" (blank lines between
 * items) isn't preserved, so a loose list's <li> no longer wraps its text in
 * <p>; and pandoc's auto-computed <col style="width:...%"> table hints shift
 * slightly because they're derived from the source's exact column padding.
 * This script reports every mismatch without trying to classify which
 * category it falls into -- read the diff to judge whether a new failure is
 * one of the above or a real regression.
 *
 * Usage: node tools/author/vscode/scripts/roundTripCheck.js [bookName]
 * Requires the real `pandoc` CLI on PATH (see pandoc.js).
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");
const { parseChapterMarkdown, serializeChapterMarkdown } = require("../chapterMarkdown");

const BOOKS_DIR = path.join(__dirname, "..", "..", "..", "..", "books");
const requestedBook = process.argv[2];

/**
 * @param {string} text
 * @param {number} numberOffset
 */
function pandocHtml(text, numberOffset) {
  return execFileSync(
    "pandoc",
    ["--from=markdown-smart", "--to=html", "-N", `--number-offset=${numberOffset}`, "--wrap=none"],
    { input: text, encoding: "utf8" },
  ).replace(/\r\n/g, "\n");
}

function main() {
  const bookNames = fs
    .readdirSync(BOOKS_DIR)
    .filter((name) => fs.existsSync(path.join(BOOKS_DIR, name, "config.json")))
    .filter((name) => !requestedBook || name === requestedBook)
    .sort();

  let passCount = 0;
  const failures = [];

  for (const book of bookNames) {
    const chaptersDir = path.join(BOOKS_DIR, book, "chapters");
    const files = fs
      .readdirSync(chaptersDir)
      .filter((f) => f.endsWith(".md"))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    files.forEach((file, index) => {
      const filePath = path.join(chaptersDir, file);
      const original = fs.readFileSync(filePath, "utf8");
      const label = `${book}/${file}`;

      let roundTripped;
      try {
        roundTripped = serializeChapterMarkdown(parseChapterMarkdown(original));
      } catch (error) {
        failures.push({ label, message: `parse/serialize error: ${error.message}` });
        return;
      }

      let htmlOriginal;
      let htmlRoundTrip;
      try {
        htmlOriginal = pandocHtml(original, index + 1);
        htmlRoundTrip = pandocHtml(roundTripped, index + 1);
      } catch (error) {
        failures.push({ label, message: `pandoc error: ${error.message}` });
        return;
      }

      if (htmlOriginal === htmlRoundTrip) {
        passCount += 1;
        return;
      }

      const outDir = path.join(os.tmpdir(), "roundtrip-fail", book);
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, `${file}.orig.html`), htmlOriginal);
      fs.writeFileSync(path.join(outDir, `${file}.roundtrip.html`), htmlRoundTrip);
      fs.writeFileSync(path.join(outDir, `${file}.roundtrip.md`), roundTripped);
      failures.push({ label, message: `HTML differs, see ${outDir}` });
    });
  }

  console.log(`\nPASS: ${passCount}  FAIL: ${failures.length}\n`);
  failures.forEach((f) => console.log(`FAIL [${f.label}]: ${f.message}`));
  process.exitCode = failures.length > 0 ? 1 : 0;
}

main();
