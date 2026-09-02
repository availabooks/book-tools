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
 * "availabooks-system" Cloudflare Pages project, straight to production.
 * `target` only picks which URL to report/offer to open afterward — a Pages
 * deploy is always a full snapshot of the whole directory, so every deploy
 * publishes both dev/ and stable/ as they currently are (see
 * systemFilesPromote.js for the explicit dev → stable promotion step).
 * @param {string} repoRoot - Absolute path to the monorepo root.
 * @param {'dev'|'stable'} target - Which target's URL to report.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function deploySystemFiles(repoRoot, target, log) {
  const outDir = path.join(repoRoot, "tools", "system-files");

  log(`\nEnsuring Cloudflare Pages project '${PROJECT_NAME}'...`);
  await ensurePagesProject(PROJECT_NAME, log, ACCOUNT_ID);

  log("\nDeploying (wrangler only uploads files that changed)...");
  const url = await deployToPages(outDir, PROJECT_NAME, log, ACCOUNT_ID);
  const targetUrl = `${url.replace(/\/+$/, "")}/${target}/`;
  log(`\nDeployed: ${targetUrl}`);

  const choice = await vscode.window.showInformationMessage(
    `Deployed ${target}/ to '${PROJECT_NAME}'.`,
    "Open",
  );
  if (choice === "Open") {
    vscode.env.openExternal(vscode.Uri.parse(targetUrl));
  }

  return targetUrl;
}

module.exports = {
  PROJECT_NAME,
  deploySystemFiles,
};
