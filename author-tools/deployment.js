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
 * Walks up from a book folder until the monorepo root (containing tools/api/) is found.
 * @param {string} bookDir - Absolute path to a book folder.
 */
function findRepoRoot(bookDir) {
  let current = bookDir;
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
 * Reads <repoRoot>/tools/deploymentId.txt, prompting for and saving it on
 * first use. One deployment id is shared by every book in the monorepo — the
 * blogId/postId in each publish payload are what target a specific book's
 * blog — matching tools/publish.py's single shared tools/deploymentId.txt.
 * @param {string} bookDir - Absolute path to the book folder being published from.
 */
async function resolveDeploymentId(bookDir) {
  const repoRoot = findRepoRoot(bookDir);
  if (!repoRoot) {
    throw new Error("Could not find the monorepo root (containing tools/api/) above this book folder.");
  }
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

/**
 * POSTs a publish payload to the Apps Script deployment and logs the result.
 * @param {string} deploymentId - Apps Script deployment id.
 * @param {{mode: string, content: string, blogId: string, postId: string, title?: string}} payload
 * @param {(text: string) => void} log - Output sink for progress/result lines.
 */
async function postToPublishApi(deploymentId, payload, log) {
  const url = `https://script.google.com/macros/s/${deploymentId}/exec`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (result && result.error) {
    log("============================== Update Failed ==============================");
    log(JSON.stringify(result, null, 2));
    return false;
  }
  log("Success.");
  return true;
}

module.exports = {
  resolveDeploymentId,
  postToPublishApi,
};
