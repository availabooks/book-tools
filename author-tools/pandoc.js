const { spawn } = require("child_process");

let pandocChecked = false;

/**
 * Runs the pandoc binary with args, piping input to stdin and collecting stdout.
 * @param {string[]} args - CLI arguments for pandoc.
 * @param {string} input - Text piped to pandoc's stdin.
 */
function runPandocProcess(args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn("pandoc", args, { windowsHide: true });
    const stdoutChunks = [];
    const stderrChunks = [];

    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));

    child.on("error", (error) => {
      if (error.code === "ENOENT") {
        reject(
          new Error(
            "pandoc was not found on PATH. Install it from https://pandoc.org/installing.html and reload the window.",
          ),
        );
        return;
      }
      reject(error);
    });

    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`pandoc exited with code ${code}: ${Buffer.concat(stderrChunks).toString("utf8")}`));
        return;
      }
      resolve(Buffer.concat(stdoutChunks).toString("utf8"));
    });

    child.stdin.on("error", () => {
      // Swallowed: a subsequent 'close'/'error' event carries the real failure.
    });
    child.stdin.write(input, "utf8");
    child.stdin.end();
  });
}

/**
 * Confirms pandoc is on PATH, throwing a friendly error once if it is not.
 * Cached after the first successful check.
 */
async function resolvePandoc() {
  if (pandocChecked) {
    return;
  }
  await runPandocProcess(["--version"], "");
  pandocChecked = true;
}

/**
 * Converts markdown to HTML the same way tools/utils.py's processDocument does:
 * markdown-smart input, numbered sections offset so the chapter's own H1 lands
 * on chapterNumber, no line wrapping.
 * @param {string} markdownText - Raw chapter markdown (may include YAML frontmatter).
 * @param {number} chapterNumber - The chapter's numeric id, e.g. 1 for "1.md".
 */
async function convertMarkdownToHtml(markdownText, chapterNumber) {
  await resolvePandoc();
  // Chapter markdown files never contain a real H1 (prependChapterHeading
  // adds it separately, after this runs), so pandoc has no level-1 heading
  // to increment past the offset — the offset itself is what shows up as
  // the parent number on the chapter's H2s. So this must equal
  // chapterNumber directly, not chapterNumber - 1 (verified against the
  // pandoc CLI: --number-offset=4 on H2-only markdown numbers sections
  // "4.1", not "5.1").
  const numberOffset = chapterNumber;
  const args = [
    "--from=markdown-smart",
    "--to=html",
    "-N",
    `--number-offset=${numberOffset}`,
    "--wrap=none",
  ];
  const output = await runPandocProcess(args, markdownText);
  // Windows pandoc.exe emits \r\n; normalize so later text writes don't double it up.
  return output.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

module.exports = {
  resolvePandoc,
  convertMarkdownToHtml,
};
