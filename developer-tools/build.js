const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

// packageCommand defaults to `npx vsce package`. The author extension has its
// own script because it depends on ../core through a file: link, which vsce
// can't package as a symlink (see author/vscode/package.json's "package").
const EXTENSIONS = {
  developer: { dir: "developer-tools", label: "Availabooks Developer Tools" },
  author: { dir: "author/vscode", label: "Availabooks Author Tools", packageCommand: "npm run package" },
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
 * Adds 1 to the patch number of package.json's "version", editing just that
 * line — `npm version` would re-serialize the whole file and expand its
 * hand-formatted one-line entries. npm install then syncs package-lock.json.
 * @param {string} cwd - The extension's folder.
 * @param {(text: string) => void} log
 */
function bumpPatchVersion(cwd, log) {
  const file = path.join(cwd, "package.json");
  const text = fs.readFileSync(file, "utf8");
  let bumped;
  const next = text.replace(/^(\s*"version":\s*")(\d+)\.(\d+)\.(\d+)(")/m, (_, start, major, minor, patch, end) => {
    bumped = `${major}.${minor}.${Number(patch) + 1}`;
    return `${start}${bumped}${end}`;
  });
  if (!bumped) {
    throw new Error(`Could not find a "version": "x.y.z" line in ${file}.`);
  }
  fs.writeFileSync(file, next, "utf8");
  log(`Version bumped to ${bumped}.`);
}

/**
 * Bumps the patch version, then runs `npm install` and `npx vsce package`
 * inside tools/<target>/, matching the manual packaging steps in each
 * extension's README. Returns the path to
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
  // A new patch version every build: VS Code on Windows can't replace the
  // folder of a running extension with a package of the same version (EPERM
  // on rename, "Please restart VS Code before reinstalling"), but a new
  // version installs into its own folder.
  bumpPatchVersion(cwd, log);
  await runCommand("npm install", cwd, log);
  await runCommand(info.packageCommand || "npx vsce package", cwd, log);
  log(`\n${info.label} packaged. Check tools/${info.dir}/ for the generated .vsix.`);

  const { name, version } = JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf8"));
  const vsixPath = path.join(cwd, `${name}-${version}.vsix`);
  if (!fs.existsSync(vsixPath)) {
    throw new Error(`Expected vsce to produce '${vsixPath}', but it wasn't found.`);
  }
  return vsixPath;
}

/**
 * Returns the installed-extension ID ("publisher.name") for a build target,
 * read from tools/<target>/package.json.
 * @param {string} repoRoot - Absolute path to the monorepo root.
 * @param {'developer'|'author'|'blogger'} target
 */
function extensionId(repoRoot, target) {
  const info = EXTENSIONS[target];
  if (!info) {
    throw new Error(`Unknown build target: ${target}`);
  }
  const { publisher, name } = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "tools", info.dir, "package.json"), "utf8"),
  );
  return `${publisher}.${name}`;
}

module.exports = {
  runCommand,
  buildExtensionVsix,
  extensionId,
};
