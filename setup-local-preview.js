#!/usr/bin/env node
/**
 * One-time (and idempotent) setup for Availabooks local HTTPS preview.
 *
 * Creates mkcert TLS certificates, maps local Availabooks hostnames to
 * 127.0.0.1, and writes Live Server HTTPS settings into the repo's
 * .vscode/settings.json.
 *
 * Works on macOS, Linux, and Windows.
 *
 * Examples:
 *   node tools/setup-local-preview.js
 *   node tools/setup-local-preview.js --install-mkcert --install-ca
 *   node tools/setup-local-preview.js --repo-root /path/to/availabooks
 *   node tools/setup-local-preview.js --check-only
 */

const dns = require("dns");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  DEFAULT_CERT_DIR,
  certPaths,
  certsAreReady,
  createCerts,
} = require("./create-cert.js");

const SCRIPT_NAME = "setup-local-preview.js";
const HOSTNAMES = ["local.availabooks.com", "dev.availabooks.com"];
const HOSTS_MARKER_START = "# availabooks local preview";
const HOSTS_MARKER_END = "# end availabooks local preview";
const LIVE_SERVER_PORT = 5500;

/**
 * Prints an error and exits or throws depending on how the script was loaded.
 * @param {string} message
 * @param {number} [code]
 */
function die(message, code = 1) {
  if (require.main === module) {
    console.error(`Error: ${message}`);
    process.exit(code);
  }
  const error = new Error(message);
  error.exitCode = code;
  throw error;
}

/**
 * Resolves the Availabooks repo root from an explicit path or cwd.
 * @param {string | null | undefined} explicit
 */
function findRepoRoot(explicit) {
  const marker = path.join("tools", SCRIPT_NAME);

  if (explicit) {
    const root = path.resolve(explicit.replace(/^~(?=$|[\\/])/, os.homedir()));
    if (!fs.existsSync(path.join(root, marker))) {
      die(`Not an Availabooks repo root (missing tools/${SCRIPT_NAME}): ${root}`);
    }
    return root;
  }

  let dir = process.cwd();
  while (true) {
    if (fs.existsSync(path.join(dir, marker))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      die("Could not find the Availabooks repo root. Run from the repo or pass --repo-root.");
    }
    dir = parent;
  }
}

/**
 * Returns true when hostname resolves to a loopback IPv4 address.
 * @param {string} hostname
 */
async function hostResolvesToLoopback(hostname) {
  try {
    const { address } = await dns.promises.lookup(hostname, { family: 4 });
    return address.startsWith("127.");
  } catch {
    return false;
  }
}

/**
 * Absolute path to the system hosts file.
 */
function hostsFilePath() {
  if (process.platform === "win32") {
    const systemRoot = process.env.SystemRoot || String.raw`C:\Windows`;
    return path.join(systemRoot, "System32", "drivers", "etc", "hosts");
  }
  return "/etc/hosts";
}

/**
 * Block of hosts-file lines managed by this script.
 */
function hostsBlock() {
  const lines = [HOSTS_MARKER_START];
  for (const hostname of HOSTNAMES) {
    lines.push(`127.0.0.1 ${hostname}`);
  }
  lines.push(HOSTS_MARKER_END);
  return `${lines.join("\n")}\n`;
}

/**
 * Reads the system hosts file.
 */
function readHostsContent() {
  const hostsPath = hostsFilePath();
  try {
    return fs.readFileSync(hostsPath, "utf8");
  } catch (error) {
    die(`Could not read hosts file at ${hostsPath}: ${error.message}`);
  }
}

/**
 * Returns true when Availabooks hostnames are configured.
 */
async function hostsAreConfigured() {
  const content = readHostsContent();
  if (content.includes(HOSTS_MARKER_START) && content.includes(HOSTS_MARKER_END)) {
    return true;
  }
  const resolved = await Promise.all(HOSTNAMES.map(hostResolvesToLoopback));
  return resolved.every(Boolean);
}

/**
 * Tries to add Availabooks host entries to the system hosts file.
 */
async function updateHostsFile() {
  if (await hostsAreConfigured()) {
    console.log("Hosts entries already configured.");
    return true;
  }

  const hostsPath = hostsFilePath();
  const block = hostsBlock();
  const content = readHostsContent();
  let updated;

  if (!content.includes(HOSTS_MARKER_START)) {
    updated = `${content.replace(/\s*$/, "")}\n\n${block}`;
  } else {
    const start = content.indexOf(HOSTS_MARKER_START);
    const end = content.indexOf(HOSTS_MARKER_END) + HOSTS_MARKER_END.length;
    updated = content.slice(0, start) + block + content.slice(end).replace(/^\n+/, "");
  }

  try {
    fs.writeFileSync(hostsPath, updated, "utf8");
    console.log(`Updated hosts file: ${hostsPath}`);
    return true;
  } catch (error) {
    if (error.code !== "EACCES" && error.code !== "EPERM") {
      die(`Could not write hosts file: ${error.message}`);
    }
    console.log(`\nCould not write ${hostsPath} (permission denied).\nAdd these lines manually, then re-run:\n`);
    process.stdout.write(block);
    if (process.platform === "win32") {
      console.log(`\nOn Windows, edit the file as Administrator:\n  notepad ${hostsPath}\n`);
    } else {
      console.log(`\nOn macOS/Linux, run:\n  sudo sh -c 'cat >> ${hostsPath} <<EOF\n${block}EOF'\n`);
    }
    return false;
  }
}

