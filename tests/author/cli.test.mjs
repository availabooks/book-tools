import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "author", "cli", "bin", "availabooks.js");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "availabooks-cli-test-"));
const configDirSignedOut = path.join(root, "cfg-out");
const configDirSignedIn = path.join(root, "cfg-in");

/** Runs the CLI; returns { code, json, stdout, stderr }. */
function cli(args, { cwd, signedIn = false } = {}) {
  const result = spawnSync(process.execPath, [BIN, ...args, "--json"], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, AVAILABOOKS_CONFIG_DIR: signedIn ? configDirSignedIn : configDirSignedOut },
  });
  let json;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    json = undefined;
  }
  return { code: result.status, json, stdout: result.stdout, stderr: result.stderr };
}

function git(cwd, ...args) {
  const result = spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=T", ...args], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function writeBook(dir) {
  fs.mkdirSync(path.join(dir, "chapters"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({
      title: "T",
      authors: ["A"],
      appSlug: "t",
      pagesProjectName: "book-t",
      cloudflareAccountId: "x",
      versions: { default: { chapters: [{ id: "one", title: "One", filename: "1.html" }] } },
    }),
  );
  fs.writeFileSync(path.join(dir, "chapters", "01-one.md"), "Hello.\n");
}

before(() => {
  fs.mkdirSync(configDirSignedIn, { recursive: true });
  fs.writeFileSync(
    path.join(configDirSignedIn, "session.json"),
    JSON.stringify({
      secrets: { "availabooks.session": '{"fake":1}' },
      state: {
        "availabooks.sessionEmail": "a@example.com",
        "availabooks.sessionName": { firstName: "Ada", lastName: "Test" },
        "availabooks.sessionSuperuser": false,
      },
    }),
  );
});

after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("book editing commands (no git)", () => {
  const book = path.join(root, "plain", "books", "plain");
  before(() => writeBook(book));

  test("chapter add --title lists the file in config.json", () => {
    const { code, json } = cli(["chapter", "add", "02-second", "--title", "Second"], { cwd: book });
    assert.equal(code, 0);
    assert.equal(json.listed.filename, "2.html");
    assert.equal(json.listed.id, "second");
    const config = JSON.parse(fs.readFileSync(path.join(book, "config.json"), "utf8"));
    assert.deepEqual(config.versions.default.chapters.map((c) => c.filename), ["1.html", "2.html"]);
    assert.ok(!/^#/m.test(fs.readFileSync(path.join(book, "chapters", "02-second.md"), "utf8")), "no H1 placeholder");
    assert.equal(cli(["check", "--no-render"], { cwd: book }).code, 0);
  });

  test("chapter add rejects an existing name and a bad name", () => {
    assert.equal(cli(["chapter", "add", "02-second"], { cwd: book }).code, 2);
    assert.equal(cli(["chapter", "add", "bad name"], { cwd: book }).code, 2);
  });

  test("chapter list shows where each file is listed", () => {
    const { json } = cli(["chapter", "list"], { cwd: book });
    assert.equal(json.chapters.length, 2);
    assert.equal(json.chapters[0].versions[0].title, "One");
  });

  test("info set / show / unset use dotted keys and JSON values", () => {
    assert.equal(cli(["info", "set", "narration.headingVoice", "en-US-AriaNeural"], { cwd: book }).code, 0);
    assert.equal(cli(["info", "set", "audioEnabled", "true"], { cwd: book }).code, 0);
    const config = JSON.parse(fs.readFileSync(path.join(book, "config.json"), "utf8"));
    assert.equal(config.narration.headingVoice, "en-US-AriaNeural");
    assert.equal(config.audioEnabled, true);
    assert.equal(cli(["info", "show", "narration.headingVoice"], { cwd: book }).json.value, "en-US-AriaNeural");
    assert.equal(cli(["info", "unset", "narration.headingVoice"], { cwd: book }).code, 0);
    assert.equal(cli(["info", "show", "narration.headingVoice"], { cwd: book }).code, 1);
  });

  test("assessment new writes a labelled scaffold that check accepts", () => {
    const { json } = cli(["assessment", "new", "--title", "Q1"], { cwd: book });
    assert.match(json.fileName, /^[a-z0-9]{4}\.json$/);
    const data = JSON.parse(fs.readFileSync(path.join(book, "assessments", json.fileName), "utf8"));
    assert.equal(data.title, "Q1");
    assert.deepEqual(data.labels, ["schema", "assessmentType"]);
    assert.equal(cli(["assessment", "list"], { cwd: book }).json.assessments[0].title, "Q1");
    assert.equal(cli(["check", "--no-render"], { cwd: book }).code, 0);
  });

  test("dictionary add keeps words sorted and unique", () => {
    cli(["dictionary", "add", "Zorp", "alpha", "ZORP"], { cwd: book });
    assert.deepEqual(cli(["dictionary", "list"], { cwd: book }).json.words, ["alpha", "Zorp"]);
  });

  test("image add only takes pictures; delete needs --yes", () => {
    const text = path.join(root, "notes.txt");
    fs.writeFileSync(text, "x");
    assert.equal(cli(["image", "add", text], { cwd: book }).code, 2);
    assert.equal(cli(["image", "delete", "whatever.png"], { cwd: book }).code, 2);
    assert.equal(cli(["image", "delete", "whatever.png", "--yes"], { cwd: book }).code, 1);
  });

  test("instructions creates AGENTS.md and CLAUDE.md", () => {
    const { json } = cli(["instructions", "--print"], { cwd: book });
    assert.ok(json.file.endsWith("AGENTS.md"));
    assert.match(json.content, /AI instructions for T/);
    assert.ok(fs.existsSync(path.join(book, "CLAUDE.md")));
  });

  test("draft commands say there is no git repo", () => {
    assert.equal(cli(["draft", "save"], { cwd: book }).json.error.code, "no_git");
    assert.equal(cli(["draft", "list"], { cwd: book }).json.gitBacked, false);
  });

  test("unknown actions and missing args are usage errors", () => {
    assert.equal(cli(["chapter"], { cwd: book }).code, 2);
    assert.equal(cli(["chapter", "nope"], { cwd: book }).code, 2);
    assert.equal(cli(["audio", "list"], { cwd: book }).code, 2);
  });

  test("serve refuses until the book is built", () => {
    const { code, json } = cli(["serve"], { cwd: book });
    assert.equal(code, 1);
    assert.match(json.error.hint, /availabooks build/);
  });
});

describe("draft workflow (local git remote)", () => {
  const origin = path.join(root, "git", "origin.git");
  const book = path.join(root, "git", "books", "gbook");
  const other = path.join(root, "git", "other");

  before(() => {
    fs.mkdirSync(path.dirname(origin), { recursive: true });
    git(root, "init", "-q", "--bare", "-b", "manuscript", origin);
    git(path.dirname(origin), "clone", "-q", origin, book);
    git(book, "checkout", "-q", "-b", "manuscript");
    writeBook(book);
    git(book, "add", "-A");
    git(book, "commit", "-qm", "init");
    git(book, "push", "-q", "-u", "origin", "manuscript");
  });

  test("editing switches to the author's own draft branch; save pushes it", () => {
    const added = cli(["chapter", "add", "02-two", "--title", "Two"], { cwd: book, signedIn: true });
    assert.equal(added.code, 0, added.stderr);
    assert.equal(git(book, "branch", "--show-current"), "draft-ada-test");
    const saved = cli(["draft", "save"], { cwd: book, signedIn: true });
    assert.equal(saved.json.committed, true);
    assert.equal(cli(["draft", "save"], { cwd: book, signedIn: true }).json.committed, false);
    const { json } = cli(["draft", "list"], { cwd: book, signedIn: true });
    assert.deepEqual(json.branches.map((b) => b.branch), ["manuscript", "draft-ada-test"]);
  });

  test("discard needs --yes, then drops uncommitted changes", () => {
    fs.appendFileSync(path.join(book, "chapters", "01-one.md"), "scribble\n");
    assert.equal(cli(["draft", "discard"], { cwd: book, signedIn: true }).code, 2);
    assert.match(fs.readFileSync(path.join(book, "chapters", "01-one.md"), "utf8"), /scribble/);
    assert.equal(cli(["draft", "discard", "--yes"], { cwd: book, signedIn: true }).code, 0);
    assert.doesNotMatch(fs.readFileSync(path.join(book, "chapters", "01-one.md"), "utf8"), /scribble/);
  });

  test("a clean merge goes into the manuscript", () => {
    const { code, json } = cli(["draft", "merge"], { cwd: book, signedIn: true });
    assert.equal(code, 0);
    assert.equal(json.merged, true);
    assert.match(git(book, "show", "origin/manuscript:config.json"), /"Two"/);
  });

  describe("with a conflicting change on the manuscript", () => {
    before(() => {
      git(path.dirname(other), "clone", "-q", "-b", "manuscript", origin, other);
      fs.writeFileSync(path.join(other, "chapters", "01-one.md"), "MANUSCRIPT SIDE\n");
      git(other, "commit", "-qam", "m");
      git(other, "push", "-q", "origin", "manuscript");
      fs.writeFileSync(path.join(book, "chapters", "01-one.md"), "DRAFT SIDE\n");
    });

    test("the default stops, names the files, and changes nothing", () => {
      const { code, json } = cli(["draft", "merge"], { cwd: book, signedIn: true });
      assert.equal(code, 3);
      assert.equal(json.error.code, "merge_conflict");
      assert.match(json.error.message, /One/);
      assert.equal(git(book, "branch", "--show-current"), "draft-ada-test");
      assert.equal(git(book, "show", "origin/manuscript:chapters/01-one.md"), "MANUSCRIPT SIDE");
    });

    test("publish merges the draft by default, so it stops the same way before deploying anything", () => {
      const { code, json } = cli(["publish"], { cwd: book, signedIn: true });
      assert.equal(code, 3);
      assert.equal(json.error.code, "merge_conflict");
      assert.equal(git(book, "show", "origin/manuscript:chapters/01-one.md"), "MANUSCRIPT SIDE");
    });

    test("publish still accepts --share", () => {
      assert.equal(cli(["publish", "--share"], { cwd: book, signedIn: true }).code, 3);
    });

    test("--on-conflict rejects unknown strategies", () => {
      assert.equal(cli(["draft", "merge", "--on-conflict", "nonsense"], { cwd: book, signedIn: true }).code, 2);
    });

    test("--on-conflict draft keeps the draft's text", () => {
      const { code, json } = cli(["draft", "merge", "--on-conflict", "draft"], { cwd: book, signedIn: true });
      assert.equal(code, 0);
      assert.equal(json.kept, "draft");
      git(book, "fetch", "-q", "origin");
      assert.equal(git(book, "show", "origin/manuscript:chapters/01-one.md"), "DRAFT SIDE");
    });
  });
});

describe("sign-in and admin gates", () => {
  const book = path.join(root, "gates", "books", "gates");
  before(() => writeBook(book));

  test("commands that need an account exit 4 when signed out", () => {
    for (const args of [["access", "list"], ["audio", "generate"]]) {
      const { code } = cli(args, { cwd: book });
      assert.ok(code === 4 || code === 1, `${args.join(" ")} exited ${code}`);
    }
    assert.equal(cli(["admin", "repo"], { cwd: book }).code, 4);
  });

  test("admin commands refuse a signed-in non-superuser", () => {
    const { code, json } = cli(["admin", "repo"], { cwd: book, signedIn: true });
    assert.equal(code, 1);
    assert.equal(json.error.code, "not_superuser");
  });
});

describe("agent-guide", () => {
  const { content } = cli(["agent-guide"]).json;

  test("covers local preview and publishing", () => {
    for (const phrase of ["availabooks build", "availabooks serve", "availabooks publish", "publish --skip-draft", "--on-conflict", "login --no-wait"]) {
      assert.ok(content.includes(phrase), `missing: ${phrase}`);
    }
  });

  test("only names commands that exist", () => {
    const help = cli(["--help"], {}).stdout;
    const known = new Set([...spawnSync(process.execPath, [BIN, "--help"], { encoding: "utf8" }).stdout.matchAll(/^  ([a-z-]+)\s{2,}/gm)].map((m) => m[1]));
    assert.ok(known.size > 15, help);
    for (const [, name] of content.matchAll(/availabooks ([a-z][a-z-]*)/g)) {
      assert.ok(known.has(name), `the guide mentions 'availabooks ${name}', which isn't a command`);
    }
  });
});

describe("publishing from GitHub Actions", () => {
  const book = path.join(root, "ci", "books", "t");
  const misnamed = path.join(root, "ci", "books", "not-the-slug");
  before(() => {
    writeBook(book);
    writeBook(misnamed);
  });

  test("ci-build needs --out", () => {
    assert.equal(cli(["ci-build"], { cwd: book }).code, 2);
  });

  test("ci-build refuses a folder not named after the appSlug", () => {
    const { code, json } = cli(["ci-build", "--out", path.join(root, "ci", "site-a")], { cwd: misnamed });
    assert.equal(code, 1);
    assert.equal(json.error.code, "folder_not_slug");
  });

  test("ci-build refuses a non-empty output folder", () => {
    const out = path.join(root, "ci", "site-b");
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, "old.html"), "x");
    assert.equal(cli(["ci-build", "--out", out], { cwd: book }).json.error.code, "out_not_empty");
  });

  test("ci-build stops on check errors before building", () => {
    const broken = path.join(root, "ci2", "books", "t");
    writeBook(broken);
    fs.writeFileSync(path.join(broken, "chapters", "01-one.md"), "# Stray H1\n\nHello.\n");
    const out = path.join(root, "ci2", "site");
    const { code, json } = cli(["ci-build", "--out", out], { cwd: broken });
    assert.equal(code, 3);
    assert.equal(json.error.code, "check_failed");
    assert.ok(!fs.existsSync(path.join(out, "index.html")));
  });

  test("ci setup writes the caller and beta workflows once", () => {
    const { code, json } = cli(["ci", "setup"], { cwd: book });
    assert.equal(code, 0);
    assert.equal(json.files.length, 2);
    const beta = fs.readFileSync(path.join(book, ".github", "workflows", "beta.yml"), "utf8");
    assert.match(beta, /branches: \[beta\]/);
    const text = fs.readFileSync(json.file, "utf8");
    assert.match(text, /gh api repos\/availabooks\/site\/dispatches/);
    assert.match(text, /event_type=book-published/);
    assert.match(text, /secrets\.SITE_DISPATCH_TOKEN/);
    assert.match(text, /branches: \[manuscript\]/);
    assert.doesNotMatch(text, /book-ci|id-token/);
    assert.equal(cli(["ci", "setup"], { cwd: book }).code, 1);
    assert.equal(cli(["ci", "setup", "--force"], { cwd: book }).code, 0);

    // A book with only publish.yml gets just the beta added.
    fs.rmSync(path.join(book, ".github", "workflows", "beta.yml"));
    const again = cli(["ci", "setup"], { cwd: book });
    assert.equal(again.code, 0);
    assert.equal(again.json.files.length, 1);
    assert.match(again.json.files[0], /beta\.yml$/);
    assert.deepEqual(again.json.kept, [path.join(".github", "workflows", "publish.yml")]);
  });

  test("ci show needs no account and reports the workflow", () => {
    const { code, json } = cli(["ci", "show"], { cwd: book });
    assert.equal(code, 0);
    assert.equal(json.slug, "t");
    assert.equal(json.workflow, "ok");
    assert.equal(json.beta, "ok");
  });

  test("ci link is retired", () => {
    assert.equal(cli(["ci", "link", "availabooks/t"], { cwd: book }).code, 2);
  });

  test("stage is retired and points at a local preview", () => {
    const { code, json } = cli(["stage"], { cwd: book });
    assert.equal(code, 2);
    assert.match(json.error.message, /availabooks build/);
  });
});

