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
const { stageBranchFor, waitForRun } = require("../../author/core/staticDeploy.js");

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

  const deployed = { sha: "new", status: "deployed", url: "https://availabooks.com/muse/", runUrl: "https://github.com/a/b/actions/runs/1" };

  it("waits past older runs until its own commit has deployed", async () => {
    const asked = replies(null, { ...deployed, sha: "old" }, deployed);
    const run = await waitForRun(root, "muse", "manuscript", "new", () => {}, { pollMs: 1 });
    assert.equal(run.url, "https://availabooks.com/muse/");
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
