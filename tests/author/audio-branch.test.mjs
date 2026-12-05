// The book's audio branch as the narration tools' clip store, against a local
// bare repository standing in for GitHub.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { after, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { clipStoreFor, pushAudio, saveClipFile, localAudioState } = require("../../author/core/audioBranch.js");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "audio-branch-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A book checked out at <name>/books/blaw whose origin is a fresh bare repo. */
function book(name, origin) {
  const remote = origin || path.join(root, `${name}-origin.git`);
  if (!origin) git(root, "init", "--quiet", "--bare", "-b", "manuscript", remote);
  const bookDir = path.join(root, name, "books", "blaw");
  fs.mkdirSync(bookDir, { recursive: true });
  git(bookDir, "init", "--quiet", "-b", "manuscript");
  git(bookDir, "remote", "add", "origin", remote);
  for (const [key, value] of [["user.email", "t@example.com"], ["user.name", "T"]]) git(bookDir, "config", key, value);
  return { bookDir, remote };
}

function identify(dir) {
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
}

const clipsJson = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "clips.json"), "utf8"));

describe("audio branch clip store", () => {
  it("starts the branch, records clips and pushes them", () => {
    const { bookDir, remote } = book("first");
    const store = clipStoreFor(bookDir);
    identify(store.dir);
    assert.equal(store.has("d7doh2"), false);
    store.save("d7doh2", Buffer.from("mp3 one"));
    store.save("8oiidb", Buffer.from("mp3 two"), 1200);
    assert.equal(store.has("d7doh2"), true);
    assert.deepEqual(Object.keys(clipsJson(store.dir)), ["8oiidb", "d7doh2"]);
    assert.equal(clipsJson(store.dir)["8oiidb"].ms, 1200);

    const result = pushAudio(bookDir);
    assert.equal(result.pushed, true);
    assert.equal(result.changed, 2);
    assert.match(git(root, "--git-dir", remote, "ls-tree", "--name-only", "audio"), /8oiidb\.mp3[\s\S]*clips\.json[\s\S]*d7doh2\.mp3/);
    assert.equal(pushAudio(bookDir).pushed, false, "nothing new the second time");
  });

  it("keeps clips a build left in a plain folder when it becomes the checkout", () => {
    const { bookDir, remote } = book("plain");
    const dir = path.join(root, "plain", "local", "audio-cache", "blaw");
    saveClipFile(dir, "abcd12", Buffer.from("built"));
    const store = clipStoreFor(bookDir);
    identify(store.dir);
    assert.equal(store.has("abcd12"), true);
    assert.ok(clipsJson(store.dir).abcd12);
    assert.equal(pushAudio(bookDir).pushed, true);
    assert.match(git(root, "--git-dir", remote, "ls-tree", "--name-only", "audio"), /abcd12\.mp3/);
  });

  it("puts its clips on top of someone else's push instead of overwriting it", () => {
    const { bookDir: mine, remote } = book("mine");
    const a = clipStoreFor(mine);
    identify(a.dir);
    a.save("aaaa11", Buffer.from("a"));
    pushAudio(mine);

    const { bookDir: theirs } = book("theirs", remote);
    const b = clipStoreFor(theirs);
    identify(b.dir);
    assert.equal(b.has("aaaa11"), true, "the other computer sees the pushed clip");
    b.save("bbbb22", Buffer.from("b"));
    pushAudio(theirs);

    // mine records another clip without pulling first; the different files rebase cleanly
    fs.writeFileSync(path.join(a.dir, "cccc33.mp3"), "c");
    const result = pushAudio(mine);
    assert.equal(result.pushed, true, result.reason);
    const files = git(root, "--git-dir", remote, "ls-tree", "--name-only", "audio");
    for (const id of ["aaaa11", "bbbb22", "cccc33"]) assert.match(files, new RegExp(`${id}\.mp3`));
  });

  it("keeps both people's entries in clips.json when they record at once", () => {
    const { bookDir: one, remote } = book("one");
    const a = clipStoreFor(one);
    identify(a.dir);
    a.save("eeee55", Buffer.from("e"));
    pushAudio(one);
    const { bookDir: two } = book("two", remote);
    const b = clipStoreFor(two);
    identify(b.dir);

    a.save("ffff66", Buffer.from("f"));
    b.save("gggg77", Buffer.from("g"));
    assert.equal(pushAudio(one).pushed, true);
    const result = pushAudio(two);
    assert.equal(result.pushed, true, result.reason);
    const list = JSON.parse(git(root, "--git-dir", remote, "show", "audio:clips.json"));
    assert.deepEqual(Object.keys(list).sort(), ["eeee55", "ffff66", "gggg77"]);
  });

  it("counts this computer's clips and the changes not pushed yet", () => {
    const { bookDir } = book("state");
    assert.deepEqual(localAudioState(bookDir), { checkedOut: false, clips: 0, waiting: 0 });
    const store = clipStoreFor(bookDir);
    identify(store.dir);
    store.save("hhhh88", Buffer.from("h"));
    store.save("iiii99", Buffer.from("i"));
    assert.deepEqual(localAudioState(bookDir), { checkedOut: true, clips: 2, waiting: 2 });
    pushAudio(bookDir);
    assert.deepEqual(localAudioState(bookDir), { checkedOut: true, clips: 2, waiting: 0 });
    store.remove("hhhh88");
    assert.deepEqual(localAudioState(bookDir), { checkedOut: true, clips: 1, waiting: 1 });
  });

  it("removes a clip and pushes the removal", () => {
    const { bookDir, remote } = book("remove");
    const store = clipStoreFor(bookDir);
    identify(store.dir);
    store.save("dddd44", Buffer.from("d"));
    pushAudio(bookDir);
    store.remove("dddd44");
    assert.equal(store.has("dddd44"), false);
    assert.equal(clipsJson(store.dir).dddd44, undefined);
    assert.equal(pushAudio(bookDir).pushed, true);
    assert.doesNotMatch(git(root, "--git-dir", remote, "ls-tree", "--name-only", "audio"), /dddd44/);
  });
});
