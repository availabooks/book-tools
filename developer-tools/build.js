const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const EXTENSIONS = {
  developer: { dir: "developer-tools", label: "Availabooks Developer Tools" },
  author: { dir: "author-tools", label: "Availabooks Author Tools" },
  blogger: { dir: "blogger-tools", label: "Availabooks Blogger Tools" },
};

/**
 * Runs a shell command, streaming stdout/stderr line-by-line to log.
 * @param {string} command
 * @param {string} cwd
 * @param {(text: string) => void} log
 */
function runCommand(command, cwd, log) {
  return new Promise((resolve, reject) => {
    log(`$ ${command}`);
    const child = spawn(command, { cwd, shell: true });

    const logChunk = (chunk) => {
      const text = chunk.toString();
      const lines = text.split(/\r?\n/);
      lines.forEach((line, index) => {
        if (index === lines.length - 1 && line === "") {
          return;
        }
        log(line);
      });
    };
    child.stdout.on("data", logChunk);
    child.stderr.on("data", logChunk);

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} exited with code ${code}`));
      }
    });
  });
}

/**
 * Runs `npm install` and `npx vsce package` inside tools/<target>/, matching
 * the manual packaging steps in each extension's README. Returns the path to
 * the generated .vsix, computed from package.json's name/version — vsce's
 * own default output naming.
 * @param {string} repoRoot - Absolute path to the monorepo root.
 * @param {'developer'|'author'|'blogger'} target
 * @param {(text: string) => void} log
 */
async function buildExtensionVsix(repoRoot, target, log) {
  const info = EXTENSIONS[target];
  if (!info) {
    throw new Error(`Unknown build target: ${target}`);
  }
  const cwd = path.join(repoRoot, "tools", info.dir);

  log(`Building ${info.label} (in ${cwd})`);
  await runCommand("npm install", cwd, log);
  await runCommand("npx vsce package", cwd, log);
  log(`\n${info.label} packaged. Check tools/${info.dir}/ for the generated .vsix.`);

  const { name, version } = JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf8"));
  const vsixPath = path.join(cwd, `${name}-${version}.vsix`);
  if (!fs.existsSync(vsixPath)) {
    throw new Error(`Expected vsce to produce '${vsixPath}', but it wasn't found.`);
  }
  return vsixPath;
}

module.exports = {
  runCommand,
  buildExtensionVsix,
};
