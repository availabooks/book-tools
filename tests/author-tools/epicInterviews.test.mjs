import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const {
  chapterUrlFor, interviewDivHtml, interviewIdsIn, interviewTitle, listInterviewFiles, unpublishableLinks,
} = require("../../author-tools/epicInterviews.js");

let bookDir;
const config = {
  appSlug: "blaw",
  versions: { default: { chapters: [{ id: "contract-formation", title: "Contract Formation", filename: "6.html" }] } },
};

beforeEach(() => {
  bookDir = fs.mkdtempSync(path.join(os.tmpdir(), "epic-interviews-"));
  fs.mkdirSync(path.join(bookDir, "chapters"));
  fs.mkdirSync(path.join(bookDir, "interviews"));
  fs.writeFileSync(path.join(bookDir, "chapters", "06-contract-formation.md"),
    "---\n_$_import: interview\n---\n\n## Practice\n\n::: {.interview #napkin-deal}\n:::\n\n::: {.interview #orphan}\n:::\n");
  fs.writeFileSync(path.join(bookDir, "interviews", "napkin-deal.md"),
    "---\ntitle: \"The napkin deal\"\n---\n\n::: {.interview #napkin-deal interviewee=\"Dale\"}\n::: situation\nHi.\n:::\n:::\n");
});

afterEach(() => {
  fs.rmSync(bookDir, { recursive: true, force: true });
});

describe("epicInterviews", () => {
  it("lists interview files by id and reads their titles", () => {
    const files = listInterviewFiles(bookDir);
    assert.deepEqual(files.map(({ id }) => id), ["napkin-deal"]);
    assert.equal(interviewTitle(fs.readFileSync(files[0].file, "utf8")), "The napkin deal");
    assert.equal(interviewTitle("::: {.interview #x}\n:::\n"), "");
  });

  it("finds .interview ids in markdown, and only those", () => {
    assert.deepEqual(interviewIdsIn("::: {.interview #a x=\"1\"}\n:::\n::: {.note #b}\n:::\n:::: {#c .interview}\n::::\n"), ["a", "c"]);
  });

  it("links an interview back to the chapter that has its block", () => {
    assert.equal(chapterUrlFor(bookDir, config, "napkin-deal"), "https://availabooks.com/blaw/6");
    assert.equal(chapterUrlFor(bookDir, config, "nowhere"), "");
  });

  it("flags chapter link blocks that have no interview file", () => {
    assert.deepEqual(unpublishableLinks(bookDir), ["06-contract-formation.md: #orphan"]);
  });

  it("accepts only pandoc's div for this interview", () => {
    const html = '<div id="napkin-deal" class="interview" data-interviewee="Dale">\n</div>\n';
    assert.equal(interviewDivHtml(html, "napkin-deal"), html.trim());
    assert.throws(() => interviewDivHtml("<p>Hi</p>", "napkin-deal"), /must hold one block/);
    assert.throws(() => interviewDivHtml(html, "other"), /must hold one block/);
  });
});
