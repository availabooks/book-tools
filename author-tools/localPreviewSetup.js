const fs = require("fs");
const path = require("path");
const vscode = require("vscode");

const {
  SCRIPT_NAME,
  DEFAULT_CERT_DIR,
  checkStatus,
  runSetup,
  certsAreReady,
} = require("../setup-local-preview.js");

/**
 * Finds the Availabooks repo root and setup script by walking up from startDir.
 * @param {string} startDir - Directory to start searching from.
 */
function findSetupScript(startDir) {
  let dir = startDir;
  while (true) {
    const script = path.join(dir, "tools", SCRIPT_NAME);
    if (fs.existsSync(script)) {
      return { repoRoot: dir, script };
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
}

/**
 * Whether TLS cert files exist in the default cert directory.
 * @param {string} [certDir]
 */
function certsExist(certDir = DEFAULT_CERT_DIR) {
  return certsAreReady(certDir);
}

/**
 * Returns whether local preview setup is complete.
 * @param {string} repoRoot
 * @param {(text: string) => void} log
 */
async function checkLocalPreviewReady(repoRoot, log) {
  const found = findSetupScript(repoRoot);
  if (!found) {
    log(`Could not find tools/${SCRIPT_NAME}.`);
    return false;
  }

  const status = await checkStatus(found.repoRoot, DEFAULT_CERT_DIR);
  const lines = Object.entries(status).map(([key, ok]) => {
    const labels = {
      certs: "TLS certificates",
      hosts: "Hosts file / DNS",
      vscode_settings: "Live Server workspace settings",
    };
    return `  [${ok ? "ok" : "missing"}] ${labels[key]}`;
  });
  log(lines.join("\n"));
  return status.certs && status.vscode_settings;
}

/**
 * Runs the local preview setup script.
 * @param {string} repoRoot
 * @param {{ installMkcert?: boolean, installCa?: boolean }} [options]
 * @param {(text: string) => void} log
 */
async function runLocalPreviewSetup(repoRoot, options, log) {
  const found = findSetupScript(repoRoot);
  if (!found) {
    return false;
  }

  try {
    log(`Running node tools/${SCRIPT_NAME}`);
    const result = await runSetup({
      repoRoot: found.repoRoot,
      installMkcert: Boolean(options?.installMkcert),
      installCa: Boolean(options?.installCa),
    });
    return result.ok;
  } catch (error) {
    log(error instanceof Error ? error.message : String(error));
    return false;
  }
}

/**
 * Ensures HTTPS local preview prerequisites exist before opening the TOC.
 * Prompts to run first-time setup when certificates or workspace settings are missing.
 * @param {string} bookDir - Absolute path to a book folder.
 * @param {(text: string) => void} log
 */
async function ensureLocalPreviewReady(bookDir, log) {
  const parent = path.dirname(bookDir);
  const repoRoot = path.basename(parent) === "books" ? path.dirname(parent) : parent;
  const found = findSetupScript(repoRoot);
  if (!found) {
    vscode.window.showErrorMessage(
      `Could not find tools/${SCRIPT_NAME}. Open the Availabooks monorepo root in your workspace.`,
    );
    return false;
  }

  const ready = await checkLocalPreviewReady(found.repoRoot, log);
  if (ready) {
    return true;
  }

  const installCa = !certsExist();
  const prompt = installCa
    ? "Local preview needs HTTPS setup (mkcert certificates and Live Server settings). Install now?"
    : "Local preview settings are incomplete. Run setup now?";

  const choice = await vscode.window.showInformationMessage(
    prompt,
    { modal: true },
    "Run setup",
    "Cancel",
  );
  if (choice !== "Run setup") {
    return false;
  }

  const ok = await runLocalPreviewSetup(
    found.repoRoot,
    { installMkcert: installCa, installCa: installCa },
    log,
  );
  if (!ok) {
    vscode.window.showErrorMessage(
      "Local preview setup failed. See the Availabooks output panel for details.",
    );
    return false;
  }

  vscode.window.showInformationMessage(
    "Local preview setup complete. If Live Server was already running, stop it and Go Live again.",
  );
  return true;
}

module.exports = {
  findSetupScript,
  certsExist,
  ensureLocalPreviewReady,
  checkLocalPreviewReady,
  runLocalPreviewSetup,
};
