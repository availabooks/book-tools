import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { scaffoldBook, writeBookStub, writeAgentInstructions } = require("../../author-tools/bookScaffold.js");

let bookDir;

beforeEach(() => {
  bookDir = fs.mkdtempSync(path.join(os.tmpdir(), "book-scaffold-"));
});

afterEach(() => {
  fs.rmSync(bookDir, { recursive: true, force: true });
});

function read(name) {
  return fs.readFileSync(path.join(bookDir, name), "utf8");
}

function assertAgentFiles(title) {
  const agents = read("AGENTS.md");
  assert.ok(agents.startsWith(`# AI instructions for ${title}\n`));
  assert.match(agents, /tools\/system-files\/authoring-chapters\.md/);
  assert.match(agents, /## About this book/);
  assert.match(agents, /## Conventions/);
  assert.equal(read("CLAUDE.md"), "@AGENTS.md\n");
  return agents;
}

// A new book's AGENTS.md opens with the planning interview, before the
// boilerplate, and asks each of the author's questions.
function assertInterview(agents) {
  const start = agents.indexOf("## Start here: plan the book with the author");
  assert.ok(start > 0 && start < agents.indexOf("This file is for AI assistants"));
  for (const topic of ["**Title.**", "**Description.**", "**Chapters.**", "**Class.**", "**AI.**"]) {
    assert.ok(agents.includes(topic), `missing ${topic}`);
  }
  assert.match(agents, /how many weeks/);
  assert.match(agents, /one file per chapter/);
}

describe("book scaffolding", () => {
  it("scaffoldBook writes AGENTS.md (with the interview) and CLAUDE.md", () => {
    scaffoldBook(bookDir, { title: "A Test Book", slug: "test-book", authorName: "Pat Doe" });
    assertInterview(assertAgentFiles("A Test Book"));
    assert.ok(fs.existsSync(path.join(bookDir, "chapters", "1.md")));
  });

  it("writeBookStub writes AGENTS.md (with the interview) and CLAUDE.md", () => {
    writeBookStub(bookDir, { title: "Stub Book", slug: "stub-book", authors: ["Pat Doe"] });
    assertInterview(assertAgentFiles("Stub Book"));
    assert.ok(fs.existsSync(path.join(bookDir, "chapters", "01-coming-soon.md")));
  });

  it("writeAgentInstructions leaves the interview out by default", () => {
    writeAgentInstructions(bookDir, "Older Book");
    assert.doesNotMatch(assertAgentFiles("Older Book"), /## Start here/);
  });

  it("writeAgentInstructions leaves existing files alone", () => {
    fs.writeFileSync(path.join(bookDir, "AGENTS.md"), "Keep me.\n");
    fs.writeFileSync(path.join(bookDir, "CLAUDE.md"), "Me too.\n");
    writeAgentInstructions(bookDir, "Anything");
    assert.equal(read("AGENTS.md"), "Keep me.\n");
    assert.equal(read("CLAUDE.md"), "Me too.\n");
  });
});