/**
 * Formats a path for Live Server settings (forward slashes).
 * @param {string} filePath
 */
function vscodePathForSettings(filePath) {
  return path.resolve(filePath).split(path.sep).join("/");
}

/**
 * Live Server settings object for the workspace.
 * @param {string} certDir
 */
function expectedLiveServerSettings(certDir) {
  const { certFile, keyFile } = certPaths(certDir);
  return {
    "liveServer.settings.https": {
      enable: true,
      cert: vscodePathForSettings(certFile),
      key: vscodePathForSettings(keyFile),
      passphrase: "",
    },
    "liveServer.settings.ignoreFiles": [".vscode/**", "**/.wrangler/**", "**/node_modules/**"],
    "liveServer.settings.host": "local.availabooks.com",
    "liveServer.settings.port": LIVE_SERVER_PORT,
  };
}

/**
 * Reads a JSON object from disk, or {} when missing.
 * @param {string} filePath
 */
function readJsonObject(filePath) {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  try {
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      die(`Expected a JSON object in ${filePath}`);
    }
    return data;
  } catch (error) {
    die(`Could not parse ${filePath}: ${error.message}`);
  }
}

/**
 * Returns true when workspace Live Server settings match expectations.
 * @param {Record<string, unknown>} settings
 * @param {string} certDir
 */
function liveServerSettingsMatch(settings, certDir) {
  const expected = expectedLiveServerSettings(certDir);
  const https = settings["liveServer.settings.https"];
  if (!https || typeof https !== "object") {
    return false;
  }
  const { certFile, keyFile } = certPaths(certDir);
  if (https.enable !== true) {
    return false;
  }
  if (https.cert !== expected["liveServer.settings.https"].cert) {
    return false;
  }
  if (https.key !== expected["liveServer.settings.https"].key) {
    return false;
  }
  if (settings["liveServer.settings.host"] !== expected["liveServer.settings.host"]) {
    return false;
  }
  if (settings["liveServer.settings.port"] !== expected["liveServer.settings.port"]) {
    return false;
  }
  return fs.existsSync(certFile) && fs.existsSync(keyFile);
}

/**
 * Merges Live Server settings into .vscode/settings.json.
 * @param {string} repoRoot
 * @param {string} certDir
 */
function writeVscodeSettings(repoRoot, certDir) {
  const settingsPath = path.join(repoRoot, ".vscode", "settings.json");
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  const settings = readJsonObject(settingsPath);
  Object.assign(settings, expectedLiveServerSettings(certDir));
  fs.writeFileSync(settingsPath, `${JSON.stringify(settings, null, 4)}\n`, "utf8");
  console.log(`Wrote Live Server settings: ${settingsPath}`);
  return settingsPath;
}

/**
 * Checks whether certs, hosts, and workspace settings are ready.
 * @param {string} repoRoot
 * @param {string} certDir
 */
async function checkStatus(repoRoot, certDir) {
  const settingsPath = path.join(repoRoot, ".vscode", "settings.json");
  const settings = readJsonObject(settingsPath);
  return {
    certs: certsAreReady(certDir),
    hosts: await hostsAreConfigured(),
    vscode_settings: liveServerSettingsMatch(settings, certDir),
  };
}

/**
 * Prints a human-readable setup status summary.
 * @param {Record<string, boolean>} status
 */
function printStatus(status) {
  const labels = {
    certs: "TLS certificates",
    hosts: "Hosts file / DNS",
    vscode_settings: "Live Server workspace settings",
  };
  for (const [key, ok] of Object.entries(status)) {
    console.log(`  [${ok ? "ok" : "missing"}] ${labels[key]}`);
  }
}

/**
 * Parses command-line arguments.
 * @param {string[]} argv
 */
