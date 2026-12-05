import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const git = require("../../author/core/git.js");
const authClient = require("../../author/core/authClient.js");
const { deployPreview } = require("../../author/core/staticDeploy.js");
const { CALLER_WORKFLOW, WORKFLOW_PATH, planWorkflow, BETA_WORKFLOW, betaWorkflowState } = require("../../author/core/ciWorkflow.js");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "availabooks-ci-publish-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function sh(cwd, ...args) {
  const result = spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=T", ...args], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

describe("pushFreshCommit", () => {
  const origin = path.join(root, "origin.git");
  const book = path.join(root, "book");

  before(() => {
    sh(root, "init", "-q", "--bare", "-b", "manuscript", origin);
    sh(root, "clone", "-q", origin, book);
    sh(book, "checkout", "-q", "-b", "manuscript");
    fs.writeFileSync(path.join(book, "a.md"), "hello\n");
    sh(book, "add", "-A");
    sh(book, "commit", "-qm", "init");
    sh(book, "push", "-q", "-u", "origin", "manuscript");
  });

  it("pushes a new commit with the same files on top of the branch", async () => {
    const before = sh(book, "rev-parse", "origin/manuscript");
    const sha = await git.pushFreshCommit(book, {
      from: "manuscript", to: "manuscript", email: "ada@example.com", message: "Publish (Ada Test)",
    });
    assert.notEqual(sha, before);
    assert.equal(sh(origin, "rev-parse", "manuscript"), sha);
    assert.equal(sh(origin, "rev-parse", `${sha}^`), before);
    assert.equal(sh(origin, "rev-parse", `${sha}^{tree}`), sh(origin, "rev-parse", `${before}^{tree}`));
    assert.equal(sh(origin, "log", "-1", "--format=%ae %s", sha), "ada@example.com Publish (Ada Test)");
    // The working tree and the checked-out branch are untouched.
    assert.equal(sh(book, "rev-parse", "HEAD"), before);
  });

  it("overwrites a branch with force, from another branch", async () => {
    const first = await git.pushFreshCommit(book, { from: "manuscript", to: "scratch", email: "a@x", message: "Scratch", force: true });
    const second = await git.pushFreshCommit(book, { from: "manuscript", to: "scratch", email: "a@x", message: "Scratch", force: true });
    assert.notEqual(first, second);
    assert.equal(sh(origin, "rev-parse", "scratch"), second);
    assert.equal(sh(origin, "rev-parse", `${second}^`), sh(origin, "rev-parse", "manuscript"));
  });

  it("adds files to the pushed commit without touching the working tree or index", async () => {
    const before = sh(book, "rev-parse", "origin/manuscript");
    const sha = await git.pushFreshCommit(book, {
      from: "manuscript", to: "manuscript", email: "a@x", message: "Publish and set up", files: { [WORKFLOW_PATH]: CALLER_WORKFLOW },
    });
    assert.equal(sh(origin, "show", `${sha}:${WORKFLOW_PATH}`), CALLER_WORKFLOW.trim());
    assert.equal(sh(origin, "show", `${sha}:a.md`), "hello");
    assert.equal(sh(origin, "diff", "--name-only", before, sha), WORKFLOW_PATH);
    assert.equal(fs.existsSync(path.join(book, ".github")), false);
    assert.equal(sh(book, "status", "--porcelain"), "");
  });

  it("reads a file as of the remote branch", async () => {
    assert.equal(await git.remoteFileText(book, "manuscript", "a.md"), "hello\n");
    assert.equal(await git.remoteFileText(book, "manuscript", "missing.md"), null);
  });
});

