import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { scaffoldBook, writeBookStub, writeAgentInstructions } = require("../../author/core/bookScaffold.js");
const { BETA_WORKFLOW } = require("../../author/core/ciWorkflow.js");

/** The book's beta workflow, as the scaffold wrote it. */
function betaWorkflowIn(dir) {
  return fs.readFileSync(path.join(dir, ".github", "workflows", "beta.yml"), "utf8");
}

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
    assert.equal(betaWorkflowIn(bookDir), BETA_WORKFLOW);
  });

  it("writeBookStub writes AGENTS.md (with the interview) and CLAUDE.md", () => {
    writeBookStub(bookDir, { title: "Stub Book", slug: "stub-book", authors: ["Pat Doe"] });
    assertInterview(assertAgentFiles("Stub Book"));
    assert.ok(fs.existsSync(path.join(bookDir, "chapters", "01-coming-soon.md")));
    assert.equal(betaWorkflowIn(bookDir), BETA_WORKFLOW);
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

describe("author/shared/new-book.json (the template the app's connector reads)", () => {
  const { newBookTemplate, newBookStubFiles } = require("../../author/core/bookScaffold.js");
  const published = JSON.parse(fs.readFileSync(new URL("../../author/shared/new-book.json", import.meta.url), "utf8"));

  it("is up to date (node author/core/scripts/write-new-book-template.js)", () => {
    assert.deepEqual(published, newBookTemplate());
  });

  it("filled in as its $comment says, gives exactly the stub's files", () => {
    const values = { title: 'The "Big" Book\\of Things', slug: "big-book", author: "Ada Lovelace" };
    const filled = Object.fromEntries(
      Object.entries(published.files).map(([file, text]) => [
        file,
        text.replace(/\{\{(title|slug|author)\}\}/g, (_, key) =>
          file.endsWith(".json") ? JSON.stringify(values[key]).slice(1, -1) : values[key],
        ),
      ]),
    );
    assert.deepEqual(filled, newBookStubFiles({ title: values.title, slug: values.slug, authors: [values.author] }));
  });
});
