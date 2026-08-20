const fs = require("fs");
const path = require("path");
const vscode = require("vscode");

/**
 * True when dir directly contains tools/api/ (i.e. is the monorepo root).
 * @param {string} dir - Candidate absolute directory path.
 */
function isRepoRoot(dir) {
  try {
    return fs.statSync(path.join(dir, "tools", "api")).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Walks up from startDir until tools/api/ is found.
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
 * Finds the Availabooks monorepo root (the folder that contains tools/api/)
 * from the open workspace folders.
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
 * Filenames directly inside tools/api/, sorted.
 * @param {string} repoRoot - Absolute path to the monorepo root.
 */
function listApiFiles(repoRoot) {
  const apiDir = path.join(repoRoot, "tools", "api");
  let names;
  try {
    names = fs.readdirSync(apiDir);
  } catch {
    return [];
  }
  return names
    .filter((name) => fs.statSync(path.join(apiDir, name)).isFile())
    .sort();
}

/**
 * Reads <repoRoot>/tools/deploymentId.txt, prompting for and saving it on
 * first use. This is the same shared file tools/publish-api.py reads — one
 * per repo, unlike author-tools' per-book copy.
 * @param {string} repoRoot - Absolute path to the monorepo root.
 */
async function resolveDeploymentId(repoRoot) {
  const filePath = path.join(repoRoot, "tools", "deploymentId.txt");
  try {
    const contents = fs.readFileSync(filePath, "utf8").trim();
    if (contents) {
      return contents;
    }
  } catch {
    // File missing or unreadable — fall through to prompting.
  }

  const entered = await vscode.window.showInputBox({
    title: "Availabooks publish deployment ID",
    prompt: "Enter the Apps Script deployment id used to publish (saved to tools/deploymentId.txt)",
    ignoreFocusOut: true,
  });
  if (!entered || !entered.trim()) {
    throw new Error("A deployment id is required to publish.");
  }
  const trimmed = entered.trim();
  fs.writeFileSync(filePath, trimmed, "utf8");
  return trimmed;
}

module.exports = {
  findRepoRoot,
  listApiFiles,
  resolveDeploymentId,
};
