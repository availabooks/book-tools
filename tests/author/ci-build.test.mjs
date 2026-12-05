import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { renderInterviews } = require("../../author/core/epicInterviews.js");

const CLI = fileURLToPath(new URL("../../author/cli/bin/availabooks.js", import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "availabooks-ci-build-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const CONFIG = {
  title: "Contracts",
  appSlug: "blaw",
  versions: { default: { chapters: [{ id: "formation", title: "Formation", filename: "1.html" }] } },
};

/** A book in <root>/<name>/blaw, with chapter 1's text. */
function makeBook(name, chapterText) {
  const bookDir = path.join(root, name, "blaw");
  fs.mkdirSync(path.join(bookDir, "chapters"), { recursive: true });
  fs.mkdirSync(path.join(bookDir, "interviews"));
  fs.writeFileSync(path.join(bookDir, "config.json"), JSON.stringify(CONFIG));
  fs.writeFileSync(path.join(bookDir, "chapters", "01-formation.md"), chapterText);
  fs.writeFileSync(
    path.join(bookDir, "interviews", "napkin-deal.md"),
    "---\ntitle: \"The napkin deal\"\n---\n\n::: {.interview #napkin-deal interviewee=\"Dale\"}\n::: situation\nHi.\n:::\n:::\n",
  );
  fs.writeFileSync(path.join(bookDir, "interviews", "broken.md"), "Not an interview block.\n");
  return bookDir;
}

function ciBuild(bookDir) {
  const dir = path.dirname(bookDir);
  const result = spawnSync(
    process.execPath,
    [CLI, "ci-build", "--book", bookDir, "--out", path.join(dir, "site"), "--interviews", path.join(dir, "interviews.json"), "--report", path.join(dir, "report.json")],
    { encoding: "utf8", env: { ...process.env, AVAILABOOKS_CONFIG_DIR: path.join(dir, "config") } },
  );
  const read = (file) => (fs.existsSync(path.join(dir, file)) ? JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) : null);
  return { status: result.status, stderr: result.stderr, interviews: read("interviews.json"), report: read("report.json") };
}

describe("renderInterviews", () => {
  it("renders each interview into EPIC's body, and reports the ones it can't", async () => {
    const bookDir = makeBook("render", "## Practice\n\n::: {.interview #napkin-deal}\n:::\n");
    const { interviews, failures } = await renderInterviews(bookDir, CONFIG, () => {});
    assert.deepEqual(interviews.map(({ id }) => id), ["napkin-deal"]);
    assert.equal(interviews[0].body.title, "The napkin deal");
    assert.equal(interviews[0].body.book_title, "Contracts");
    assert.equal(interviews[0].body.chapter_url, "https://availabooks.org/blaw/1");
    assert.match(interviews[0].body.html, /^<div id="napkin-deal" class="[^"]*interview/);
    assert.deepEqual(failures.map(({ id }) => id), ["broken"]);
  });
});

describe("ci-build --interviews --report", () => {
  it("writes the rendered interviews and lists warnings in the report", () => {
    const bookDir = makeBook("ok", "## Practice\n\n::: {.interview #napkin-deal}\n:::\n");
    const result = ciBuild(bookDir);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.interviews.map(({ id }) => id), ["napkin-deal"]);
    assert.ok(result.report.problems.some((line) => /^interviews\/broken\.md: warning \[interview\]/.test(line)));
  });

  it("reports check errors first when the book can't be built", () => {
    const bookDir = makeBook("broken", "# A stray H1\n\nSee [@fig:missing].\n");
    const result = ciBuild(bookDir);
    assert.notEqual(result.status, 0);
    assert.equal(result.interviews, null);
    const { problems } = result.report;
    assert.ok(problems.length >= 2, JSON.stringify(problems));
    assert.match(problems[0], /^chapters\/01-formation\.md(:\d+)?: error /);
    assert.ok(problems.some((line) => /nothing was built/.test(line)));
    const firstWarning = problems.findIndex((line) => / warning /.test(line));
    const lastError = problems.findLastIndex((line) => / error |nothing was built/.test(line));
    assert.ok(firstWarning === -1 || firstWarning > lastError);
  });
});

describe("ci-build --audio", () => {
  const { clipIdsInHtml } = require("../../author/core/audioHost.js");

  /** A narrated book in <root>/<name>/books/blaw, built into <root>/<name>/<out>. */
  function narratedBook(name) {
    const bookDir = path.join(root, name, "books", "blaw");
    fs.mkdirSync(path.join(bookDir, "chapters"), { recursive: true });
    fs.writeFileSync(path.join(bookDir, "config.json"), JSON.stringify({ ...CONFIG, audioEnabled: true }));
    fs.writeFileSync(path.join(bookDir, "chapters", "01-formation.md"), "## Offer\n\nAn offer invites acceptance.\n\nAcceptance makes a contract.\n");
    return bookDir;
  }

  function build(bookDir, out, ...flags) {
    const dir = path.dirname(path.dirname(bookDir));
    return spawnSync(process.execPath, [CLI, "ci-build", "--book", bookDir, "--out", path.join(dir, out), ...flags], {
      encoding: "utf8",
      env: { ...process.env, AVAILABOOKS_CONFIG_DIR: path.join(dir, "config") },
    });
  }

  it("with pages, copies the book's clips from the clip cache into the site", () => {
    const bookDir = narratedBook("pages");
    const dir = path.dirname(path.dirname(bookDir));
    const first = build(bookDir, "r2-site", "--audio", "r2");
    assert.equal(first.status, 0, first.stderr);
    const page = fs.readFileSync(path.join(dir, "r2-site", "1.html"), "utf8");
    const ids = [...clipIdsInHtml(page)];
    assert.ok(ids.length > 0, "the chapter names clips");
    assert.equal(fs.existsSync(path.join(dir, "r2-site", "audio")), false);
    assert.doesNotMatch(page, /availabooks-clip-base/);

    // the beta workflow checks the audio branch out here
    const cache = path.join(dir, "local", "audio-cache", "blaw");
    fs.mkdirSync(cache, { recursive: true });
    for (const id of ids) fs.writeFileSync(path.join(cache, `${id}.mp3`), `clip ${id}`);
    fs.writeFileSync(path.join(cache, "clips.json"), "{}");

    const second = build(bookDir, "pages-site", "--audio", "pages");
    assert.equal(second.status, 0, second.stderr);
    const site = path.join(dir, "pages-site");
    assert.deepEqual(fs.readdirSync(path.join(site, "audio")).sort(), ids.map((id) => `${id}.mp3`).sort());
    assert.match(fs.readFileSync(path.join(site, "1.html"), "utf8"), /<meta name="availabooks-clip-base" content="audio\/">/);
  });

  it("with --beta, marks every page as the beta", () => {
    const bookDir = narratedBook("beta");
    const dir = path.dirname(path.dirname(bookDir));
    const result = build(bookDir, "beta-site", "--audio", "r2", "--beta");
    assert.equal(result.status, 0, result.stderr);
    for (const name of ["index.html", "1.html"]) {
      assert.match(fs.readFileSync(path.join(dir, "beta-site", name), "utf8"), /class="beta-note"/, name);
    }
  });

  it("refuses any other host", () => {
    const result = build(narratedBook("bad"), "site", "--audio", "s3");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /--audio must be "pages" or "r2"/);
  });
});
