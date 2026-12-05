import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { chapterModules } = require("../../author/core/markdown.js");

const bookDir = mkdtempSync(path.join(tmpdir(), "chapter-modules-"));
mkdirSync(path.join(bookDir, "chapters"));
after(() => rmSync(bookDir, { recursive: true, force: true }));

function modulesFor(frontMatter) {
  writeFileSync(path.join(bookDir, "chapters", "1.md"), `---\n${frontMatter}\n---\n\n# One\n`);
  return chapterModules(bookDir, "1");
}

describe("chapterModules", () => {
  it("reads the modules a chapter imports", () => {
    assert.deepEqual(modulesFor("_$_import: recap, interview"), ["recap", "interview"]);
  });

  it("loads RECAP for the old knowledge-check name, once", () => {
    assert.deepEqual(modulesFor("_$_import: knowledge-check"), ["recap"]);
    assert.deepEqual(modulesFor("_$_import: knowledge-check, recap"), ["recap"]);
  });

  it("loads nothing for retired modules", () => {
    assert.deepEqual(modulesFor("_$_import: abby, recap, abby-assignment, auth"), ["recap"]);
  });
});
