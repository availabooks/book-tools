const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

// The Pagefind binary is ~50 MB and differs per platform, so the .vsix
// leaves node_modules/@pagefind out (see .vscodeignore) and this fetches
// the one for this machine the first time a search index is built, from the
// same npm package `npm install` would have used. A checkout run from
// source (with its own node_modules/@pagefind) skips the download.

// Read from disk: pagefind's "exports" doesn't allow require("pagefind/package.json"),
// and it's ESM-only, so require.resolve("pagefind") fails too. Walk the same
// node_modules folders Node would search, so this works whether pagefind is
// in core's own node_modules or hoisted into whatever installed core.
function pagefindPackageJsonPath() {
  for (const dir of require.resolve.paths("pagefind") || []) {
    const candidate = path.join(dir, "pagefind", "package.json");
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error("Couldn't find the pagefind package — run npm install in tools/author/core.");
}
// A bundled build (cli/scripts/bundle.js) has no node_modules to read, so it
// bakes the version in as __PAGEFIND_VERSION__.
const PAGEFIND_VERSION =
  typeof __PAGEFIND_VERSION__ === "string"
    ? __PAGEFIND_VERSION__
    : JSON.parse(fs.readFileSync(pagefindPackageJsonPath(), "utf8")).version;
const BINARY_ENV_VAR = "PAGEFIND_EXTENDED_BINARY_PATH";

/** @pagefind's platform package name for this machine, e.g. "windows-x64". */
function platformPackage() {
  const platform = process.platform === "win32" ? "windows" : process.platform;
  return `${platform}-${os.arch()}`;
}

function binaryName() {
  return process.platform === "win32" ? "pagefind_extended.exe" : "pagefind_extended";
}

/**
 * Returns the contents of the file at `wanted` inside a .tgz (a gzipped
 * ustar archive, as npm packs them), or undefined if it isn't there.
 * @param {Buffer} tgz
 * @param {string} wanted - Path inside the archive, e.g. "package/bin/pagefind_extended".
 */
function extractFromTgz(tgz, wanted) {
  const tar = zlib.gunzipSync(tgz);
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) {
      return undefined;
    }
    const field = (start, length) => header.subarray(start, start + length).toString("utf8").replace(/\0.*$/s, "");
    const prefix = field(345, 155);
    const name = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100);
    const size = parseInt(field(124, 12).trim() || "0", 8);
    const dataStart = offset + 512;
    if (name === wanted) {
      return Buffer.from(tar.subarray(dataStart, dataStart + size));
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return undefined;
}

/**
 * Makes sure Pagefind can find its binary, downloading it into
 * ~/.availabooks/pagefind/ on first use. Sets PAGEFIND_EXTENDED_BINARY_PATH,
 * which Pagefind checks before looking in node_modules.
 * @param {(text: string) => void} log
 */
async function ensurePagefindBinary(log) {
  if (process.env[BINARY_ENV_VAR]) {
    return;
  }
  const pkg = platformPackage();
  try {
    require.resolve(`@pagefind/${pkg}/bin/${binaryName()}`);
    return;
  } catch {
    // Not bundled (the normal case for an installed .vsix): use or fetch the cached copy.
  }

  const cacheDir = path.join(os.homedir(), ".availabooks", "pagefind", `${PAGEFIND_VERSION}-${pkg}`);
  const binaryPath = path.join(cacheDir, binaryName());
  if (!fs.existsSync(binaryPath)) {
    log(`  Downloading the Pagefind search indexer for ${pkg} (first build only, about 20 MB)…`);
    const metaUrl = `https://registry.npmjs.org/@pagefind/${pkg}/${PAGEFIND_VERSION}`;
    const metaResponse = await fetch(metaUrl);
    if (!metaResponse.ok) {
      throw new Error(`Pagefind has no build for this platform (${pkg}): ${metaUrl} returned ${metaResponse.status}.`);
    }
    const { dist } = await metaResponse.json();
    const tgzResponse = await fetch(dist.tarball);
    if (!tgzResponse.ok) {
      throw new Error(`Could not download ${dist.tarball}: ${tgzResponse.status}.`);
    }
    const tgz = Buffer.from(await tgzResponse.arrayBuffer());
    const [algorithm, expected] = dist.integrity.split("-");
    if (crypto.createHash(algorithm).update(tgz).digest("base64") !== expected) {
      throw new Error(`The downloaded Pagefind package failed its ${algorithm} check. Try building again.`);
    }
    const binary = extractFromTgz(tgz, `package/bin/${binaryName()}`);
    if (!binary) {
      throw new Error(`The Pagefind package for ${pkg} has no bin/${binaryName()}.`);
    }
    fs.mkdirSync(cacheDir, { recursive: true });
    // Written beside the final name, then renamed, so an interrupted
    // download never leaves a truncated binary that looks finished.
    const partial = `${binaryPath}.partial`;
    fs.writeFileSync(partial, binary, { mode: 0o755 });
    fs.renameSync(partial, binaryPath);
    log(`  Saved it to ${binaryPath}.`);
  }
  process.env[BINARY_ENV_VAR] = binaryPath;
}

module.exports = {
  ensurePagefindBinary,
  extractFromTgz,
};
