const path = require("path");
const { pathToFileURL } = require("url");

const { ensurePagesProject, deployToPages } = require("./wrangler");

const PROJECT_NAME = "availabooks-conversations";
// Same Cloudflare account as availabooks-system and the availabooks.com zone.
const ACCOUNT_ID = "0bfdb544606ce71a8c67be03fabd48ee";
const SITE_URL = "https://conversations.availabooks.com/";

/**
 * Builds conversations/dist/ (the conversation practice site, plus the shared
 * prompt core from tools/system-files/dev/conversation.js and the agent
 * skill; see conversations/build.mjs) and deploys it to the
 * "availabooks-conversations" Cloudflare Pages project, straight to
 * production. The relay (conversations/relay/) and the library API (app/)
 * deploy separately.
 * @param {string} repoRoot - Absolute path to the monorepo root.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function deployConversationsSite(repoRoot, log) {
  const { build } = await import(pathToFileURL(path.join(repoRoot, "conversations", "build.mjs")).href);
  log("\nBuilding conversations/dist...");
  const outDir = await build(log);

  log(`\nEnsuring Cloudflare Pages project '${PROJECT_NAME}'...`);
  await ensurePagesProject(PROJECT_NAME, log, ACCOUNT_ID, outDir);

  log("\nDeploying (wrangler only uploads files that changed)...");
  const url = await deployToPages(outDir, PROJECT_NAME, log, ACCOUNT_ID);
  log(`\nDeployed: ${url}`);
  log(`Live (once the custom domain is attached): ${SITE_URL}`);

  // Not awaited, as in systemDeploy.js: the toast only resolves when dismissed.
  let vscode = null;
  try {
    vscode = require("vscode");
  } catch {
    /* run from a terminal */
  }
  vscode?.window.showInformationMessage(`Deployed the conversations site to '${PROJECT_NAME}'.`, "Open").then((choice) => {
    if (choice === "Open") vscode.env.openExternal(vscode.Uri.parse(url));
  });
  return { url };
}

module.exports = {
  PROJECT_NAME,
  deployConversationsSite,
};

// node tools/developer-tools/conversationsDeploy.js
if (require.main === module) {
  deployConversationsSite(path.resolve(__dirname, "..", ".."), (text) => console.log(text)).catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}
