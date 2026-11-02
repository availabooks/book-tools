import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const {
  TutorEngine, makeCoordinator, locateTime, startOf, stepDuration, formatTime, clipUrl, spokenWordIndex,
  MIN_SCALE, MAX_SCALE,
} = require("../../system-files/dev/tutor.js");

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function until(test, label = "condition") {
  for (let i = 0; i < 2000; i += 1) {
    if (test()) return;
    await tick();
  }
  assert.fail(`timed out waiting for ${label}`);
}

/** A tool whose whole state is a string; "add" appends to it. */
function fakeTool({ onAction } = {}) {
  const tool = {
    text: "",
    locked: false,
    calls: [],
    userCb: null,
    root: null,
    actions: {
      async add(args, ctx) {
        tool.calls.push(`add:${args}:${ctx.turbo ? "turbo" : "live"}`);
        await ctx.sleep(100);
        tool.text += args;
        if (onAction) await onAction(args, ctx);
      },
    },
    nominalMs: () => 200,
    snapshot: () => tool.text,
    restore: (state) => { tool.text = state; },
    setLocked: (locked) => { tool.locked = locked; },
    onUserChange: (cb) => { tool.userCb = cb; },
    studentTypes(chars) { tool.text += chars; tool.userCb(); },
  };
  return tool;
}

const fakeEnv = () => ({
  wait: () => tick(),
  audio: { played: [], play(src) { this.played.push(src); }, pause() {}, resume() {}, stop() {}, setRate() {}, setMuted() {} },
});

const silentSteps = (...adds) => adds.map((a) => ({ say: `Add ${a}.`, action: "add", args: a }));

async function engineFor(tool, steps, extra = {}) {
  const engine = new TutorEngine({ steps, adapter: tool, env: fakeEnv(), ...extra });
  await engine.init();
  return engine;
}

describe("timeline helpers", () => {
  it("locates a time within the steps and clamps past the end", () => {
    const d = [1000, 2000, 500];
    assert.deepEqual(locateTime(d, 0), { index: 0, offset: 0 });
    assert.deepEqual(locateTime(d, 999), { index: 0, offset: 999 });
    assert.deepEqual(locateTime(d, 1000), { index: 1, offset: 0 });
    assert.deepEqual(locateTime(d, 3200), { index: 2, offset: 200 });
    assert.deepEqual(locateTime(d, 99999), { index: 2, offset: 500 });
    assert.equal(startOf(d, 2), 3000);
  });

  it("formats m:ss", () => {
    assert.equal(formatTime(0), "0:00");
    assert.equal(formatTime(65000), "1:05");
  });

  it("loads every clip from the app, where narration is stored", () => {
    assert.equal(clipUrl("/audio/js/0vrhwc.mp3"), "https://app.availabooks.com/audio/js/0vrhwc.mp3");
    assert.equal(clipUrl("https://app.availabooks.com/audio/js/0vrhwc.mp3"), "https://app.availabooks.com/audio/js/0vrhwc.mp3");
  });

  it("highlights words by length, and reads a little ahead of the clock", () => {
    assert.equal(spokenWordIndex("", 0, 1000, 0), -1);
    assert.equal(spokenWordIndex("one two three", 0, 3000, 0), 0);
    assert.equal(spokenWordIndex("one two three", 800, 3000, 0), 0);
    assert.equal(spokenWordIndex("one two three", 900, 3000, 0), 1);
    assert.equal(spokenWordIndex("one two three", 3000, 3000, 0), 2);
    // "a" is one letter; the long word takes the rest of the time.
    assert.equal(spokenWordIndex("a extraordinary", 0, 1400, 0), 0);
    assert.equal(spokenWordIndex("a extraordinary", 100, 1400, 0), 1);
    // The default lead moves the highlight onto the next word early.
    assert.equal(spokenWordIndex("one two three", 800, 3000), 1);
    assert.equal(spokenWordIndex("one two three", 800, 3000, 0), 0);
  });

  it("gives every step a length with no audio at all, so the timeline always exists", async () => {
    const tool = fakeTool();
    const engine = await engineFor(tool, [{ say: "Hi." }, ...silentSteps("a", "b")]);
    assert.ok(engine.durations.every((ms) => ms >= 1500));
    assert.equal(engine.total, engine.durations.reduce((a, b) => a + b, 0));
    assert.ok(engine.total > 0);
  });

  it("uses a clip's measured length when it has one, and an estimate otherwise", () => {
    const withClip = { say: "x", clip: { id: "a", src: "/a.mp3" }, ms: 4321 };
    const without = { say: "x" };
    assert.equal(stepDuration(withClip, null), 4321);
    assert.ok(stepDuration(without, null) >= 1500);
  });

  it("clamps the pacing scale", () => {
    assert.equal(MIN_SCALE, 0.45);
    assert.equal(MAX_SCALE, 2.5);
  });
});

