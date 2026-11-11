const vscode = require("vscode");
const core = require("availabooks-author-core/authClient");

/**
 * Plugs VS Code's SecretStorage, globalState, and browser opener into the
 * shared sign-in code (availabooks-author-core/authClient), then re-exports
 * it — so the rest of the extension keeps calling authClient.* as before.
 * @param {vscode.ExtensionContext} context
 */
function init(context) {
  core.init({
    secrets: context.secrets,
    state: context.globalState,
    openUrl: (url) => vscode.env.openExternal(vscode.Uri.parse(url)),
    returnTo: "VS Code",
  });
}

module.exports = { ...core, init };
