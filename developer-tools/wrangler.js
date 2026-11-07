const { spawn } = require("child_process");

let wranglerChecked = false;

/**
 * Working directory for wrangler. The extension host's cwd is often "/",
 * and wrangler then tries to create /.wrangler/tmp. Callers pass the
 * directory being deployed (the built site, or tools/system-files).
 * @param {string} cwd - Absolute path to that directory.
 */
function resolveWranglerCwd(cwd) {
  if (!cwd) {
    throw new Error("wrangler needs the directory being deployed as its working directory.");
  }
  return cwd;
}

/**
 * Error from a non-zero wrangler exit, carrying its captured output so
 * callers can pattern-match on it (e.g. "project already exists").
 */
class WranglerError extends Error {
  constructor(message, stdout, stderr) {
    super(message);
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

/**
 * Quotes one argument for cmd.exe: wraps in double quotes and doubles any
 * embedded double quotes, leaving args with no special characters bare.
 * Needed because spawning with shell:true does NOT escape an args array —
 * Node just concatenates it raw — so an outDir under a path with spaces
 * (a common Windows user-profile pattern) would otherwise split into
 * multiple arguments.
 * @param {string} arg
 */
function quoteForCmd(arg) {
  const text = String(arg);
  if (!/[\s"^&|<>()%]/.test(text)) {
    return text;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

// Wrangler process hangs forever (blocking the extension's "one task at a
// time" lock, see runExclusive in extension.js) if it ever lands on an
// interactive prompt — e.g. an expired token wanting re-auth, or an
// ambiguous-account confirmation. There's no TTY here to answer it, so give
// every invocation a hard ceiling.
const WRANGLER_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Runs the wrangler CLI with args, streaming stdout/stderr to log as it
 * arrives and returning the full captured stdout on success. Wrangler's
 * global npm install is a .cmd/.ps1 shim on Windows, not a plain .exe, so
 * this needs shell:true to be found via PATH — the whole command is quoted
 * into one string first (see quoteForCmd) rather than handing spawn an args
 * array, since shell:true does not escape those.
 * @param {string[]} args - CLI arguments for wrangler.
 * @param {(text: string) => void} [log] - Output sink for live progress lines.
 * @param {object} [env] - Extra environment variables for the child (e.g.
 *   CLOUDFLARE_ACCOUNT_ID), merged over process.env.
 * @param {string} [cwd] - Working directory for the child (see resolveWranglerCwd).
 */
function runWranglerProcess(args, log, env, cwd) {
  return new Promise((resolve, reject) => {
    const workingDirectory = resolveWranglerCwd(cwd);
    if (log) {
      log(`Wrangler working directory: ${workingDirectory}`);
    }
    // The extension host's process.cwd() is "/", and a child started with
    // shell:true can keep that even when spawn's cwd option is set. cd in
    // the command so wrangler creates <dir>/.wrangler/tmp, not /.wrangler/tmp.
    const cd = process.platform === "win32" ? "cd /d" : "cd";
    const command = `${cd} ${quoteForCmd(workingDirectory)} && ${["wrangler", ...args].map(quoteForCmd).join(" ")}`;
    const child = spawn(command, {
      windowsHide: true,
      shell: true,
      // stdin: "ignore" so a wrangler prompt (re-auth, "continue?", ambiguous
      // account) fails fast with EOF instead of blocking on input that can
      // never arrive from this non-interactive caller.
      stdio: ["ignore", "pipe", "pipe"],
      // CI=1 pushes wrangler (and the is-ci check it uses) into
      // non-interactive mode, so it errors out instead of prompting.
      env: { CI: "1", ...process.env, ...env },
      cwd: workingDirectory,
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;

    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`wrangler ${args[0] || ""} timed out after ${WRANGLER_TIMEOUT_MS / 1000}s with no output/exit — it may be stuck on an interactive prompt (e.g. re-auth). Try running \`wrangler login\` in a real terminal, then retry.`));
    }, WRANGLER_TIMEOUT_MS);

    child.stdout.on("data", (chunk) => {
      stdoutChunks.push(chunk);
      if (log) {
        log(chunk.toString("utf8").replace(/\r?\n$/, ""));
      }
    });
    child.stderr.on("data", (chunk) => {
      stderrChunks.push(chunk);
      if (log) {
        log(chunk.toString("utf8").replace(/\r?\n$/, ""));
      }
    });

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error.code === "ENOENT") {
        reject(
          new Error(
            "wrangler was not found on PATH. Install it with `npm install -g wrangler`, run `wrangler login` once in a real terminal, then reload the window.",
          ),
        );
        return;
      }
      reject(error);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (code !== 0) {
        reject(new WranglerError(`wrangler exited with code ${code}`, stdout, stderr));
        return;
      }
      resolve(stdout);
    });
  });
}

/**
 * Confirms wrangler is on PATH, throwing a friendly error once if it is not.
 * Cached after the first successful check.
 */
async function resolveWrangler(cwd) {
  if (wranglerChecked) {
    return;
  }
  await runWranglerProcess(["--version"], undefined, undefined, cwd);
  wranglerChecked = true;
}