function parseArgs(argv) {
  /** @type {{
   *   repoRoot: string | null,
   *   certDir: string,
   *   installMkcert: boolean,
   *   installCa: boolean,
   *   skipHosts: boolean,
   *   checkOnly: boolean,
   * }} */
  const args = {
    repoRoot: null,
    certDir: DEFAULT_CERT_DIR,
    installMkcert: false,
    installCa: false,
    skipHosts: false,
    checkOnly: false,
  };

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--install-mkcert") {
      args.installMkcert = true;
    } else if (arg === "--install-ca") {
      args.installCa = true;
    } else if (arg === "--skip-hosts") {
      args.skipHosts = true;
    } else if (arg === "--check-only") {
      args.checkOnly = true;
    } else if (arg === "--repo-root") {
      args.repoRoot = argv[++i];
      if (!args.repoRoot) {
        die("--repo-root requires a path");
      }
    } else if (arg === "--cert-dir") {
      args.certDir = argv[++i];
      if (!args.certDir) {
        die("--cert-dir requires a path");
      }
      args.certDir = path.resolve(args.certDir.replace(/^~(?=$|[\\/])/, os.homedir()));
    } else if (arg === "--help" || arg === "-h") {
      console.log(`Usage: node tools/${SCRIPT_NAME} [options]

Options:
  --repo-root <path>   Availabooks repo root (defaults to cwd or a parent)
  --cert-dir <path>    Certificate directory (default: ${DEFAULT_CERT_DIR})
  --install-mkcert     Install mkcert via the platform package manager
  --install-ca         Trust the mkcert local CA in the OS/browser
  --skip-hosts         Do not update the system hosts file
  --check-only         Exit 0 when setup is complete, 1 otherwise
  --help               Show this help message`);
      process.exit(0);
    } else {
      die(`Unknown argument: ${arg}`);
    }
  }

  return args;
}

/**
 * Runs the full local preview setup flow.
 * @param {{
 *   repoRoot?: string | null,
 *   certDir?: string,
 *   installMkcert?: boolean,
 *   installCa?: boolean,
 *   skipHosts?: boolean,
 *   checkOnly?: boolean,
 * }} options
 */
async function runSetup(options = {}) {
  const repoRoot = findRepoRoot(options.repoRoot ?? null);
  const certDir = path.resolve(options.certDir ?? DEFAULT_CERT_DIR);

  const status = await checkStatus(repoRoot, certDir);
  if (options.checkOnly) {
    printStatus(status);
    return { ok: Object.values(status).every(Boolean), repoRoot, certDir, status };
  }

  console.log(`Repo root: ${repoRoot}`);
  console.log(`Cert dir:  ${certDir}`);

  if (!status.certs) {
    console.log("\nCreating TLS certificates...");
    createCerts(certDir, {
      installMkcert: Boolean(options.installMkcert),
      installCa: Boolean(options.installCa),
    });
  } else {
    console.log("\nTLS certificates already exist.");
  }

  if (!options.skipHosts) {
    console.log("\nChecking hosts file...");
    if (!(await updateHostsFile())) {
      console.log("\nWarning: hosts file was not updated. Local preview may fail until DNS is configured.");
    }
  } else {
    console.log("\nSkipped hosts file update.");
  }

  const settings = readJsonObject(path.join(repoRoot, ".vscode", "settings.json"));
  if (!liveServerSettingsMatch(settings, certDir)) {
    console.log("\nWriting workspace Live Server settings...");
    writeVscodeSettings(repoRoot, certDir);
  } else {
    console.log("\nLive Server workspace settings already configured.");
  }

  const finalStatus = await checkStatus(repoRoot, certDir);
  console.log("\nSetup summary:");
  printStatus(finalStatus);

  const coreReady = finalStatus.certs && finalStatus.vscode_settings;
  if (!coreReady) {
    const missing = Object.entries(finalStatus)
      .filter(([key, value]) => !value && key !== "hosts")
      .map(([key]) => key);
    die(`Setup incomplete: ${missing.join(", ")}`);
  }

  if (!finalStatus.hosts) {
    console.log(
      "\nNote: hosts file still needs updating (see instructions above). " +
        "Add the entries with sudo, then re-run with --check-only to verify.",
    );
  }

  console.log(
    "\nLocal preview is ready.\n" +
      "In VS Code / Cursor:\n" +
      "  1. Install the Live Server extension (ritwickdey.liveserver)\n" +
      "  2. Open a book toc.html and choose Go Live\n" +
      `  3. Browse https://local.availabooks.com:${LIVE_SERVER_PORT}/local/<book>/toc.html\n` +
      "\nIf Live Server was already running over HTTP, stop it and Go Live again.",
  );

  return { ok: true, repoRoot, certDir, status: finalStatus };
}

module.exports = {
  SCRIPT_NAME,
  DEFAULT_CERT_DIR,
  findRepoRoot,
  checkStatus,
  runSetup,
  certsAreReady,
};

if (require.main === module) {
  const args = parseArgs(process.argv);
  runSetup(args)
    .then((result) => {
      process.exit(result.ok ? 0 : 1);
    })
    .catch((error) => {
      console.error(error instanceof Error ? `Error: ${error.message}` : error);
      process.exit(typeof error?.exitCode === "number" ? error.exitCode : 1);
    });
}
