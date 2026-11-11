const { spawn } = require("child_process");

let wranglerChecked = false;

/**
 * Working directory for wrangler. The extension host's cwd is often "/",
 * and wrangler then tries to create /.wrangler/tmp. Callers pass the book's
 * local build directory (local/manuscript/<book> or local/draft/.../<book>),
 * which is where the site being published already lives.
 * @param {string} cwd - Absolute path to that local build directory.
 */
function resolveWranglerCwd(cwd) {
  if (!cwd) {
    throw new Error("wrangler needs the book's local build directory as its working directory.");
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

/**
 * Runs the wrangler CLI with args, streaming stdout/stderr to log as it
 * arrives (deploys take real wall-clock time, unlike pandoc.js's
 * buffer-then-return) and returning the full captured stdout on success.
 * Wrangler's global npm install is a .cmd/.ps1 shim on Windows, not a plain
 * .exe like pandoc, so this needs shell:true to be found via PATH — the
 * whole command is quoted into one string first (see quoteForCmd) rather
 * than handing spawn an args array, since shell:true does not escape those.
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
    // the command so wrangler creates <book>/.wrangler/tmp, not /.wrangler/tmp.
    const cd = process.platform === "win32" ? "cd /d" : "cd";
    const command = `${cd} ${quoteForCmd(workingDirectory)} && ${["wrangler", ...args].map(quoteForCmd).join(" ")}`;
    const child = spawn(command, {
      windowsHide: true,
      shell: true,
      env: { ...process.env, ...env },
      cwd: workingDirectory,
    });
    const stdoutChunks = [];
    const stderrChunks = [];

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
      if (error.code === "ENOENT") {
        reject(
          new Error(
            "wrangler was not found on PATH. Install it with `npm install -g wrangler`, then reload the window.",
          ),
        );
        return;
      }
      reject(error);
    });

    child.on("close", (code) => {
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (code !== 0) {
        // shell:true means a missing wrangler surfaces as cmd.exe's "is not
        // recognized" message (or sh's "not found", exit 127), not ENOENT.
        if (code === 9009 || code === 127 || /is not recognized as an internal or external command/i.test(stderr)) {
          reject(
            new Error(
              "wrangler was not found on PATH. Install it with `npm install -g wrangler`, then reload the window.",
            ),
          );
          return;
        }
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
  try {
    await runWranglerProcess(["--version"], undefined, undefined, cwd);
  } catch (error) {
    // No log sink during the probe, so fold wrangler's own output into the
    // error — otherwise the author sees only "exited with code N".
    if (error instanceof WranglerError) {
      const detail = `${error.stderr}\n${error.stdout}`.trim();
      if (detail) {
        error.message += `\n${detail}`;
      }
    }
    throw error;
  }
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
 * @param {string} [apiToken] - Short-lived Cloudflare API token (see
 *   authClient.js's requestPublishToken) to use instead of the developer's
 *   own cached `wrangler login` session.
 * @param {string} cwd - Absolute path to the book's local build directory.
 */
async function ensurePagesProject(projectName, log, accountId, apiToken, cwd) {
  await resolveWrangler(cwd);
  const env = {
    ...(accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {}),
    ...(apiToken ? { CLOUDFLARE_API_TOKEN: apiToken } : {}),
  };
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
 * Direct-uploads outDir to Cloudflare Pages. With the default branch "main"
 * — the project's configured production branch (see ensurePagesProject's
 * --production-branch) — this becomes the live *.pages.dev alias the
 * router (router/src/worker.js) proxies to. Any other branch is a preview
 * deployment at <branch-alias>.<project>.pages.dev, which the router never
 * serves, so "Stage Preview Online" can use it without touching
 * availabooks.com/<slug>.
 * @param {string} outDir - Absolute path to the built static site.
 * @param {string} projectName - Cloudflare Pages project name.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {string} [accountId] - Cloudflare account id, see ensurePagesProject.
 * @param {string} [apiToken] - Short-lived Cloudflare API token, see ensurePagesProject.
 * @param {string} [branch] - Pages branch to deploy to; "main" (production) by default.
 * @returns {Promise<string>} The branch alias URL for a preview deployment
 *   when wrangler prints one, otherwise the per-deploy *.pages.dev URL.
 */
async function deployToPages(outDir, projectName, log, accountId, apiToken, branch = "main") {
  await resolveWrangler(outDir);
  const env = {
    ...(accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {}),
    ...(apiToken ? { CLOUDFLARE_API_TOKEN: apiToken } : {}),
  };
  const stdout = await runWranglerProcess(
    ["pages", "deploy", outDir, "--project-name", projectName, `--branch=${branch}`],
    log,
    env,
    outDir,
  );
  // Cloudflare lowercases and shortens long branch names in the alias, so
  // take the alias from wrangler's output rather than computing it.
  if (branch !== "main") {
    const alias = stdout.match(/alias URL:\s*(https:\/\/[a-z0-9.-]*\.pages\.dev\S*)/i);
    if (alias) {
      return alias[1];
    }
  }
  const match = stdout.match(/https:\/\/[a-z0-9.-]*\.pages\.dev\S*/i);
  if (!match) {
    throw new Error("wrangler pages deploy succeeded but no *.pages.dev URL was found in its output.");
  }
  return match[0];
}

module.exports = {
  WranglerError,
  resolveWrangler,
  ensurePagesProject,
  deployToPages,
};
