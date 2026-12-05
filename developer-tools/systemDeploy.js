const vscode = require("vscode");

// availabooks.org (github.com/availabooks/site) copies tools/system-files/dev
// and tools/system-files/stable from book-tools' main branch on every deploy,
// so publishing system files means pushing them. Build modules asks the site
// to redeploy after each push to main; this workflow does it by hand.
const DEPLOY_WORKFLOW_URL = "https://github.com/availabooks/book-tools/actions/workflows/deploy.yml";

/**
 * Explains how system files publish now and offers the manual redeploy
 * workflow. Nothing is uploaded from this machine.
 * @param {string} _repoRoot - Absolute path to the monorepo root (unused).
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function deploySystemFiles(_repoRoot, log) {
  log(
    "System files publish from GitHub: availabooks.org serves system-files/dev and system-files/stable " +
      "as committed on book-tools' main branch.\n" +
      "Commit and push your changes (including a dev → stable promotion). The push asks availabooks.org " +
      `to redeploy, and it updates within a few minutes.\nTo redeploy without a change, run ${DEPLOY_WORKFLOW_URL}`,
  );
  // Not awaited: the toast only resolves when dismissed.
  vscode.window
    .showInformationMessage("System files publish when you push them to book-tools' main branch.", "Open Deploy Workflow")
    .then((choice) => {
      if (choice) {
        vscode.env.openExternal(vscode.Uri.parse(DEPLOY_WORKFLOW_URL));
      }
    });
}

module.exports = {
  deploySystemFiles,
};
