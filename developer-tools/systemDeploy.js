const path = require("path");
const vscode = require("vscode");

const { buildSystemFiles } = require("./systemFilesBuild");
const { ensurePagesProject, deployToPages } = require("./wrangler");

const PROJECT_NAME = "availabooks-system";
// Same Cloudflare account as the book-js Pages project (matches the
// availabooks.com zone / app.availabooks.com Worker).
const ACCOUNT_ID = "0bfdb544606ce71a8c67be03fabd48ee";

/**
 * Builds tools/api/ into dev/+stable/ copies and deploys them to the shared
 * "availabooks-system" Cloudflare Pages project, straight to production
 * (nothing depends on this project yet, so there's no live traffic to avoid
 * disturbing). Offers to open the resulting URL.
 * @param {string} repoRoot - Absolute path to the monorepo root.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function deploySystemFiles(repoRoot, log) {
  const outDir = path.join(repoRoot, "dist-system");

  log(`Building system files into ${outDir}...`);
  const { fileCount } = buildSystemFiles(repoRoot, outDir, log);
  log(`Built ${fileCount} file(s) (dev/ + stable/).`);

  log(`\nEnsuring Cloudflare Pages project '${PROJECT_NAME}'...`);
  await ensurePagesProject(PROJECT_NAME, log, ACCOUNT_ID);

  log("\nDeploying...");
  const url = await deployToPages(outDir, PROJECT_NAME, log, ACCOUNT_ID);
  log(`\nDeployed: ${url}`);

  const choice = await vscode.window.showInformationMessage(
    `Deployed system files to '${PROJECT_NAME}'.`,
    "Open",
  );
  if (choice === "Open") {
    vscode.env.openExternal(vscode.Uri.parse(url));
  }

  return url;
}

module.exports = {
  PROJECT_NAME,
  deploySystemFiles,
};
