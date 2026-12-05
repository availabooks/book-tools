import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const audioHost = require("../../author/core/audioHost.js");

const realFetch = globalThis.fetch;
let root;
let bookDir;

function audioResponse(bytes) {
  return new Response(new Uint8Array(bytes), { status: 200, headers: { "content-type": "audio/mpeg" } });
}

function htmlResponse() {
  return new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "audio-host-"));
  bookDir = path.join(root, "books", "demo");
  fs.mkdirSync(bookDir, { recursive: true });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("clipIdsInHtml", () => {
  it("finds manifest, lesson and act clips, once each", () => {
    const html = [
      '<script id="audio-manifest" type="application/json">[{"id":"abc123","src":"/audio/demo/abc123.mp3"},{"id":"def456-2","src":"/audio/demo/def456-2.mp3"}]</script>',
      '<div data-lesson="{&quot;clip&quot;:{&quot;id&quot;:&quot;aaa111&quot;,&quot;src&quot;:&quot;/audio/demo/aaa111.mp3&quot;}}"></div>',
      '<div data-act=\'{"clip":{"src":"/audio/demo/abc123.mp3"}}\'></div>',
      '<img src="/images/x.png">',
    ].join("\n");
    assert.deepEqual([...audioHost.clipIdsInHtml(html)].sort(), ["aaa111", "abc123", "def456-2"]);
  });
});

describe("resolveBuildAudioHost", () => {
  it("returns the app's setting", async () => {
    globalThis.fetch = async (url) => {
      assert.equal(String(url), "https://app.availabooks.org/audio/demo/hosting");
      return Response.json({ host: "pages", updatedAt: null, version: "v1" });
    };
    assert.equal(await audioHost.resolveBuildAudioHost("demo", {}, () => {}), "pages");
  });

  it("treats an app without the route (404) as r2, even when strict", async () => {
    globalThis.fetch = async () => new Response("", { status: 404 });
    assert.equal(await audioHost.resolveBuildAudioHost("demo", { strict: true }, () => {}), "r2");
  });

  it("falls back to r2 with a warning when not strict, and throws when strict", async () => {
    globalThis.fetch = async () => new Response("nope", { status: 500 });
    const lines = [];
    assert.equal(await audioHost.resolveBuildAudioHost("demo", {}, (line) => lines.push(line)), "r2");
    assert.match(lines.join("\n"), /Warning/);
    await assert.rejects(audioHost.resolveBuildAudioHost("demo", { strict: true }, () => {}), /HTTP 500/);
  });
});

describe("copyClipsIntoSite", () => {
  it("copies cached and downloaded clips, drops stale ones, and reports missing ones", async () => {
    const cacheDir = audioHost.clipCacheDirFor(bookDir);
    assert.equal(cacheDir, path.join(root, "local", "audio-cache", "demo"));
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, "aaa111.mp3"), "cached");

    const outDir = path.join(root, "out");
    fs.mkdirSync(path.join(outDir, "audio"), { recursive: true });
    fs.writeFileSync(path.join(outDir, "audio", "old999.mp3"), "stale");

    const asked = [];
    globalThis.fetch = async (url) => {
      asked.push(String(url));
      if (String(url) === "https://audio.availabooks.org/audio/demo/bbb222.mp3") return audioResponse([1, 2]);
      if (String(url) === "https://availabooks.org/demo-app/audio/ccc333.mp3") return audioResponse([3]);
      // R2 doesn't have ccc333 or ddd444; the Pages site answers ddd444 with its HTML fallback.
      if (String(url).includes("audio.availabooks.org")) return new Response("", { status: 404 });
      return htmlResponse();
    };

    const ids = new Set(["aaa111", "bbb222", "ccc333", "ddd444"]);
    const result = await audioHost.copyClipsIntoSite(bookDir, { appSlug: "demo-app" }, outDir, ids, () => {});
    assert.deepEqual(result.missing, ["ddd444"]);
    assert.equal(result.total, 3);
    assert.equal(result.copied, 3);
    assert.deepEqual(fs.readdirSync(path.join(outDir, "audio")).sort(), ["aaa111.mp3", "bbb222.mp3", "ccc333.mp3"]);
    assert.equal(fs.readFileSync(path.join(outDir, "audio", "aaa111.mp3"), "utf8"), "cached");
    assert.ok(!asked.some((url) => url.includes("aaa111")), "a cached clip is not downloaded again");
    assert.ok(fs.existsSync(path.join(cacheDir, "bbb222.mp3")), "downloads are cached");
    assert.ok(!fs.readdirSync(cacheDir).some((name) => name.endsWith(".part")));

    // A second build copies nothing new.
    const again = await audioHost.copyClipsIntoSite(bookDir, { appSlug: "demo-app" }, outDir, ids, () => {});
    assert.equal(again.copied, 0);
  });
});

describe("removeSiteClips", () => {
  it("removes only clips, and the folder once it's empty", () => {
    const outDir = path.join(root, "out");
    fs.mkdirSync(path.join(outDir, "audio"), { recursive: true });
    fs.writeFileSync(path.join(outDir, "audio", "aaa111.mp3"), "x");
    audioHost.removeSiteClips(outDir);
    assert.ok(!fs.existsSync(path.join(outDir, "audio")));

    fs.mkdirSync(path.join(outDir, "audio"), { recursive: true });
    fs.writeFileSync(path.join(outDir, "audio", "aaa111.mp3"), "x");
    fs.writeFileSync(path.join(outDir, "audio", "notes.txt"), "keep");
    audioHost.removeSiteClips(outDir);
    assert.deepEqual(fs.readdirSync(path.join(outDir, "audio")), ["notes.txt"]);

    audioHost.removeSiteClips(path.join(root, "nothing-here"));
  });
});
