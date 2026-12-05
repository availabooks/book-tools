// The "Beta" note ci-build --beta writes into a book's beta pages.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { addBetaNote, addBetaNotes, betaNoteHtml, liveUrlFor, CATALOG_URL } = require("../../author/core/betaNote.js");

const PAGE = `<!DOCTYPE html><html><head><title>Ch 1</title></head>
<body>
<header class="entry-header"></header>
<div class="post-body entry-content" data-pagefind-body><h1>Chapter 1</h1><p>Text.</p></div>
</body></html>`;

describe("addBetaNote", () => {
  it("puts the note first in the content, its style in <head>, and links to the live book", () => {
    const page = addBetaNote(PAGE, "https://availabooks.org/blaw/");
    assert.match(page, /<div class="post-body entry-content" data-pagefind-body><aside class="beta-note"/);
    assert.match(page, /<style>\n\.beta-note\{[\s\S]*<\/style>\n<\/head>/);
    assert.match(page, /<a href="https:\/\/availabooks\.org\/blaw\/">Read the published edition<\/a>/);
    assert.match(page, /data-pagefind-ignore="all"/, "search skips it");
    assert.ok(page.indexOf("beta-note") < page.indexOf("<h1>"));
  });

  it("leaves the link out when the book isn't live, and never adds a second note", () => {
    const page = addBetaNote(PAGE, null);
    assert.match(page, /class="beta-note"/);
    assert.doesNotMatch(page, /published edition/);
    assert.equal(addBetaNote(page, null), page);
  });

  it("goes first in <body> on a page with no content div", () => {
    const page = addBetaNote("<html><head></head><body class=\"x\"><p>Hi</p></body></html>", null);
    assert.match(page, /<body class="x"><aside class="beta-note"/);
  });

  it("escapes the link", () => {
    assert.match(betaNoteHtml('https://x.org/"><script>'), /href="https:\/\/x\.org\/&quot;&gt;&lt;script&gt;"/);
  });
});

describe("addBetaNotes", () => {
  it("marks every page but pagefind's", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "beta-note-"));
    fs.mkdirSync(path.join(dir, "pagefind"));
    fs.mkdirSync(path.join(dir, "alpha"));
    fs.writeFileSync(path.join(dir, "index.html"), PAGE);
    fs.writeFileSync(path.join(dir, "alpha", "1.html"), PAGE);
    fs.writeFileSync(path.join(dir, "pagefind", "x.html"), PAGE);
    assert.equal(addBetaNotes(dir, null), 2);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, "pagefind", "x.html"), "utf8"), /beta-note/);
    assert.equal(addBetaNotes(dir, null), 0, "already marked");
  });
});

describe("liveUrlFor", () => {
  const catalog = (books, ok = true) => async (url) => {
    assert.equal(url, CATALOG_URL);
    return { ok, json: async () => ({ books }) };
  };

  it("finds the book in availabooks.org's catalog", async () => {
    assert.equal(await liveUrlFor("blaw", catalog([{ slug: "blaw", url: "https://availabooks.org/blaw/" }])), "https://availabooks.org/blaw/");
  });

  it("is null for an unlisted book, an error or no network", async () => {
    assert.equal(await liveUrlFor("blaw", catalog([{ slug: "js", url: "x" }])), null);
    assert.equal(await liveUrlFor("blaw", catalog([], false)), null);
    assert.equal(await liveUrlFor("blaw", async () => { throw new Error("offline"); }), null);
  });
});