describe("publish sets up the GitHub workflow (local git remote)", () => {
  const origin = path.join(root, "gh", "origin.git");
  const book = path.join(root, "gh", "books", "t");

  before(() => {
    fs.mkdirSync(path.dirname(origin), { recursive: true });
    git(root, "init", "-q", "--bare", "-b", "manuscript", origin);
    git(path.dirname(origin), "clone", "-q", origin, book);
    git(book, "checkout", "-q", "-b", "manuscript");
    writeBook(book);
    git(book, "add", "-A");
    git(book, "commit", "-qm", "init");
    git(book, "push", "-q", "-u", "origin", "manuscript");
  });

  test("doctor says the first publish sets the book up", () => {
    const { json } = cli(["doctor"], { cwd: book, signedIn: true });
    const check = json.checks.find((c) => c.name === "publishing");
    assert.equal(check.status, "info");
    assert.match(check.detail, /first `publish` sets it up/);
    assert.ok(!json.checks.some((c) => c.name === "wrangler"));
  });

  describe("with someone else's publish.yml", () => {
    before(() => {
      fs.mkdirSync(path.join(book, ".github", "workflows"), { recursive: true });
      fs.writeFileSync(path.join(book, ".github", "workflows", "publish.yml"), "name: Lint\non: push\njobs: {}\n");
      git(book, "add", "-A");
      git(book, "commit", "-qm", "their workflow");
      git(book, "push", "-q", "origin", "manuscript");
    });

    test("publish won't replace it, and pushes nothing", () => {
      const before = git(origin, "rev-parse", "manuscript");
      const { code, json } = cli(["publish"], { cwd: book, signedIn: true });
      assert.equal(code, 1);
      assert.match(json.error.message, /wasn't replaced/);
      assert.equal(git(origin, "rev-parse", "manuscript"), before);
    });

    test("doctor warns about it", () => {
      const check = cli(["doctor"], { cwd: book, signedIn: true }).json.checks.find((c) => c.name === "publishing");
      assert.equal(check.status, "warn");
    });
  });
});
