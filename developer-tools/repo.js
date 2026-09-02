const fs = require("fs");
const path = require("path");

/**
 * True when dir directly contains tools/system-files/dev/ (i.e. is the
 * monorepo root).
 * @param {string} dir - Candidate absolute directory path.
 */
function isRepoRoot(dir) {
  try {
    return fs.statSync(path.join(dir, "tools", "system-files", "dev")).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Walks up from startDir until tools/system-files/dev/ is found.
 * @param {string} startDir - Directory to start searching from.
 */
function findRepoRootFrom(startDir) {
  let current = startDir;
  while (true) {
    if (isRepoRoot(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

/**
 * Finds the Availabooks monorepo root (the folder that contains
 * tools/system-files/dev/) from the open workspace folders.
 * @param {string[]} workspaceFolderPaths - Absolute paths of open workspace folders.
 */
function findRepoRoot(workspaceFolderPaths) {
  for (const folderPath of workspaceFolderPaths) {
    const root = findRepoRootFrom(folderPath);
    if (root) {
      return root;
    }
  }
  return undefined;
}

/**
 * Filenames directly inside tools/system-files/<target>/, sorted.
 * @param {string} repoRoot - Absolute path to the monorepo root.
 * @param {'dev'|'stable'} target
 */
function listSystemFiles(repoRoot, target) {
  const dir = path.join(repoRoot, "tools", "system-files", target);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => fs.statSync(path.join(dir, name)).isFile())
    .sort();
}

module.exports = {
  findRepoRoot,
  listSystemFiles,
};
