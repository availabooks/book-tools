import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { protectCircuitLabDivs } = require("../../author-tools/markdown.js");
const { injectTutorLessons, applyTutorClipDurations, injectBlockIds } = require("../../author-tools/html.js");
const { ensureTutorClips, mp3DurationMs } = require("../../author-tools/tutorAudio.js");

const lessonPre = (yaml, attrs = "") => `<pre class="tutor"${attrs}><code>${yaml}</code></pre>`;
const tool = '<pre class="code" data-environment="browser"><code>// start</code></pre>';
const YAML = [
  '- say: "Let us start."',
  '- type: { at: end, text: "let a = 1;" }',
  '  say: "Declare a variable."',
].join("\n");

const lessonOf = (html) => JSON.parse(/data-lesson="([^"]*)"/.exec(html)[1].replace(/&quot;/g, '"'));

describe("tutor fenced divs", () => {
  it("are rewritten to a tutor code fence, keeping the YAML and target", () => {
    const md = ["Intro", '::: {.tutor target="#c1"}', "- say: hi", ":::", "Outro"].join("\n");
    assert.equal(
      protectCircuitLabDivs(md),
      ["Intro", '```tutor {target="#c1"}', "- say: hi", "```", "Outro"].join("\n"),
    );
  });
});

describe("injectTutorLessons", () => {
  it("replaces the YAML with an empty lesson div and clip ids", () => {
    const used = new Set();
    const { html, tutorClips } = injectTutorLessons(tool + lessonPre(YAML), "mybook", used, "Ch 1");
    assert.ok(!html.includes("pre class=\"tutor\""));
    assert.match(html, /<div class="availatutor-lesson" data-lesson=/);
    assert.equal(tutorClips.length, 2);
    assert.match(tutorClips[0].src, /^\/audio\/mybook\/[0-9a-z]{6}\.mp3$/);
    const lesson = lessonOf(html);
    assert.equal(lesson.steps[1].action, "type");
    assert.deepEqual(lesson.steps[1].args, { at: "end", text: "let a = 1;" });
    assert.equal(lesson.steps[0].action, undefined);
  });

  it("gives the same clip ids on a rebuild", () => {
    const a = injectTutorLessons(tool + lessonPre(YAML), "b", new Set(), "c").tutorClips.map((c) => c.id);
    const b = injectTutorLessons(tool + lessonPre(YAML), "b", new Set(), "c").tutorClips.map((c) => c.id);
    assert.deepEqual(a, b);
  });

  it("leaves the lesson div with no block id", () => {
    const { html } = injectTutorLessons(tool + lessonPre(YAML), "b", new Set(), "c");
    const { html: withIds } = injectBlockIds(html, new Set());
    const div = /<div class="availatutor-lesson"[^>]*>/.exec(withIds)[0];
    assert.ok(!div.includes("data-block-id"));
  });

  it("names the chapter and step for a step with two actions", () => {
    const bad = lessonPre('- say: "x"\n  run: {}\n  wait: 5');
    assert.throws(() => injectTutorLessons(tool + bad, "b", new Set(), "Ch 3"), /Ch 3.*step 1.*only one action/s);
  });

  it("rejects a step with no say", () => {
    assert.throws(() => injectTutorLessons(tool + lessonPre("- run: {}"), "b", new Set(), "c"), /step 1.*"say"/s);
  });

  it("rejects a lesson with no tool before it", () => {
    assert.throws(() => injectTutorLessons(lessonPre(YAML), "b", new Set(), "c"), /no tool before it/);
  });

  it("rejects two lessons for one tool", () => {
    const html = tool + lessonPre(YAML) + lessonPre(YAML);
    assert.throws(() => injectTutorLessons(html, "b", new Set(), "c"), /no tool before it|already has a lesson/);
    const targeted = tool + lessonPre(YAML, ' data-target="#t"') + lessonPre(YAML, ' data-target="#t"');
    assert.throws(() => injectTutorLessons(targeted, "b", new Set(), "c"), /already has a lesson/);
  });
});

describe("applyTutorClipDurations", () => {
  it("records ms for made clips and drops the clip of the rest", () => {
    const { html, tutorClips } = injectTutorLessons(tool + lessonPre(YAML), "b", new Set(), "c");
    const out = applyTutorClipDurations(html, new Map([[tutorClips[0].id, 1234.4], [tutorClips[1].id, null]]));
    const lesson = lessonOf(out);
    assert.equal(lesson.steps[0].ms, 1234);
    assert.ok(lesson.steps[0].clip);
    assert.equal(lesson.steps[1].ms, undefined);
    assert.equal(lesson.steps[1].clip, undefined);
  });
});

describe("ensureTutorClips", () => {
  const clips = [{ id: "aaaaaa", text: "one" }, { id: "bbbbbb", text: "two" }];
  const settings = { voice: "v", rate: "+0%" };
  const quiet = [];
  const log = (t) => quiet.push(t);

  it("measures existing clips from their size and skips synthesis", async () => {
    let synthesized = 0;
    const result = await ensureTutorClips("b", clips, settings, log, {
      prepare: async () => {},
      headClip: async () => ({ exists: true, bytes: 6000 }),
      synthesize: async () => { synthesized += 1; return Buffer.alloc(1); },
      upload: async () => {},
    });
    assert.equal(synthesized, 0);
    assert.equal(result.get("aaaaaa"), mp3DurationMs(6000));
    assert.equal(mp3DurationMs(6000), 1000);
  });

  it("synthesizes and uploads missing clips", async () => {
    const uploaded = [];
    const result = await ensureTutorClips("b", clips, settings, log, {
      prepare: async () => {},
      headClip: async () => ({ exists: false, bytes: 0 }),
      synthesize: async (text) => Buffer.alloc(text === "one" ? 12000 : 6000),
      upload: async (slug, id) => { uploaded.push(`${slug}/${id}`); },
    });
    assert.deepEqual(uploaded, ["b/aaaaaa", "b/bbbbbb"]);
    assert.equal(result.get("aaaaaa"), 2000);
    assert.equal(result.get("bbbbbb"), 1000);
  });

  it("carries on silently, warning once, when edge-tts is missing", async () => {
    const messages = [];
    const result = await ensureTutorClips("b", clips, settings, (t) => messages.push(t), {
      prepare: async () => { throw new Error("edge-tts was not found."); },
      headClip: async () => ({ exists: false, bytes: 0 }),
      synthesize: async () => { throw new Error("should not run"); },
      upload: async () => {},
    });
    assert.equal(result.get("aaaaaa"), null);
    assert.equal(result.get("bbbbbb"), null);
    assert.equal(messages.length, 1);
  });

  it("gives no duration to a clip that could not be uploaded", async () => {
    const result = await ensureTutorClips("b", clips, settings, log, {
      prepare: async () => {},
      headClip: async () => ({ exists: false, bytes: 0 }),
      synthesize: async () => Buffer.alloc(100),
      upload: async () => { throw new Error("You need publish access"); },
    });
    assert.equal(result.get("aaaaaa"), null);
    assert.equal(result.get("bbbbbb"), null);
  });
});
