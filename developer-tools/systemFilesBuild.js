const fs = require("fs");
const path = require("path");

const { listApiFiles } = require("./repo");
const { obfuscateJs } = require("./obfuscate");

/**
 * Builds the Cloudflare-deployable mirror of tools/api/: every file copied
 * as-is into outDir/dev/, and again into outDir/stable/ with .js files run
 * through obfuscateJs (matching the existing dev=readable/stable=obfuscated
 * convention already used when publishing to Blogger).
 * @param {string} repoRoot - Absolute path to the monorepo root.
 * @param {string} outDir - Absolute path to write dev/ and stable/ into.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
function buildSystemFiles(repoRoot, outDir, log) {
  const apiDir = path.join(repoRoot, "tools", "api");
  const devDir = path.join(outDir, "dev");
  const stableDir = path.join(outDir, "stable");
  fs.mkdirSync(devDir, { recursive: true });
  fs.mkdirSync(stableDir, { recursive: true });

  const files = listApiFiles(repoRoot);
  for (const fileName of files) {
    const contents = fs.readFileSync(path.join(apiDir, fileName), "utf8");
    fs.writeFileSync(path.join(devDir, fileName), contents, "utf8");

    const stableContents = fileName.endsWith(".js") ? obfuscateJs(contents, fileName) : contents;
    fs.writeFileSync(path.join(stableDir, fileName), stableContents, "utf8");

    log(`  Wrote dev/${fileName}, stable/${fileName}`);
  }

  return { fileCount: files.length, outDir };
}

module.exports = {
  buildSystemFiles,
};
