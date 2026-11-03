const path = require("path");
const vscode = require("vscode");

const { ensurePagesProject, deployToPages } = require("./wrangler");

const PROJECT_NAME = "availabooks-system";
// Same Cloudflare account as the book-js Pages project (matches the
// availabooks.com zone / app.availabooks.com Worker).
const ACCOUNT_ID = "0bfdb544606ce71a8c67be03fabd48ee";

/**
 * Deploys tools/system-files/ (both dev/ and stable/, as they currently sit
 * on disk — real, git-tracked source, no build step) to the shared
 * "availabooks-system" Cloudflare Pages project, straight to production. A
 * Pages deploy is always a full snapshot of the whole directory, so every
 * deploy publishes both dev/ and stable/ together (see
 * systemFilesPromote.js for the explicit dev → stable promotion step).
 * @param {string} repoRoot - Absolute path to the monorepo root.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function deploySystemFiles(repoRoot, log) {
  const outDir = path.join(repoRoot, "tools", "system-files");

  log(`\nEnsuring Cloudflare Pages project '${PROJECT_NAME}'...`);
  await ensurePagesProject(PROJECT_NAME, log, ACCOUNT_ID, outDir);

  log("\nDeploying (wrangler only uploads files that changed)...");
  const url = await deployToPages(outDir, PROJECT_NAME, log, ACCOUNT_ID);
  const base = url.replace(/\/+$/, "");
  const devUrl = `${base}/dev/`;
  const stableUrl = `${base}/stable/`;
  log(`\nDeployed dev: ${devUrl}`);
  log(`Deployed stable: ${stableUrl}`);

  // Not awaited: showInformationMessage's promise only resolves once the
  // user dismisses the toast or clicks a button, which could be never — the
  // deploy itself is already done, so it must not block the task (and with
  // it, the sidebar's running/disabled state) on that interaction.
  vscode.window
    .showInformationMessage(`Deployed dev/ and stable/ to '${PROJECT_NAME}'.`, "Open dev", "Open stable")
    .then((choice) => {
      if (choice === "Open dev") {
        vscode.env.openExternal(vscode.Uri.parse(devUrl));
      } else if (choice === "Open stable") {
        vscode.env.openExternal(vscode.Uri.parse(stableUrl));
      }
    });

  return { devUrl, stableUrl };
}

module.exports = {
  PROJECT_NAME,
  deploySystemFiles,
};