describe("planWorkflow", () => {
  const ours = { files: { [WORKFLOW_PATH]: CALLER_WORKFLOW } };
  // What `ci setup` wrote when books published through book-ci (muse has exactly this).
  const bookCiCopy = [
    "# Publishes this book with AvailaBooks' shared workflow:",
    "# https://github.com/availabooks/book-ci",
    "#   manuscript   -> availabooks.com/<slug>/",
    "name: Publish",
    "",
    "on:",
    "  push:",
    "    branches: [manuscript]",
    "  workflow_dispatch:",
    "",
    "permissions:",
    "  contents: read",
    "  id-token: write",
    "",
    "jobs:",
    "  publish:",
    "    uses: availabooks/book-ci/.github/workflows/publish.yml@v1",
    "",
  ].join("\n");
  const customisedBookCi = 'name: Mine\non:\n  push:\n    branches: [manuscript, draft-*]\njobs:\n  publish:\n    uses: availabooks/book-ci/.github/workflows/publish.yml@v1\n';
  // A hand-written workflow that does ask the site to rebuild.
  const customisedSite = [
    "name: Mine",
    "on:",
    "  push:",
    "    branches: [manuscript]",
    "jobs:",
    "  publish:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: gh api repos/availabooks/site/dispatches -f event_type=book-published",
    "",
  ].join("\n");
  const someoneElses = "name: Lint\non: push\njobs: {}\n";

  it("sets up a book with no workflow", () => {
    assert.deepEqual(planWorkflow(null), ours);
  });

  it("leaves the current workflow, or any that asks the site to rebuild, alone", () => {
    assert.deepEqual(planWorkflow(CALLER_WORKFLOW), { files: {} });
    assert.deepEqual(planWorkflow(customisedSite), { files: {} });
  });

  it("replaces copies that publish through book-ci, which availabooks.org no longer uses", () => {
    assert.deepEqual(planWorkflow(bookCiCopy), ours);
    assert.deepEqual(planWorkflow(customisedBookCi), ours);
  });

  it("goes by what the workflow runs, not a comment that mentions the site", () => {
    const commentOnly = `# ${CALLER_WORKFLOW.match(/repos\/availabooks\/site\/dispatches/)[0]}\n${bookCiCopy}`;
    assert.deepEqual(planWorkflow(commentOnly), ours);
  });

  it("never replaces someone else's workflow", () => {
    assert.match(planWorkflow(someoneElses).error, /ci setup --force/);
    assert.match(planWorkflow(someoneElses).error, /wasn't replaced/);
  });
});

describe("setting a book up on its first publish", () => {
  const origin = path.join(root, "setup-origin.git");
  const book = path.join(root, "setup", "books", "t");
  const config = { title: "T", appSlug: "t", versions: { default: { chapters: [] } } };
  const stubbed = ["signedInEmail", "signedInName"];
  const originals = Object.fromEntries(stubbed.map((name) => [name, authClient[name]]));

  before(() => {
    sh(root, "init", "-q", "--bare", "-b", "manuscript", origin);
    sh(root, "clone", "-q", origin, book);
    // githubRepoFor reads the GitHub URL; git really talks to the local remote.
    sh(book, "remote", "set-url", "origin", "https://github.com/availabooks/t.git");
    sh(book, "config", `url.${origin}.insteadOf`, "https://github.com/availabooks/t.git");
    sh(book, "checkout", "-q", "-b", "manuscript");
    fs.writeFileSync(path.join(book, "config.json"), JSON.stringify(config));
    sh(book, "add", "-A");
    sh(book, "commit", "-qm", "init");
    sh(book, "push", "-q", "-u", "origin", "manuscript");

    authClient.signedInEmail = () => "ada@example.com";
    authClient.signedInName = () => ({ firstName: "Ada", lastName: "Test" });
  });
  after(() => Object.assign(authClient, originals));

  it("sets the book up in its first publish commit and returns its availabooks.org address", async () => {
    const url = await deployPreview(book, config, () => {});
    assert.equal(url, "https://availabooks.org/t/");
    assert.equal(sh(origin, "show", `manuscript:${WORKFLOW_PATH}`), CALLER_WORKFLOW.trim());
    assert.equal(sh(origin, "log", "-1", "--format=%s", "manuscript"), "Publish (Ada Test) and set up publishing from GitHub");
  });

  it("publishes again without touching the workflow", async () => {
    const before = sh(origin, "rev-parse", "manuscript");
    await deployPreview(book, config, () => {});
    assert.equal(sh(origin, "diff", "--name-only", before, "manuscript"), "");
    assert.equal(sh(origin, "log", "-1", "--format=%s", "manuscript"), "Publish (Ada Test)");
  });

  it("says nothing about the draft when it has nothing the manuscript lacks", async () => {
    sh(book, "fetch", "-q", "origin");
    sh(book, "checkout", "-q", "-B", "draft-ada-test", "origin/manuscript");
    const lines = [];
    await deployPreview(book, config, (text) => lines.push(text));
    assert.ok(!lines.join("\n").includes("not published"), lines.join("\n"));
  });

  it("names draft changes the publish left out, committed or not", async () => {
    const withChapter = { ...config, versions: { default: { chapters: [{ id: "intro", title: "Introduction" }] } } };
    fs.mkdirSync(path.join(book, "chapters"), { recursive: true });
    fs.writeFileSync(path.join(book, "chapters", "01-intro.md"), "# Intro\n");
    sh(book, "add", "-A");
    sh(book, "commit", "-qm", "draft work");
    fs.writeFileSync(path.join(book, "notes.md"), "not committed\n");
    // A co-author's newer manuscript change isn't the author's to share.
    const coAuthor = path.join(root, "co-author");
    sh(root, "clone", "-q", "-b", "manuscript", origin, coAuthor);
    fs.writeFileSync(path.join(coAuthor, "theirs.md"), "co-author\n");
    sh(coAuthor, "add", "-A");
    sh(coAuthor, "commit", "-qm", "co-author work");
    sh(coAuthor, "push", "-q", "origin", "manuscript");
    const lines = [];
    await deployPreview(book, withChapter, (text) => lines.push(text));
    const output = lines.join("\n");
    assert.match(output, /draft \(draft-ada-test\) has changes the manuscript doesn't/);
    assert.match(output, /- Introduction\n/);
    assert.match(output, /- notes\.md\n/);
    assert.match(output, /merge your draft into the manuscript and publish again/);
    assert.ok(!output.includes("theirs.md"), output);
    assert.equal(spawnSync("git", ["cat-file", "-e", "manuscript:chapters/01-intro.md"], { cwd: origin }).status, 128);
  });
});

describe("the beta workflow", () => {
  it("builds the beta branch with narration into GitHub Pages", () => {
    assert.match(BETA_WORKFLOW, /branches: \[beta\]/);
    assert.match(BETA_WORKFLOW, /ci-build --book "books\/\$SLUG" --out dist --audio pages/);
    assert.match(BETA_WORKFLOW, /--branch audio/);
    assert.match(BETA_WORKFLOW, /actions\/deploy-pages@/);
    assert.match(BETA_WORKFLOW, /\$\{\{ github\.token \}\}/);
    assert.doesNotMatch(BETA_WORKFLOW, /secrets\./, "needs no secret: book-tools is public");
  });

  it("tells our copies, current or older, from someone else's", () => {
    assert.equal(betaWorkflowState(null), "missing");
    assert.equal(betaWorkflowState(BETA_WORKFLOW), "ok");
    assert.equal(betaWorkflowState(BETA_WORKFLOW.replace(/\n/g, "\r\n")), "ok", "a CRLF checkout is still current");
    assert.equal(betaWorkflowState(BETA_WORKFLOW.replace("timeout-minutes: 30", "timeout-minutes: 20")), "outdated");
    assert.equal(betaWorkflowState("name: My own beta\non: push\n"), "other");
  });
});
