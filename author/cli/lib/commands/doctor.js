const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const authClient = require("availabooks-author-core/authClient");
const { resolveEdgeTts } = require("availabooks-author-core/narration");
const { isGitRepo, currentBranch, draftBranchNameFor, MANUSCRIPT_BRANCH } = require("availabooks-author-core/git");
const { WORKFLOW_PATH, planWorkflow } = require("availabooks-author-core/ciWorkflow");
const { initAuth, resolveBook } = require("../context");
const { EXIT } = require("../output");

/**
 * Runs `command --version`-style probes, returning trimmed stdout or null
 * when the command isn't there or fails.
 * @param {string} command
 * @param {string[]} args
 * @param {{ shell?: boolean }} [options]
 */
function probe(command, args, options = {}) {
  const result = options.shell
    ? spawnSync([command, ...args].join(" "), { shell: true, encoding: "utf8", timeout: 20000 })
    : spawnSync(command, args, { encoding: "utf8", timeout: 20000 });
  if (result.error || result.status !== 0) {
    return null;
  }
  return `${result.stdout || ""}${result.stderr || ""}`.trim();
}

const STATUS_MARK = { ok: "ok  ", warn: "warn", error: "FAIL", info: "info" };

module.exports = {
  name: "doctor",
  summary: "Check that this machine can build, preview, and ship the book.",
  usage: `availabooks doctor [--book <path>]

Checks the tools the CLI shells out to (pandoc, pandoc-crossref, git,
edge-tts), whether you're signed in, and — when run in or pointed at a
book — the book's setup, including whether GitHub can publish it. Each problem comes with how to fix it.
Exits with code 3 if anything required is missing.`,
  options: {},
  async run({ flags, out }) {
    const checks = [];
    const add = (name, status, detail, fix) => checks.push({ name, status, detail, ...(fix ? { fix } : {}) });

    const nodeMajor = Number(process.versions.node.split(".")[0]);
    add("node", nodeMajor >= 18 ? "ok" : "error", `Node ${process.versions.node}`, nodeMajor >= 18 ? undefined : "Install Node 18 or newer.");

    const pandoc = probe("pandoc", ["--version"]);
    const pandocVersion = pandoc && (/^pandoc(?:\.exe)?\s+([\d.]+)/m.exec(pandoc) || [])[1];
    add("pandoc", pandoc ? "ok" : "error", pandoc ? `pandoc ${pandocVersion}` : "not found on PATH",
      pandoc ? undefined : "Install pandoc: https://pandoc.org/installing.html");

    const crossref = probe("pandoc-crossref", ["--version"]);
    if (!crossref) {
      add("pandoc-crossref", "error", "not found on PATH",
        "Install the pandoc-crossref release built for your pandoc version: https://github.com/lierdakil/pandoc-crossref/releases");
    } else {
      const builtWith = (/built with Pandoc v([\d.]+)/i.exec(crossref) || [])[1];
      const matches = !pandocVersion || !builtWith || builtWith === pandocVersion;
      add("pandoc-crossref", matches ? "ok" : "error",
        builtWith ? `built with pandoc ${builtWith}` : crossref.split("\n")[0],
        matches ? undefined : `pandoc-crossref was built for pandoc ${builtWith} but pandoc is ${pandocVersion}; every chapter build fails until they match. Install the matching release.`);
    }

    const git = probe("git", ["--version"]);
    add("git", git ? "ok" : "error", git || "not found on PATH", git ? undefined : "Install git: https://git-scm.com/downloads");

    let edge = null;
    try {
      edge = await resolveEdgeTts();
    } catch {
      // Reported below.
    }
    add("edge-tts", edge ? "ok" : "info", edge ? [edge.command, ...edge.prefix].join(" ") : "not found — only needed for audio narration",
      edge ? undefined : "pip install edge-tts");

    initAuth(out);
    let name = null;
    if (!authClient.signedInEmail()) {
      add("sign-in", "warn", "not signed in — needed for draft branches, staging, and publishing", "availabooks login");
    } else {
      const verified = await authClient.refreshProfileQuietly();
      name = authClient.signedInName();
      if (!authClient.signedInEmail()) {
        // The refresh signed out a stored Google session.
        add("sign-in", "warn", "Signed out: this session was a Google account. The author tools need an AvailaBooks account (email and password).", "availabooks login");
      } else add("sign-in", verified ? "ok" : "warn", `${authClient.signedInEmail()}${verified ? "" : " (couldn't confirm with the server)"}`,
        verified ? undefined : "If commands fail with a sign-in error, run `availabooks login`.");
    }

    let book = null;
    try {
      book = resolveBook(flags.book);
    } catch (error) {
      add("book", "info", `none selected: ${error.message}`);
    }
    if (book) {
      const { bookDir, config } = book;
      add("book", "ok", `${config.title || "(untitled)"} at ${bookDir}`);
      if (!config.appSlug) {
        add("appSlug", "warn", "config.json has no appSlug — staging and publishing need it", "Ask an admin for the book's slug and add \"appSlug\" to config.json.");
      }
      if (isGitRepo(bookDir)) {
        const branch = await currentBranch(bookDir).catch(() => null);
        const own = name && name.firstName && name.lastName ? draftBranchNameFor(name.firstName, name.lastName) : null;
        const onOwn = own && branch === own;
        add("branch", onOwn || !own ? "ok" : "warn",
          `on ${branch || "(unknown)"}${own ? `; your draft is ${own}` : ""}`,
          onOwn || !own ? undefined
            : branch === MANUSCRIPT_BRANCH ? "Edit on your draft branch, not the shared manuscript: `availabooks build` switches you to it."
              : undefined);
        // What's checked out; publish and stage check origin's copy too.
        const workflow = path.join(bookDir, ...WORKFLOW_PATH.split("/"));
        const text = fs.existsSync(workflow) ? fs.readFileSync(workflow, "utf8") : "";
        if (!text) {
          add("publishing", "info", "not set up on GitHub yet — the first `publish` sets it up (and `stage` works meanwhile)");
        } else if ("error" in planWorkflow(text, false)) {
          add("publishing", "warn", `${WORKFLOW_PATH} is another workflow, so \`stage\` and \`publish\` won't replace it`,
            "availabooks ci setup --force, or rename your workflow");
        } else if (Object.keys(planWorkflow(text, false).files).length || Object.keys(planWorkflow(text, true).files).length) {
          add("publishing", "info", "an older publish workflow — the next `publish` updates it (`stage` works meanwhile)");
        } else {
          add("publishing", "ok", "publishes to availabooks.org from GitHub Actions");
        }
      } else {
        add("branch", "info", "not a git repo — no draft/manuscript workflow");
        add("publishing", "warn", "not a git repo — books publish from GitHub", "Ask an AvailaBooks superuser to set up its repository.");
      }
    }

    const failed = checks.some((check) => check.status === "error");
    out.result({ healthy: !failed, checks }, () =>
      checks.map((check) => `${STATUS_MARK[check.status]}  ${check.name.padEnd(16)} ${check.detail}${check.fix ? `\n      ${" ".repeat(16)} fix: ${check.fix}` : ""}`).join("\n"));
    if (failed) {
      process.exitCode = EXIT.PROBLEMS;
    }
  },
};
