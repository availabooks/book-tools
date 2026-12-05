// A long paragraph is narrated as several clips, each a run of whole sentences (html.js's
// splitSentences, chunkSentences and injectChapterAudio).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
// cheerio is a dependency of author/core, installed in its node_modules only.
const cheerio = createRequire(new URL("../../author/core/package.json", import.meta.url))("cheerio");
const { splitSentences, chunkSentences, injectChapterAudio } = require("../../author/core/html.js");

const texts = (text) => splitSentences(text).map((sentence) => sentence.text.trim());

/** A sentence of `words` words. */
const sentence = (words) => `Each ${Array.from({ length: words - 2 }, () => "word").join(" ")} end. `;

function audioIds(html) {
  return [...html.matchAll(/data-audio-id="([^"]+)"/g)].map((m) => m[1]);
}

describe("splitSentences", () => {
  it("splits at sentence ends, and the pieces cover the text exactly", () => {
    const text = "It rained. Then it stopped! Did it? Yes.";
    const sentences = splitSentences(text);
    assert.deepEqual(sentences.map((s) => s.text.trim()), ["It rained.", "Then it stopped!", "Did it?", "Yes."]);
    assert.equal(sentences.map((s) => s.text).join(""), text);
    assert.equal(sentences[1].start, sentences[0].end);
  });

  it("does not split after a title, an initial or e.g.", () => {
    assert.deepEqual(texts("Mr. J. Smith came at 9 a.m. today. Gen. Lee did, e.g. at noon. He left."), [
      "Mr. J. Smith came at 9 a.m. today.",
      "Gen. Lee did, e.g. at noon.",
      "He left.",
    ]);
  });

  it("keeps closing quotes with their sentence", () => {
    assert.deepEqual(texts("He said, “Go home.” She did."), ["He said, “Go home.”", "She did."]);
  });
});

describe("chunkSentences", () => {
  it("fills each chunk up to the limit", () => {
    const sentences = splitSentences(sentence(50) + sentence(50) + sentence(50) + sentence(50));
    assert.deepEqual(chunkSentences(sentences, { maxWords: 120 }).map((c) => c.words), [100, 100]);
  });

  it("gives an over-long sentence a chunk of its own", () => {
    const sentences = splitSentences(sentence(40) + sentence(200) + sentence(40));
    assert.deepEqual(chunkSentences(sentences, { maxWords: 120 }).map((c) => c.words), [40, 200, 40]);
  });

  it("joins a short last chunk to the one before", () => {
    const sentences = splitSentences(sentence(100) + sentence(10));
    assert.deepEqual(chunkSentences(sentences, { maxWords: 100 }).map((c) => c.words), [110]);
  });
});

describe("injectChapterAudio and long paragraphs", () => {
  const long = `<p>${sentence(60)}${sentence(60)}<em>Stress ${sentence(10)}And more</em> ${sentence(55)}${sentence(60)}</p>`;

  it("leaves a short paragraph as one clip, with the id it always had", () => {
    const html = "<p>Short one.</p>";
    const before = injectChapterAudio(html, "b", new Set(), { chunkWords: 0 });
    const after = injectChapterAudio(html, "b", new Set());
    assert.deepEqual(audioIds(after.html), audioIds(before.html));
    assert.doesNotMatch(after.html, /audio-chunk/);
  });

  it("narrates a long paragraph in parts, in order, each with its own clip", () => {
    const { html, audioClips } = injectChapterAudio(long, "b", new Set(), { chunkWords: 120 });
    const $ = cheerio.load(html, null, false);
    const spans = $("p > span.audio-chunk");
    assert.ok(spans.length >= 2);
    assert.equal($("p").attr("data-audio-id"), undefined, "the paragraph itself is not a clip");
    assert.deepEqual(audioClips.map((clip) => clip.id), spans.map((_, el) => $(el).attr("data-audio-id")).get());
    assert.equal(audioClips[0].src, `/audio/b/${audioClips[0].id}.mp3`);
  });

  it("keeps the paragraph's text and markup, never cutting inside an inline element", () => {
    const { html } = injectChapterAudio(long, "b", new Set(), { chunkWords: 120 });
    const $ = cheerio.load(html, null, false);
    assert.equal($("p").text(), cheerio.load(long, null, false)("p").text());
    assert.equal($("em").length, 1);
    assert.equal($("em").parent().is("span.audio-chunk"), true);
    // The sentence that ends inside the <em> runs on into the next one.
    assert.doesNotMatch($("span.audio-chunk").last().text(), /^And more/);
  });

  it("doesn't change a part's id when another part of the paragraph changes", () => {
    const edited = long.replace(/^<p>Each/, "<p>Edited");
    const before = injectChapterAudio(long, "b", new Set(), { chunkWords: 120 }).audioClips.map((c) => c.id);
    const after = injectChapterAudio(edited, "b", new Set(), { chunkWords: 120 }).audioClips.map((c) => c.id);
    assert.notEqual(after[0], before[0]);
    assert.deepEqual(after.slice(1), before.slice(1));
  });

  it("narrates a callout whole, however long", () => {
    const callout = `<div class="note"><blockquote><p>${sentence(100)}${sentence(100)}</p></blockquote></div>`;
    const { audioClips, html } = injectChapterAudio(callout, "b", new Set(), { chunkWords: 120 });
    assert.equal(audioClips.length, 1);
    assert.doesNotMatch(html, /audio-chunk/);
  });
});
