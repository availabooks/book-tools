import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { protectCircuitLabDivs } = require("../../author/core/markdown.js");
const { injectTutorLessons, injectTutorActs, applyTutorClipDurations, injectBlockIds, injectChapterAudio } = require("../../author/core/html.js");
const { ensureTutorClips, mp3DurationMs } = require("../../author/core/tutorAudio.js");
const { actAudioNeeded } = require("../../author/core/staticSite.js");

const lessonPre = (yaml, attrs = "") => `<pre class="tutor"${attrs}><code>${yaml}</code></pre>`;
const tool = '<pre class="code" data-environment="browser"><code>// start</code></pre>';
const YAML = [
  '- say: "Let us start."',
  '- type: { at: end, text: "let a = 1;" }',
  '  say: "Declare a variable."',
].join("\n");

const lessonOf = (html) => JSON.parse(/data-lesson="([^"]*)"/.exec(html)[1].replace(/&quot;/g, '"'));

const actOf = (html) => JSON.parse(/data-act="([^"]*)"/.exec(html)[1].replace(/&quot;/g, '"'));

describe("tutor fenced divs", () => {
  it("rewrites an act div into an act code fence", () => {
    const md = ["Read this.", "::: {.act}", '- type: { on: "#greet", text: "hi" }', ":::", "After"].join("\n");
    assert.equal(
      protectCircuitLabDivs(md),
      ["Read this.", "```act", '- type: { on: "#greet", text: "hi" }', "```", "After"].join("\n"),
    );
  });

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

  it("rejects a step with neither a say line nor an action", () => {
    assert.throws(() => injectTutorLessons(tool + lessonPre("- {}"), "b", new Set(), "c"), /step 1.*say.*action/s);
    assert.throws(() => injectTutorLessons(tool + lessonPre('- say: ""'), "b", new Set(), "c"), /step 1.*empty/s);
  });

  it("keeps a step with an action and no say as a silent step with no clip", () => {
    const used = new Set();
    const { html, tutorClips } = injectTutorLessons(tool + lessonPre('- run: {}\n- say: "Hi."'), "b", used, "c");
    const steps = lessonOf(html).steps;
    assert.deepEqual(steps[0], { action: "run", args: {}, silent: true });
    assert.equal(tutorClips.length, 1);
    assert.equal(steps[1].say, "Hi.");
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

describe("injectTutorActs", () => {
  const actPre = (yaml) => `<pre class="act"><code>${yaml}</code></pre>`;
  const yaml = [
    '- type: { on: "#greet", text: "hi" }',
    '- scroll: { selector: "#intro" }',
  ].join("\n");

  it("replaces the YAML with an empty act div and leaves narration on the paragraph", () => {
    const { html, count } = injectTutorActs(`<p>Read this.</p>${actPre(yaml)}`, "Ch 1");
    assert.equal(count, 1);
    assert.ok(!html.includes("pre class=\"act\""));
    const act = actOf(html);
    assert.equal(act.steps[0].action, "type");
    assert.deepEqual(act.steps[0].args, { on: "#greet", text: "hi" });
    assert.equal(act.steps[1].action, "scroll");
    const { html: withIds } = injectBlockIds(html, new Set());
    const { html: withAudio } = injectChapterAudio(withIds, "blaw", new Set());
    const div = /<div class="availatutor-act"[^>]*>/.exec(withAudio)[0];
    assert.ok(!div.includes("data-audio-id"));
    assert.ok(!div.includes("data-block-id"));
    assert.match(withAudio, /<p[^>]*data-audio-id=/);
    assert.ok(withAudio.indexOf("data-audio-id") < withAudio.indexOf("availatutor-act"));
  });

  it("rejects a step with two actions", () => {
    const bad = actPre('- type: { text: "x" }\n  run: {}');
    assert.throws(() => injectTutorActs(bad, "Ch 3"), /Ch 3.*step 1.*exactly one action/s);
  });

  it("rejects an empty act", () => {
    assert.throws(() => injectTutorActs(actPre("[]"), "Ch 2"), /Ch 2.*list of steps/);
  });

  it("gives a say line its own clip and does not narrate it as chapter text", () => {
    const spoken = [
      'say: "It is now time to check your understanding of offers."',
      "steps:",
      '  - scroll: { selector: "#check" }',
      '  - start: { on: "#check" }',
    ].join("\n");
    const html = `<p>Read this.</p>${actPre(spoken)}<div class="knowledge-check" id="check"><p>secret notes</p></div>`;
    const used = new Set();
    const { html: acted, clips } = injectTutorActs(html, "Ch 1", "blaw", used);
    assert.equal(clips.length, 1);
    assert.equal(clips[0].text, "It is now time to check your understanding of offers.");
    assert.ok(!acted.includes("It is now time"));
    const act = actOf(acted);
    assert.equal(act.clip.id, clips[0].id);
    assert.equal(act.steps[1].action, "start");
    assert.deepEqual(act.steps[1].args, { on: "#check" });
    const { html: withAudio, audioClips } = injectChapterAudio(acted, "blaw", used);
    assert.equal(audioClips.filter((clip) => clip.id === clips[0].id).length, 1);
    assert.ok(audioClips[0].id !== clips[0].id);
    assert.ok(!/class="knowledge-check"[^>]*data-audio-id/.test(withAudio));
    assert.match(withAudio, /<p[^>]*data-audio-id=/);
  });
});

describe("injectTutorActs where an act sits", () => {
  const steps = '- type: { on: "#greet", text: "hi" }';
  const bare = `<pre class="act"><code>${steps}</code></pre>`;
  const spoken = `<pre class="act"><code>say: "Watch this."\nsteps:\n  ${steps}</code></pre>`;

  it("takes an act directly in the chapter", () => {
    const { count } = injectTutorActs(`<p>Read this.</p>${bare}<p>More.</p>`, "ch");
    assert.equal(count, 1);
  });

  for (const [name, wrap] of [
    ["a callout", (inner) => `<div class="note">${inner}</div>`],
    ["a list item", (inner) => `<ul><li>Item${inner}</li></ul>`],
    ["a block quote", (inner) => `<blockquote>${inner}</blockquote>`],
  ]) {
    it(`refuses an act inside ${name}, instead of building audio that never plays`, () => {
      for (const act of [bare, spoken]) {
        assert.throws(
          () => injectTutorActs(`<p>Read this.</p>${wrap(act)}`, "ch 6"),
          /ch 6, act 1: an act has to sit directly in the chapter/,
        );
      }
    });
  }

  it("names which act is misplaced", () => {
    assert.throws(
      () => injectTutorActs(`${bare}<div class="note">${bare}</div>`, "ch"),
      /ch, act 2:/,
    );
  });
});

describe("actAudioNeeded", () => {
  const acts = { clips: [{ id: "a", src: "/audio/b/a.mp3", text: "Watch this." }] };

  it("is needed when narration is on and an act speaks", () => {
    assert.equal(actAudioNeeded({ audioEnabled: true }, acts), true);
  });

  it("is not needed when narration is off, since the acts then never run and the clips would be made and uploaded for nothing", () => {
    assert.equal(actAudioNeeded({ audioEnabled: false }, acts), false);
    assert.equal(actAudioNeeded({}, acts), false);
  });

  it("is not needed when no act speaks", () => {
    assert.equal(actAudioNeeded({ audioEnabled: true }, { clips: [] }), false);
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