describe("TutorEngine", () => {
  it("runs the steps in order, then hands the tool to the student", async () => {
    const tool = fakeTool();
    const engine = await engineFor(tool, silentSteps("a", "b", "c"));
    engine.play();
    assert.equal(tool.locked, true);
    await until(() => engine.ended, "the lesson to end");
    assert.equal(tool.text, "abc");
    assert.equal(tool.locked, false);
    assert.equal(engine.playing, false);
    assert.equal(engine.position, engine.total);
  });

  it("plays a step's clip only when the clip has a measured length", async () => {
    const tool = fakeTool();
    const steps = [
      { say: "one", clip: { id: "1", src: "/audio/b/1.mp3" }, ms: 400 },
      { say: "two" },
    ];
    const engine = await engineFor(tool, steps);
    engine.play();
    await until(() => engine.ended);
    assert.deepEqual(engine.env.audio.played, ["/audio/b/1.mp3"]);
  });

  it("fast-forwards to a step it has not reached yet, in turbo", async () => {
    const tool = fakeTool();
    const engine = await engineFor(tool, silentSteps("a", "b", "c", "d"));
    engine.seekToStep(2, { play: false });
    await until(() => tool.calls.length === 2 && engine.index === 2, "fast-forward");
    assert.equal(tool.text, "ab");
    assert.deepEqual(tool.calls, ["add:a:turbo", "add:b:turbo"]);
    assert.equal(engine.playing, false);
    // Playing from there runs step 2 for real and carries on.
    engine.play();
    await until(() => engine.ended);
    assert.equal(tool.text, "abcd");
    assert.equal(tool.calls[2], "add:c:live");
  });

  it("seeking back restores that step's snapshot", async () => {
    const tool = fakeTool();
    const engine = await engineFor(tool, silentSteps("a", "b", "c"));
    engine.play();
    await until(() => engine.ended);
    engine.seekToStep(1, { play: false });
    await until(() => engine.index === 1 && tool.text === "a", "rewind");
    assert.equal(tool.text, "a");
    engine.seekToStep(0, { play: false });
    await until(() => tool.text === "");
    assert.equal(tool.text, "");
  });

  it("flags the student's changes, and Undo puts the tool back to the step's start", async () => {
    const tool = fakeTool();
    const engine = await engineFor(tool, silentSteps("a", "b", "c"));
    engine.seekToStep(2, { play: false });
    await until(() => engine.index === 2 && tool.calls.length === 2);
    assert.equal(engine.dirty, false);
    tool.studentTypes("!!mess");
    assert.equal(engine.dirty, true);
    assert.equal(tool.text, "ab!!mess");
    await engine.undo();
    await until(() => tool.text === "ab", "undo");
    assert.equal(engine.dirty, false);
    assert.equal(engine.playing, false);
    // Play then does the step from its start on the clean tool.
    engine.play();
    await until(() => engine.ended);
    assert.equal(tool.text, "abc");
  });

  it("pausing stops the clock and unlocks; playing continues where it was", async () => {
    let pauseDuring;
    const tool = fakeTool({
      onAction: async (args) => { if (args === "b") pauseDuring(); },
    });
    const engine = await engineFor(tool, silentSteps("a", "b", "c"));
    pauseDuring = () => engine.pause();
    engine.play();
    await until(() => !engine.playing && tool.text === "ab", "pause after b");
    assert.equal(tool.locked, false);
    const frozenAt = engine.position;
    for (let i = 0; i < 20; i += 1) await tick();
    assert.equal(engine.position, frozenAt);
    assert.equal(tool.text, "ab");
    engine.play();
    await until(() => engine.ended);
    assert.equal(tool.text, "abc");
  });

  it("Undo after the lesson ended restores the finished result", async () => {
    const tool = fakeTool();
    const engine = await engineFor(tool, silentSteps("a", "b"));
    engine.play();
    await until(() => engine.ended);
    tool.studentTypes("zzz");
    await engine.undo();
    assert.equal(tool.text, "ab");
    assert.equal(engine.ended, true);
  });

  it("warns once and treats a step as narration when the tool lacks the action", async () => {
    const tool = fakeTool();
    const warnings = [];
    const original = console.warn;
    console.warn = (...args) => warnings.push(args.join(" "));
    try {
      const engine = await engineFor(tool, [
        { say: "a", action: "juggle", args: 1 },
        { say: "b", action: "juggle", args: 2 },
      ]);
      engine.play();
      await until(() => engine.ended);
    } finally {
      console.warn = original;
    }
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /juggle/);
  });
});

describe("coordinator", () => {
  it("pauses the other tutor when one starts, and each keeps its own state", async () => {
    const coordinator = makeCoordinator(null);
    const toolA = fakeTool();
    const toolB = fakeTool();
    const a = await engineFor(toolA, silentSteps("a1", "a2", "a3"), { coordinator });
    const b = await engineFor(toolB, silentSteps("b1", "b2"), { coordinator });

    a.play();
    await until(() => a.index >= 1);
    b.play();
    assert.equal(a.playing, false, "A is paused when B plays");
    assert.equal(b.playing, true);
    assert.equal(coordinator.active, b);
    assert.equal(toolA.locked, false);

    await until(() => b.ended);
    assert.equal(toolB.text, "b1b2");
    assert.ok(a.index < 3 && !a.ended, "A did not advance while B played");
    assert.equal(b.snapshots.length > 0 && a.snapshots !== b.snapshots, true);

    a.play();
    await until(() => a.ended);
    assert.equal(toolA.text, "a1a2a3");
    assert.equal(toolB.text, "b1b2", "B untouched by A");
  });
});
