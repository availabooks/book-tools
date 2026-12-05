// Where an availabooks.org page says its book's beta keeps clips.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { after, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { pagesClipBaseFor } = require("../../author/core/staticSite.js");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "clip-fallback-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function repo(name, remote) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "--quiet"], { cwd: dir });
  if (remote) execFileSync("git", ["remote", "add", "origin", remote], { cwd: dir });
  return dir;
}

describe("pagesClipBaseFor", () => {
  it("names the repo's GitHub Pages audio folder, from any GitHub remote form", () => {
    assert.equal(pagesClipBaseFor(repo("https", "https://github.com/availabooks/interpretation.git")), "https://availabooks.github.io/interpretation/audio/");
    assert.equal(pagesClipBaseFor(repo("token", "https://x-access-token:abc@github.com/Availabooks/sql-book")), "https://availabooks.github.io/sql-book/audio/");
    assert.equal(pagesClipBaseFor(repo("ssh", "git@github.com:someone/my.book.git")), "https://someone.github.io/my.book/audio/");
  });

  it("is null for a book with no GitHub remote, or inside another checkout", () => {
    assert.equal(pagesClipBaseFor(repo("none")), null);
    assert.equal(pagesClipBaseFor(repo("elsewhere", "https://gitlab.com/a/b.git")), null);
    const outer = repo("outer", "https://github.com/availabooks/book-tools.git");
    const inner = path.join(outer, "books", "x");
    fs.mkdirSync(inner, { recursive: true });
    assert.equal(pagesClipBaseFor(inner), null);
  });
});
