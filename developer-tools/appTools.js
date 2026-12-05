const path = require("path");
const vscode = require("vscode");

const { runCommand } = require("./build");

const APP_DIR = "app";
const APP_URL = "https://app.availabooks.org";

let devTerminal;

/**
 * Opens (or reveals) a terminal running the app/ Worker's local dev server
 * (`npm run dev` — build + `wrangler dev`, long-running and interactive, so
 * it can't use the spawn+log-until-close pattern the other commands use).
 * @param {string} repoRoot - Absolute path to the monorepo root.
 */
function startAppServer(repoRoot) {
  if (devTerminal && devTerminal.exitStatus === undefined) {
    devTerminal.show();
    return;
  }
  const cwd = path.join(repoRoot, APP_DIR);
  devTerminal = vscode.window.createTerminal({ name: "Availabooks App Dev Server", cwd });
  devTerminal.show();
  devTerminal.sendText("npm run dev");
}

/**
 * Runs `npm run deploy` (build + `wrangler deploy`) in app/, publishing the
 * app Worker straight to production at app.availabooks.org.
 * @param {string} repoRoot - Absolute path to the monorepo root.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function publishApp(repoRoot, log) {
  const cwd = path.join(repoRoot, APP_DIR);

  log(`Publishing app (in ${cwd})`);
  await runCommand("npm run deploy", cwd, log);
  log(`\nPublished to ${APP_URL}`);

  const choice = await vscode.window.showInformationMessage(
    `Published app to ${APP_URL}.`,
    "Open app.availabooks.org",
  );
  if (choice === "Open app.availabooks.org") {
    vscode.env.openExternal(vscode.Uri.parse(APP_URL));
  }
}

module.exports = {
  startAppServer,
  publishApp,
};