/**
 * Creates a Cloudflare Pages project if it doesn't already exist, tolerating
 * an "already exists" failure as success so this is safe to call on every
 * deploy. Uses `pages project create` rather than relying on `pages deploy`'s
 * implicit auto-create, which can prompt interactively for project name/
 * production branch when run without a TTY.
 * @param {string} projectName - Cloudflare Pages project name.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {string} [accountId] - Cloudflare account id, when the logged-in
 *   token has access to more than one account (see CLOUDFLARE_ACCOUNT_ID) —
 *   without it, an ambiguous account would otherwise prompt interactively.
 * @param {string} cwd - Absolute path to the directory being deployed.
 */
async function ensurePagesProject(projectName, log, accountId, cwd) {
  await resolveWrangler(cwd);
  const env = accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : undefined;
  try {
    await runWranglerProcess(
      ["pages", "project", "create", projectName, "--production-branch", "main"],
      log,
      env,
      cwd,
    );
    log(`Created Cloudflare Pages project '${projectName}'.`);
  } catch (error) {
    if (error instanceof WranglerError && /already exists/i.test(`${error.stdout}\n${error.stderr}`)) {
      log(`Cloudflare Pages project '${projectName}' already exists — reusing it.`);
      return;
    }
    throw error;
  }
}

/**
 * Direct-uploads outDir to a Cloudflare Pages project and returns its
 * *.pages.dev URL. Deploys straight to production by default (no --branch)
 * — unlike a per-book preview, nothing depends on this project before this
 * deploy exists, so there's no "avoid touching something live" concern here.
 * @param {string} outDir - Absolute path to the built static site.
 * @param {string} projectName - Cloudflare Pages project name.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {string} [accountId] - Cloudflare account id, see ensurePagesProject.
 * @param {string} [branch] - Optional --branch value, for a non-production deploy.
 */
async function deployToPages(outDir, projectName, log, accountId, branch) {
  await resolveWrangler(outDir);
  const env = accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : undefined;
  const args = ["pages", "deploy", outDir, "--project-name", projectName];
  if (branch) {
    args.push(`--branch=${branch}`);
  }
  const stdout = await runWranglerProcess(args, log, env, outDir);
  const match = stdout.match(/https:\/\/[a-z0-9.-]*\.pages\.dev\S*/i);
  if (!match) {
    throw new Error("wrangler pages deploy succeeded but no *.pages.dev URL was found in its output.");
  }
  return match[0];
}

/**
 * Maps each Cloudflare Pages project name in the account to its real
 * *.pages.dev host — which isn't always <name>.pages.dev: those names are
 * global across every Cloudflare account, so a project whose name was
 * already taken elsewhere gets a suffixed host (e.g. book-marketing-5ai).
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {string} [accountId] - Cloudflare account id, see ensurePagesProject.
 * @returns {Promise<Map<string, string>>}
 */
async function listPagesProjectHosts(log, accountId) {
  await resolveWrangler();
  const env = accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : undefined;
  const stdout = await runWranglerProcess(["pages", "project", "list", "--json"], log, env);
  let projects;
  try {
    projects = JSON.parse(stdout);
  } catch {
    throw new Error(
      `wrangler pages project list --json didn't print a JSON project list (got ${stdout.trim() ? `"${stdout.trim().slice(0, 300)}"` : "no output"}) — check \`wrangler whoami\` in this terminal.`,
    );
  }
  const hosts = new Map();
  for (const project of projects) {
    // e.g. "epic-cgq.pages.dev, epic.availabooks.com" — custom domains too.
    const host = String(project["Project Domains"] || "")
      .split(",")
      .map((domain) => domain.trim())
      .find((domain) => domain.endsWith(".pages.dev"));
    if (host) {
      hosts.set(project["Project Name"], host);
    }
  }
  if (log) {
    log(`Read ${hosts.size} Cloudflare Pages project host(s).`);
  }
  return hosts;
}

/**
 * Reads a KV key and JSON-parses its value, or returns undefined if the key
 * has never been set.
 * @param {string} namespaceId - Cloudflare KV namespace id.
 * @param {string} key
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {string} [accountId] - Cloudflare account id, see ensurePagesProject.
 */
async function kvGetJson(namespaceId, key, log, accountId) {
  await resolveWrangler(__dirname);
  const env = accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : undefined;
  try {
    // --remote: wrangler's kv commands default to a local simulated store
    // (the same one `wrangler dev` reads/writes) rather than the real
    // namespace the deployed router Worker reads from.
    const stdout = await runWranglerProcess(
      ["kv", "key", "get", "--remote", "--namespace-id", namespaceId, key],
      log,
      env,
      __dirname,
    );
    return JSON.parse(stdout);
  } catch (error) {
    if (error instanceof WranglerError && /not found/i.test(`${error.stdout}\n${error.stderr}`)) {
      return undefined;
    }
    throw error;
  }
}

/**
 * JSON-serializes value and writes it to a KV key.
 * @param {string} namespaceId - Cloudflare KV namespace id.
 * @param {string} key
 * @param {unknown} value
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {string} [accountId] - Cloudflare account id, see ensurePagesProject.
 */
async function kvPutJson(namespaceId, key, value, log, accountId) {
  await resolveWrangler(__dirname);
  const env = accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : undefined;
  // --remote: see kvGetJson.
  await runWranglerProcess(
    ["kv", "key", "put", "--remote", "--namespace-id", namespaceId, key, JSON.stringify(value)],
    log,
    env,
    __dirname,
  );
}

module.exports = {
  WranglerError,
  resolveWrangler,
  ensurePagesProject,
  deployToPages,
  listPagesProjectHosts,
  kvGetJson,
  kvPutJson,
};
