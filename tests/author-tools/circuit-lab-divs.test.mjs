import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { protectCircuitLabDivs } = require("../../author-tools/markdown.js");

describe("protectCircuitLabDivs", () => {
  it("rewrites a circuit-lab fenced div into a code fence with the leftover attrs", () => {
    const markdown = [
      "Intro",
      '::: {.circuit-lab height="800" display="none"}',
      "title: Doorbell",
      "components:",
      "  - id: chime",
      ":::",
      "Outro",
    ].join("\n");

    assert.equal(
      protectCircuitLabDivs(markdown),
      [
        "Intro",
        '```circuit-lab {height="800" display="none"}',
        "title: Doorbell",
        "components:",
        "  - id: chime",
        "```",
        "Outro",
      ].join("\n"),
    );
  });

  it("keeps an existing circuit-lab code fence unchanged", () => {
    const markdown = [
      "```circuit-lab {height=\"800\" display=\"none\"}",
      "title: Already a fence",
      "```",
    ].join("\n");

    assert.equal(protectCircuitLabDivs(markdown), markdown);
  });

  it("does not rewrite other fenced divs", () => {
    const markdown = ["::: {.note}", "A note.", ":::"].join("\n");
    assert.equal(protectCircuitLabDivs(markdown), markdown);
  });

  it("does not rewrite a circuit-lab div nested inside a code fence", () => {
    const markdown = [
      "```markdown",
      "::: {.circuit-lab height=\"800\"}",
      "title: Example",
      ":::",
      "```",
    ].join("\n");

    assert.equal(protectCircuitLabDivs(markdown), markdown);
  });

  it("emits a bare circuit-lab fence when the div has no extra attrs", () => {
    const markdown = ["::: {.circuit-lab}", "title: Bare", ":::"].join("\n");
    assert.equal(
      protectCircuitLabDivs(markdown),
      ["```circuit-lab", "title: Bare", "```"].join("\n"),
    );
  });
});
