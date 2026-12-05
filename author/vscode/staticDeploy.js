const vscode = require("vscode");
const core = require("availabooks-author-core/staticDeploy");

/**
 * Shows a toast with a button that opens `url`. Not awaited by callers: the
 * toast stays up until the author dismisses or clicks it, and the webview's
 * run-action flow is waiting on the deploy promise to flip the status line
 * back to Idle — blocking on the toast would leave it stuck on
 * "Deploying..." until that dismissal.
 * @param {string} message
 * @param {string} button
 * @param {string} url
 */
function announce(message, button, url) {
  vscode.window.showInformationMessage(message, button).then((choice) => {
    if (choice === button) {
      vscode.env.openExternal(vscode.Uri.parse(url));
    }
  });
}

/** core.deployPreview, plus the URL in the log and an "Open Site" toast. */
async function deployPreview(bookDir, config, log) {
  const liveUrl = await core.deployPreview(bookDir, config, log);
  log(`\nPublishing: ${liveUrl}`);
  announce(`'${config.title || config.appSlug}' goes live on availabooks.org in a few minutes.`, "Open Site", liveUrl);
  return liveUrl;
}

/** core.stagePreview, plus the URL in the log and an "Open Staged Preview" toast. */
async function stagePreview(bookDir, config, branch, log) {
  const stagedUrl = await core.stagePreview(bookDir, config, branch, log);
  log(`\nStaged: ${stagedUrl} (the published site is unchanged)`);
  announce(`Staged a preview of '${branch}' online.`, "Open Staged Preview", stagedUrl);
  return stagedUrl;
}

module.exports = { ...core, deployPreview, stagePreview };
