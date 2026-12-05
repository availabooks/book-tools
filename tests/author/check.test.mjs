import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { checkBook } = require("../../author/core/check.js");

// The rendered checks need pandoc + pandoc-crossref, like the build does.
const hasPandoc = spawnSync("pandoc-crossref", ["--version"]).status === 0;

let bookDir;

function write(rel, text) {
  const file = path.join(bookDir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

before(() => {
  bookDir = fs.mkdtempSync(path.join(os.tmpdir(), "book-check-"));
  write("config.json", JSON.stringify({
    title: "Fixture",
    appSlug: "fixture",
    versions: {
      main: {
        chapters: [
          { id: "intro", title: "Intro", filename: "1.html" },
          { id: "figures", title: "Figures", filename: "2.html" },
          { id: "ghost", title: "Ghost", filename: "3.html" },
        ],
      },
    },
  }, null, 2));
  write("images/real.png", "png");
  write("chapters/01-intro.md", [
    "---",
    "_$_import: websql, abby",
    "---",
    "",
    "# Not allowed",
    "",
    "A note.[^1] Another.[^2]",
    "",
    "![Fine](images/real.png)",
    "",
    "![Gone](images/missing.png)",
    "",
    "See [Figures](figures){.book-link} and [Nowhere](nowhere){.book-link}.",
    "",
    "```bash",
    "# a shell comment, not a heading",
    "```",
    "",
    "::: {.circuit-lab}",
    "# a YAML comment, not a heading",
    ":::",
    "",
    "[^1]: Defined.",
    "[^3]: Never used.",
    "",
  ].join("\n"));
  write("chapters/02-figures.md", [
    "![Ledger](images/real.png){#fig:ledger}",
    "",
    "As in [@fig:ledger] but not [@fig:absent].",
    "",
    "![Bad](images/real.png){#fig:Some File}",
    "",
    "Over in [the intro](intro#fig:none){.figure-link}.",
    "",
    "```abby {book=\"x\"}",
    "```",
    "",
    "::: {.abby-assignment ref=\"a/b\"}",
    ":::",
    "",
    "```a-quiz {submit assessment-id=\"q1\"}",
    "1. Pick one",
    "a) *yes",
    "```",
    "",
    "```a-quiz",
    "1. Practice only",
    "a) *fine",
    "```",
    "",
  ].join("\n"));
  write("chapters/03-extra.md", "Not listed in config.\n");
  write("assessments/a1.json", "{ \"title\": \"ok\" }");
  write("assessments/a2.json", "{ not json");
});

after(() => {
  fs.rmSync(bookDir, { recursive: true, force: true });
});

function find(problems, rule, file, line) {
  return problems.find((p) => p.rule === rule && p.file === file && (line === undefined || p.line === line));
}

describe("checkBook (markdown-only)", () => {
  let result;
  before(async () => {
    result = await checkBook(bookDir, { render: false });
  });

  it("flags a config chapter id with no matching file", () => {
    const problem = find(result.problems, "chapter-id", "config.json");
    assert.ok(problem, JSON.stringify(result.problems, null, 2));
    assert.match(problem.message, /'ghost'/);
    assert.equal(problem.severity, "error");
    assert.ok(problem.line > 1);
  });

  it("warns about a chapter file no version lists", () => {
    assert.ok(find(result.problems, "unlisted-chapter", "chapters/03-extra.md"));
  });

  it("flags a real H1 but not # lines in code or YAML divs", () => {
    const h1s = result.problems.filter((p) => p.rule === "no-h1");
    assert.deepEqual(h1s.map((p) => `${p.file}:${p.line}`), ["chapters/01-intro.md:5"]);
  });

  it("pairs footnotes", () => {
    const missing = find(result.problems, "footnote", "chapters/01-intro.md", 7);
    assert.match(missing.message, /\[\^2\] has no/);
    const unused = find(result.problems, "footnote", "chapters/01-intro.md", 24);
    assert.equal(unused.severity, "warning");
  });

  it("flags missing images only", () => {
    const images = result.problems.filter((p) => p.rule === "image-missing");
    assert.deepEqual(images.map((p) => p.line), [11]);
  });

  it("flags invalid assessment JSON", () => {
    assert.ok(find(result.problems, "assessment", "assessments/a2.json"));
    assert.equal(find(result.problems, "assessment", "assessments/a1.json"), undefined);
  });

  it("warns about retired modules: the import and each block", () => {
    const retired = result.problems.filter((p) => p.rule === "retired-module");
    assert.deepEqual(retired.map((p) => `${p.file}:${p.line}`).sort(), ["chapters/01-intro.md:2", "chapters/02-figures.md:12", "chapters/02-figures.md:15", "chapters/02-figures.md:9"]);
    assert.ok(retired.every((p) => p.severity === "warning"));
  });

  it("counts errors and warnings", () => {
    assert.equal(result.errors, result.problems.filter((p) => p.severity === "error").length);
    assert.equal(result.warnings, result.problems.filter((p) => p.severity === "warning").length);
  });
});

describe("checkBook (rendered with pandoc)", { skip: !hasPandoc && "pandoc-crossref not installed" }, () => {
  let result;
  before(async () => {
    result = await checkBook(bookDir);
  });

  it("flags a .book-link to an unknown chapter id, not a valid one", () => {
    const links = result.problems.filter((p) => p.rule === "book-link");
    assert.equal(links.length, 1);
    assert.match(links[0].message, /'nowhere'/);
    assert.equal(links[0].line, 13);
  });

  it("flags an unresolved figure reference", () => {
    const problem = find(result.problems, "figure-ref", "chapters/02-figures.md", 3);
    assert.match(problem.message, /fig:absent/);
  });

  it("flags a malformed figure attribute", () => {
    assert.ok(find(result.problems, "figure-id", "chapters/02-figures.md", 5));
  });

  it("flags a .figure-link to a figure that doesn't exist", () => {
    const problem = find(result.problems, "figure-link", "chapters/02-figures.md", 7);
    assert.match(problem.message, /no figure/);
  });

  it("checks only the requested chapters", async () => {
    const one = await checkBook(bookDir, { chapters: ["02-figures"] });
    assert.equal(one.chaptersChecked, 1);
    assert.ok(one.problems.every((p) => !p.file.startsWith("chapters/01-")));
  });
});
