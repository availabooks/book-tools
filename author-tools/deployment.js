const fs = require("fs");
const path = require("path");
const vscode = require("vscode");

/**
 * Reads <bookDir>/deploymentId.txt, prompting for and saving it on first use.
 * Unlike tools/publish.py (which reads a single id shared by the whole
 * monorepo from tools/deploymentId.txt), this extension has no tools/ folder
 * to share one from, so each book folder keeps its own copy.
 * @param {string} bookDir - Absolute path to the book folder.
 */
async function resolveDeploymentId(bookDir) {
  const filePath = path.join(bookDir, "deploymentId.txt");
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
    prompt: "Enter the Apps Script deployment id used to publish this book (saved to deploymentId.txt)",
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
