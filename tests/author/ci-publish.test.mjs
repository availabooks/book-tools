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
const { deployPreview, stagePreview, stageBranchFor, waitForRun } = require("../../author/core/staticDeploy.js");
const { CALLER_WORKFLOW, WORKFLOW_PATH, planWorkflow } = require("../../author/core/ciWorkflow.js");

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

  it("overwrites a scratch branch with force, from another branch", async () => {
    const first = await git.pushFreshCommit(book, { from: "manuscript", to: "stage-ada", email: "a@x", message: "Stage", force: true });
    const second = await git.pushFreshCommit(book, { from: "manuscript", to: "stage-ada", email: "a@x", message: "Stage", force: true });
    assert.notEqual(first, second);
    assert.equal(sh(origin, "rev-parse", "stage-ada"), second);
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

describe("stageBranchFor", () => {
  it("names the scratch branch a branch is staged from", () => {
    assert.equal(stageBranchFor("manuscript"), "stage-manuscript");
    assert.equal(stageBranchFor("draft-ada-lovelace"), "stage-ada-lovelace");
  });
});

describe("waitForRun", () => {
  const original = authClient.getBookRun;
  after(() => {
    authClient.getBookRun = original;
  });

  function replies(...runs) {
    const asked = [];
    authClient.getBookRun = async (slug, branch) => {
      asked.push([slug, branch]);
      return { slug, run: runs.length > 1 ? runs.shift() : runs[0] };
    };
    return asked;
  }

  const deployed = { sha: "new", status: "deployed", url: "https://availabooks.org/muse/", runUrl: "https://github.com/a/b/actions/runs/1" };

  it("waits past older runs until its own commit has deployed", async () => {
    const asked = replies(null, { ...deployed, sha: "old" }, deployed);
    const run = await waitForRun(root, "muse", "manuscript", "new", () => {}, { pollMs: 1 });
    assert.equal(run.url, "https://availabooks.org/muse/");
    assert.equal(asked.length, 3);
    assert.deepEqual(asked[0], ["muse", "manuscript"]);
  });

  it("throws with the run's link when its run failed", async () => {
    replies({ sha: "new", status: "failed", url: null, runUrl: "https://github.com/a/b/actions/runs/9" });
    await assert.rejects(waitForRun(root, "muse", "manuscript", "new", () => {}, { pollMs: 1 }), /actions\/runs\/9/);
  });

  it("gives up after the timeout, pointing at GitHub", async () => {
    replies({ ...deployed, sha: "old" });
    await assert.rejects(waitForRun(root, "muse", "manuscript", "new", () => {}, { pollMs: 1, timeoutMs: 20 }), /hasn't finished/);
  });
});

describe("planWorkflow", () => {
  const ours = { files: { [WORKFLOW_PATH]: CALLER_WORKFLOW } };
  // What `ci setup` wrote before stage-* existed (muse has exactly this).
  const olderOurs = [
    "# Publishes this book with AvailaBooks' shared workflow:",
    "# https://github.com/availabooks/book-ci",
    "#   manuscript   -> availabooks.com/<slug>/",
    "#   other branch -> a preview (run this workflow on it from the Actions tab)",
    "name: Publish",
    "",
    "on:",
    "  push:",
    "    branches: [manuscript]",
    "  workflow_dispatch:",
    "",
    "concurrency:",
    "  group: publish-${{ github.ref }}",
    "  cancel-in-progress: true",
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
  const customised = 'name: Mine\non:\n  push:\n    branches: [manuscript, draft-*]\njobs:\n  publish:\n    uses: availabooks/book-ci/.github/workflows/publish.yml@v1\n';
  const someoneElses = "name: Lint\non: push\njobs: {}\n";

  it("sets up a book with no workflow, on publish and on stage", () => {
    assert.deepEqual(planWorkflow(null, false), ours);
    assert.deepEqual(planWorkflow(null, true), ours);
  });

  it("leaves the current workflow alone", () => {
    assert.deepEqual(planWorkflow(CALLER_WORKFLOW, false), { files: {} });
    assert.deepEqual(planWorkflow(CALLER_WORKFLOW, true), { files: {} });
  });

  it("updates an older copy of ours on publish", () => {
    assert.deepEqual(planWorkflow(olderOurs, false), ours);
    assert.deepEqual(planWorkflow(olderOurs, true), ours);
  });

  it("goes by the trigger, not a comment that mentions stage-*", () => {
    const commentOnly = CALLER_WORKFLOW.replace('branches: [manuscript, "stage-*"]', "branches: [manuscript]");
    assert.match(commentOnly, /# {3}stage-\*/);
    assert.deepEqual(planWorkflow(commentOnly, true), ours);
  });

  it("replaces a workflow that publishes through book-ci, since availabooks.org builds from the site", () => {
    assert.deepEqual(planWorkflow(customised, false), ours);
    assert.deepEqual(planWorkflow(customised, true), ours);
  });

  it("publishes with a copy that only asks the site to rebuild, but stages with ours", () => {
    const siteOnly = [
      "# Asks availabooks.org to rebuild when the manuscript changes.",
      "name: Publish",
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
    assert.deepEqual(planWorkflow(siteOnly, false), { files: {} });
    assert.deepEqual(planWorkflow(siteOnly, true), ours);
  });

  it("never replaces someone else's workflow", () => {
    assert.match(planWorkflow(someoneElses, false).error, /ci setup --force/);
    assert.match(planWorkflow(someoneElses, true).error, /wasn't replaced/);
  });
});

describe("setting a book up on its first stage and publish", () => {
  const origin = path.join(root, "setup-origin.git");
  const book = path.join(root, "setup", "books", "t");
  const config = { title: "T", appSlug: "t", versions: { default: { chapters: [] } } };
  const stubbed = ["signedInEmail", "signedInName", "getBookRepository", "setBookRepository", "getBookRun"];
  const originals = Object.fromEntries(stubbed.map((name) => [name, authClient[name]]));
  let linked;
  const links = [];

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
    authClient.getBookRepository = async () => ({ repository: linked ?? null });
    authClient.setBookRepository = async (slug, repository) => {
      links.push([slug, repository]);
      linked = repository;
      return { slug, repository };
    };
    // GitHub "runs" whatever is now at the tip of the branch asked about.
    authClient.getBookRun = async (slug, branch) => ({
      slug,
      run: { sha: sh(origin, "rev-parse", branch), status: "deployed", url: `https://${branch}.book-t.pages.dev/`, runUrl: "x" },
    });
  });
  after(() => Object.assign(authClient, originals));

  it("stages with the workflow in the preview commit only, and links the repository", async () => {
    const before = sh(origin, "rev-parse", "manuscript");
    const url = await stagePreview(book, config, "manuscript", () => {});
    assert.equal(url, "https://stage-manuscript.book-t.pages.dev/");
    assert.equal(sh(origin, "show", `stage-manuscript:${WORKFLOW_PATH}`), CALLER_WORKFLOW.trim());
    assert.equal(sh(origin, "rev-parse", "manuscript"), before);
    assert.deepEqual(links, [["t", "availabooks/t"]]);
  });

  it("sets the book up in its first publish commit", async () => {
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

  it("refuses to stage a book linked to another repository, pushing nothing", async () => {
    linked = "someone/else";
    const before = sh(origin, "rev-parse", "stage-manuscript");
    await assert.rejects(stagePreview(book, config, "manuscript", () => {}), /publishes from github\.com\/someone\/else/);
    assert.equal(sh(origin, "rev-parse", "stage-manuscript"), before);
    linked = "availabooks/t";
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
