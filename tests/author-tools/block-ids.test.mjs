import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { injectBlockIds, injectChapterAudio } = require("../../author-tools/html.js");

const CHAPTER = [
  '<h2 id="keys">Keys</h2>',
  "<p>Every table needs a <em>primary</em> key.</p>",
  "<ul><li>One</li><li>Two</li></ul>",
  '<section class="footnotes"><p>A footnote.</p></section>',
].join("");

function blockIds(html) {
  return [...html.matchAll(/data-block-id="([^"]+)"/g)].map((m) => m[1]);
}

describe("injectBlockIds", () => {
  it("ids every top-level block and list item, skipping footnotes", () => {
    const { html } = injectBlockIds(CHAPTER, new Set());
    assert.equal(blockIds(html).length, 4);
    assert.match(html, /<li data-block-id="[^"]+">One<\/li>/);
    assert.doesNotMatch(html, /<section class="footnotes"[^>]*data-block-id/);
    assert.doesNotMatch(html, /footnote\.<\/p>.*data-block-id/);
  });

  it("matches the audio ids for the same text", () => {
    const { html: withBlocks } = injectBlockIds(CHAPTER, new Set());
    const { audioClips } = injectChapterAudio(CHAPTER, "sql", new Set());
    assert.deepEqual(blockIds(withBlocks), audioClips.map((clip) => clip.id));
  });

  it("keeps a paragraph's id when markup changes but not when wording does", () => {
    const [, before] = blockIds(injectBlockIds(CHAPTER, new Set()).html);
    const [, restyled] = blockIds(injectBlockIds(CHAPTER.replace("<em>primary</em>", "<strong>primary</strong>"), new Set()).html);
    const [, reworded] = blockIds(injectBlockIds(CHAPTER.replace("Every table", "Each table"), new Set()).html);
    assert.equal(restyled, before);
    assert.notEqual(reworded, before);
  });

  it("changes the chapter hash only when the text changes", () => {
    const { contentHash } = injectBlockIds(CHAPTER, new Set());
    assert.match(contentHash, /^[0-9a-f]{12}$/);
    assert.equal(injectBlockIds(CHAPTER.replace("<em>", "<b>").replace("</em>", "</b>"), new Set()).contentHash, contentHash);
    assert.notEqual(injectBlockIds(CHAPTER.replace("One", "Uno"), new Set()).contentHash, contentHash);
  });
});
