const fs = require("fs");
const path = require("path");

const { listSystemFiles } = require("./repo");

/**
 * Promotes tools/system-files/dev/ to tools/system-files/stable/: every file
 * copied as-is, removing any stable/ file left over from a dev/ file that no
 * longer exists. dev/ and stable/ are both real, git-tracked source — this
 * is the explicit "I've verified dev, ship it to everyone else" action, so
 * the copy shows up as a normal reviewable diff in tools/ (the private repo
 * these live in) rather than happening silently on every deploy.
 * @param {string} repoRoot - Absolute path to the monorepo root.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
function promoteDevToStable(repoRoot, log) {
  const devDir = path.join(repoRoot, "tools", "system-files", "dev");
  const stableDir = path.join(repoRoot, "tools", "system-files", "stable");
  fs.mkdirSync(stableDir, { recursive: true });

  const files = listSystemFiles(repoRoot, "dev");
  const fileSet = new Set(files);
  for (const existing of fs.readdirSync(stableDir)) {
    if (!fileSet.has(existing)) {
      fs.rmSync(path.join(stableDir, existing), { force: true });
      log(`  Removed stale stable/${existing}`);
    }
  }

  for (const fileName of files) {
    const contents = fs.readFileSync(path.join(devDir, fileName), "utf8");
    fs.writeFileSync(path.join(stableDir, fileName), contents, "utf8");
    log(`  Wrote stable/${fileName}`);
  }

  return { fileCount: files.length, stableDir };
}

module.exports = {
  promoteDevToStable,
};
