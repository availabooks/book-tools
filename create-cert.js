#!/usr/bin/env node
/**
 * Create local TLS certs with mkcert for Availabooks local hosts.
 *
 * Works on macOS, Linux, and Windows. Optional steps install mkcert and trust
 * its local CA; the cert directory is created when missing.
 *
 * Examples:
 *   node tools/create-cert.js
 *   node tools/create-cert.js --install-mkcert --install-ca
 *   node tools/create-cert.js --dir ~/.local/share/live-server-certs
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const CERT_HOSTS = ["localhost", "127.0.0.1", "dev.availabooks.com", "local.availabooks.com"];
const DEFAULT_CERT_DIR = path.join(os.homedir(), ".local", "share", "live-server-certs");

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
 * Runs a command synchronously, printing the command line first.
 * @param {string} command
 * @param {string[]} args
 */
function run(command, args) {
  console.log("+", [command, ...args].join(" "));
  const result = spawnSync(command, args, { stdio: "inherit", shell: process.platform === "win32" });
  if (result.error) {
    die(result.error.message);
  }
  if (result.status !== 0) {
    die(`Command failed with exit code ${result.status}`);
  }
}

/**
 * Checks whether a command is available on PATH.
 * @param {string} name
 */
function commandExists(name) {
  const checker = process.platform === "win32" ? "where" : "which";
  const result = spawnSync(checker, [name], { encoding: "utf8" });
  return result.status === 0;
}

/**
 * Installs mkcert using the platform package manager.
 */
function installMkcertPackage() {
  const platform = process.platform;

  if (platform === "darwin") {
    if (!commandExists("brew")) {
      die("Homebrew not found. Install it from https://brew.sh or install mkcert manually, then re-run.");
    }
    run("brew", ["install", "mkcert"]);
    return;
  }

  if (platform === "win32") {
    if (commandExists("choco")) {
      run("choco", ["install", "mkcert", "-y"]);
      return;
    }
    if (commandExists("scoop")) {
      run("scoop", ["install", "mkcert"]);
      return;
    }
    die(
      "Neither Chocolatey nor Scoop found. Install mkcert from https://github.com/FiloSottile/mkcert#windows, then re-run.",
    );
  }

  if (platform === "linux") {
    if (commandExists("brew")) {
      run("brew", ["install", "mkcert"]);
      return;
    }
    if (commandExists("apt-get")) {
      run("sudo", ["apt-get", "update"]);
      run("sudo", ["apt-get", "install", "-y", "mkcert", "libnss3-tools"]);
      return;
    }
    if (commandExists("dnf")) {
      run("sudo", ["dnf", "install", "-y", "mkcert", "nss-tools"]);
      return;
    }
    if (commandExists("pacman")) {
      run("sudo", ["pacman", "-S", "--noconfirm", "mkcert", "nss"]);
      return;
    }
    die(
      "No supported package manager found. Install mkcert from https://github.com/FiloSottile/mkcert#linux, then re-run.",
    );
  }

  die(`Unsupported platform: ${platform}`);
}

/**
 * Ensures mkcert is on PATH, optionally installing it first.
 * @param {boolean} doInstall
 */
function ensureMkcert(doInstall) {
  if (commandExists("mkcert")) {
    return "mkcert";
  }
  if (!doInstall) {
    die(
      "mkcert not found on PATH. Re-run with --install-mkcert, or install it from https://github.com/FiloSottile/mkcert",
    );
  }
  console.log("mkcert not found; installing...");
  installMkcertPackage();
  if (!commandExists("mkcert")) {
    die("mkcert was installed but is still not on PATH. Open a new shell and re-run.");
  }
  return "mkcert";
}

/**
 * Returns absolute paths to cert.pem and key.pem in certDir.
 * @param {string} certDir
 */
function certPaths(certDir) {
  return {
    certFile: path.join(certDir, "cert.pem"),
    keyFile: path.join(certDir, "key.pem"),
  };
}

/**
 * Returns true when cert.pem and key.pem exist.
 * @param {string} certDir
 */
function certsAreReady(certDir) {
  const { certFile, keyFile } = certPaths(certDir);
  return fs.existsSync(certFile) && fs.existsSync(keyFile);
}

/**
 * Creates TLS certificate files with mkcert.
 * @param {string} certDir
 * @param {{ installMkcert?: boolean, installCa?: boolean }} [options]
 */
function createCerts(certDir, options = {}) {
  const mkcert = ensureMkcert(Boolean(options.installMkcert));
  if (options.installCa) {
    run(mkcert, ["-install"]);
  }
  fs.mkdirSync(certDir, { recursive: true });
  const { certFile, keyFile } = certPaths(certDir);
  run(mkcert, ["-cert-file", certFile, "-key-file", keyFile, ...CERT_HOSTS]);
  console.log(`Wrote ${certFile}`);
  console.log(`Wrote ${keyFile}`);
}

/**
 * Parses command-line arguments.
 * @param {string[]} argv
 */
function parseArgs(argv) {
  /** @type {{ certDir: string, installMkcert: boolean, installCa: boolean }} */
  const args = {
    certDir: DEFAULT_CERT_DIR,
    installMkcert: false,
    installCa: false,
  };

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--install-mkcert") {
      args.installMkcert = true;
    } else if (arg === "--install-ca") {
      args.installCa = true;
    } else if (arg === "--dir") {
      args.certDir = argv[++i];
      if (!args.certDir) {
        die("--dir requires a path");
      }
      args.certDir = path.resolve(args.certDir.replace(/^~(?=$|[\\/])/, os.homedir()));
    } else if (arg === "--help" || arg === "-h") {
      console.log(`Usage: node tools/create-cert.js [options]

Options:
  --dir <path>         Certificate directory (default: ${DEFAULT_CERT_DIR})
  --install-mkcert     Install mkcert via the platform package manager
  --install-ca         Trust the mkcert local CA in the OS/browser
  --help               Show this help message`);
      process.exit(0);
    } else {
      die(`Unknown argument: ${arg}`);
    }
  }

  return args;
}

/**
 * Runs certificate creation from parsed CLI options or an options object.
 * @param {{ certDir?: string, installMkcert?: boolean, installCa?: boolean }} [options]
 */
function runCreateCert(options = {}) {
  const certDir = path.resolve(options.certDir ?? DEFAULT_CERT_DIR);
  createCerts(certDir, {
    installMkcert: Boolean(options.installMkcert),
    installCa: Boolean(options.installCa),
  });
  return certDir;
}

module.exports = {
  CERT_HOSTS,
  DEFAULT_CERT_DIR,
  certPaths,
  certsAreReady,
  createCerts,
  runCreateCert,
};

if (require.main === module) {
  runCreateCert(parseArgs(process.argv));
}
