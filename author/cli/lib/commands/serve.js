const fs = require("fs");
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");

const { outputRootFor, manuscriptOutDirFor, draftOutDirForBranch, versionNames } = require("availabooks-author-core/book");
const { isGitRepo, MANUSCRIPT_BRANCH } = require("availabooks-author-core/git");
const { initAuth, resolveBook, resolveTarget, openInBrowser, translateAuthError } = require("../context");
const { CliError, usageError } = require("../output");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".mp3": "audio/mpeg",
  ".wasm": "application/wasm",
  ".pf_meta": "application/octet-stream",
  ".pf_index": "application/octet-stream",
  ".pf_fragment": "application/octet-stream",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
};

/**
 * Serves `root` over http on 127.0.0.1. The whole local/ folder is the root
 * (not just the book's build) so root-relative links like /dev/system.js
 * resolve the way they do in production.
 */
function startServer(root, port) {
  const server = http.createServer((request, response) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    } catch {
      response.writeHead(400).end("Bad request");
      return;
    }
    let file = path.join(root, pathname);
    if (file !== root && !file.startsWith(root + path.sep)) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    try {
      if (fs.statSync(file).isDirectory()) {
        file = path.join(file, "index.html");
      }
      const body = fs.readFileSync(file);
      response.writeHead(200, {
        "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
        "Cache-Control": "no-store",
      });
      response.end(body);
    } catch {
      response.writeHead(404, { "Content-Type": "text/plain" }).end(`Not found: ${pathname}`);
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

async function run({ flags, out }) {
  const { bookDir, config } = resolveBook(flags.book);
  initAuth(out);
  const { target } = await resolveTarget(bookDir, flags.branch, out);
  const outDir = !isGitRepo(bookDir) || target === MANUSCRIPT_BRANCH ? manuscriptOutDirFor(bookDir) : draftOutDirForBranch(bookDir, target);
  const names = versionNames(config);
  if (flags.version && !names.includes(flags.version)) {
    throw usageError(`No version '${flags.version}'.${names.length ? ` Versions: ${names.join(", ")}.` : " This book has no versions."}`);
  }
  const root = outputRootFor(bookDir);
  const index = path.join(flags.version ? path.join(outDir, flags.version) : outDir, "index.html");
  if (!fs.existsSync(index)) {
    throw new CliError(`There's no built preview at ${index}.`, {
      hint: `Run \`availabooks build${flags.branch ? ` --branch ${flags.branch}` : ""}\` first.`,
    });
  }
  const port = flags.port === undefined ? 0 : Number(flags.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw usageError("--port must be a number from 0 to 65535 (0 picks a free one).");
  }

  if (flags.detach && !flags["background-child"]) {
    const rest = process.argv.slice(2).filter((a) => a !== "--detach");
    rest.splice(rest.indexOf("serve"), 1);
    const args = [process.argv[1], "serve", "--background-child", ...rest];
    const child = spawn(process.execPath, args, { detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const message = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new CliError("The preview server didn't start in time.")), 15000);
      child.on("message", (m) => {
        clearTimeout(timer);
        resolve(m);
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new CliError(`The preview server exited early (code ${code}).`));
      });
    });
    child.removeAllListeners();
    child.disconnect();
    child.unref();
    if (message.error) {
      throw new CliError(message.error);
    }
    out.result({ url: message.url, pid: child.pid, root }, `Serving ${message.url}\nStop it with: kill ${child.pid}`);
    return;
  }

  let server;
  try {
    server = await startServer(root, port);
  } catch (error) {
    if (flags["background-child"] && process.connected) {
      process.send({ error: String(error.message || error) });
    }
    throw new CliError(`Couldn't start the preview server: ${error.message || error}`);
  }
  const url = `http://127.0.0.1:${server.address().port}/${path.relative(root, index).split(path.sep).join("/")}`;
  if (flags["background-child"]) {
    process.send({ url });
    process.disconnect();
  } else {
    out.result({ url, pid: process.pid, root }, `Serving ${url}\nPress Ctrl-C to stop.`);
    if (flags.open) {
      openInBrowser(url);
    }
  }
  await new Promise((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
  server.close();
}

module.exports = {
  name: "serve",
  summary: "Serve a built preview on http://127.0.0.1 to look at it in a browser.",
  usage: `availabooks serve [--branch mine|manuscript|draft-<name>] [--version <v>] [--port <n>] [--open] [--detach]

Serves the site that \`availabooks build\` made for the branch, from a small
local web server, and prints its URL. Build first; nothing is rebuilt here.
The whole local/ folder is served so root-relative links (/dev/system.js...)
resolve as they do in production.

  --branch   mine (default), manuscript, or draft-<name>, as for \`build\`.
  --version  Open one version's table of contents (books with several).
  --port     Port to listen on (default: a free one).
  --open     Open it in the default browser.
  --detach   Start the server in the background, print the URL and its pid,
             and return (stop it with \`kill <pid>\`). Otherwise it runs until
             Ctrl-C.`,
  options: {
    branch: { type: "string" },
    version: { type: "string" },
    port: { type: "string" },
    open: { type: "boolean" },
    detach: { type: "boolean" },
    "background-child": { type: "boolean" },
  },
  async run(ctx) {
    try {
      await run(ctx);
    } catch (error) {
      throw translateAuthError(error);
    }
  },
};
