import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { injectBlockIds, injectChapterAudio, removeRetiredBlocks } = require("../../author/core/html.js");

const CHAPTER = [
  '<h2 id="keys">Keys</h2>',
  "<p>Every table needs a <em>primary</em> key.</p>",
  "<ul><li>One</li><li>Two</li></ul>",
  '<section class="footnotes"><p>A footnote.</p></section>',
].join("");

function blockIds(html) {
  return [...html.matchAll(/data-block-id="([^"]+)"/g)].map((m) => m[1]);
}

const WITH_CHECK = `${CHAPTER}<div class="knowledge-check" id="check-one"><div class="focus">Probe the loop bug with var.</div></div>`;

describe("a knowledge check in the chapter", () => {
  it("gets no block id: its notes are for the tutor, not chapter text a reader can highlight", () => {
    const { html } = injectBlockIds(WITH_CHECK, new Set());
    assert.equal(blockIds(html).length, 4, "only the chapter's own blocks are ided");
    assert.doesNotMatch(html, /class="knowledge-check"[^>]*data-block-id/);
    assert.doesNotMatch(html, /data-block-id="[^"]*"[^>]*class="knowledge-check"/);
  });

  it("is left out of search, so the author's notes never show in results", () => {
    const { html } = injectBlockIds(WITH_CHECK, new Set());
    assert.match(html, /<div class="knowledge-check"[^>]*data-pagefind-ignore/);
  });

  it("treats a RECAP block (its new name) the same way", () => {
    const { html } = injectBlockIds(WITH_CHECK.replaceAll("knowledge-check", "recap"), new Set());
    assert.equal(blockIds(html).length, 4);
    assert.match(html, /<div class="recap"[^>]*data-pagefind-ignore/);
  });

  it("does not change the chapter's content hash when its notes change", () => {
    const before = injectBlockIds(WITH_CHECK, new Set()).contentHash;
    const edited = injectBlockIds(WITH_CHECK.replace("Probe the loop bug with var.", "Something else entirely."), new Set()).contentHash;
    const without = injectBlockIds(CHAPTER, new Set()).contentHash;
    assert.equal(edited, before);
    assert.equal(before, without, "the check adds nothing a reader could have annotated");
  });

  it("is not narrated, and does not move the ids of the blocks around it", () => {
    const { audioClips } = injectChapterAudio(WITH_CHECK, "sql", new Set());
    assert.equal(audioClips.length, 4);
    const withIds = blockIds(injectBlockIds(WITH_CHECK, new Set()).html);
    assert.deepEqual(withIds, blockIds(injectBlockIds(CHAPTER, new Set()).html));
  });
});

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

describe("removeRetiredBlocks", () => {
  it("leaves out AbilityBy and sign-in blocks, and keeps everything else", () => {
    const html = [
      "<p>Before.</p>",
      '<div class="sourceCode"><pre class="abby" book="x"><code></code></pre></div>',
      '<pre class="auth"><code></code></pre>',
      '<div class="abby-assignment" ref="a/b"></div>',
      '<pre class="sql"><code>select 1</code></pre>',
      "<p>After.</p>",
    ].join("");
    assert.equal(removeRetiredBlocks(html), '<p>Before.</p><pre class="sql"><code>select 1</code></pre><p>After.</p>');
  });

  it("turns a graded quiz into a practice one", () => {
    const html = '<pre class="a-quiz" data-submit="" data-assessment-id="q1" data-origin="https://app.availabooks.org" data-title="Check"><code>1. Q</code></pre>';
    assert.equal(removeRetiredBlocks(html), '<pre class="a-quiz" data-title="Check"><code>1. Q</code></pre>');
  });

  it("returns a chapter without them unchanged", () => {
    assert.equal(removeRetiredBlocks(CHAPTER), CHAPTER);
  });
});
