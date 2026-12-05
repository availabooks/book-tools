// A book's narration clips live in its repository's `audio` branch: flat
// <id>.mp3 files plus clips.json ({ id: { bytes, ms, added } }). Builds and the
// narration tools work on a checkout of that branch at
// local/audio-cache/<book> (audioHost.js clipCacheDirFor), the folder builds
// already read clips from. Recording a clip only writes it there; `push`
// commits and pushes what's new, which `availabooks publish` and
// `availabooks audio push` do. github.com/availabooks/site copies the branch
// to R2 for availabooks.org, and a book's beta serves it from GitHub Pages.

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const { clipCacheDirFor } = require("./audioHost");

const BRANCH = "audio";
const CLIPS_FILE = "clips.json";
const PUSH_TRIES = 3;

function git(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (result.error) throw result.error;
  return { ok: result.status === 0, out: (result.stdout || "").trim(), err: (result.stderr || "").trim() };
}

function mustGit(cwd, args) {
  const result = git(cwd, args);
  if (!result.ok) throw new Error(`git ${args[0]} failed: ${result.err || result.out}`);
  return result.out;
}

/** The book repository's origin URL, or null for a book with no remote. */
function originUrlFor(bookDir) {
  const result = git(bookDir, ["remote", "get-url", "origin"]);
  return result.ok && result.out ? result.out : null;
}

function isAudioCheckout(dir) {
  if (!fs.existsSync(path.join(dir, ".git"))) return false;
  // symbolic-ref also answers for a branch with no commits yet
  const branch = git(dir, ["symbolic-ref", "--short", "HEAD"]);
  return branch.ok && branch.out === BRANCH;
}

function readClips(dir) {
  const file = path.join(dir, CLIPS_FILE);
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch (error) {
    return {};
  }
}

function writeClips(dir, clips) {
  const sorted = Object.fromEntries(Object.keys(clips).sort().map((id) => [id, clips[id]]));
  fs.writeFileSync(path.join(dir, CLIPS_FILE), `${JSON.stringify(sorted, null, 1)}\n`, "utf8");
}

/**
 * Makes dir a checkout of the book's audio branch, up to date with the
 * remote when it can be reached. A plain folder of cached clips from before
 * (or a book whose repo has no audio branch yet) becomes a new branch, keeping
 * its clips. A book with no remote just keeps a plain folder.
 * @param {string} bookDir
 * @param {(text: string) => void} [log]
 * @returns {string} The checkout's folder.
 */
function syncAudioCheckout(bookDir, log = () => {}) {
  const dir = clipCacheDirFor(bookDir);
  const origin = originUrlFor(bookDir);
  if (isAudioCheckout(dir)) {
    if (origin && git(dir, ["ls-remote", "--exit-code", "--heads", "origin", BRANCH]).ok) {
      const pulled = git(dir, ["pull", "--quiet", "--rebase", "origin", BRANCH]);
      if (!pulled.ok) log(`  Audio: couldn't update the audio branch (${pulled.err.split("\n")[0]}); using the clips on this computer.`);
    }
    return dir;
  }
  if (!origin) {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  // Keep whatever is already cached here, then check the branch out in its place.
  const previous = fs.existsSync(dir) ? `${dir}.before-checkout` : null;
  if (previous) {
    fs.rmSync(previous, { recursive: true, force: true });
    fs.renameSync(dir, previous);
  }
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const remoteHasBranch = git(path.dirname(dir), ["ls-remote", "--exit-code", "--heads", origin, BRANCH]).ok;
  if (remoteHasBranch) {
    log("  Audio: checking out the book's audio branch...");
    mustGit(path.dirname(dir), ["clone", "--quiet", "--single-branch", "--branch", BRANCH, origin, dir]);
  } else {
    fs.mkdirSync(dir, { recursive: true });
    mustGit(dir, ["init", "--quiet", "-b", BRANCH]);
    mustGit(dir, ["remote", "add", "origin", origin]);
  }
  if (previous) {
    const clips = readClips(dir);
    for (const name of fs.readdirSync(previous)) {
      if (!name.endsWith(".mp3") || fs.existsSync(path.join(dir, name))) continue;
      fs.copyFileSync(path.join(previous, name), path.join(dir, name));
      const id = name.slice(0, -".mp3".length);
      clips[id] = clips[id] || { bytes: fs.statSync(path.join(dir, name)).size, added: today() };
    }
    writeClips(dir, clips);
    fs.rmSync(previous, { recursive: true, force: true });
  }
  return dir;
}

/**
 * Makes clips.json list exactly the clips in the folder: a clip missing from
 * it is added (its size only), and an entry with no clip is dropped.
 * @returns {boolean} Whether it changed.
 */
function reconcileClips(dir) {
  const clips = readClips(dir);
  const files = new Set(fs.readdirSync(dir).filter((name) => name.endsWith(".mp3")).map((name) => name.slice(0, -".mp3".length)));
  let changed = false;
  for (const id of files) {
    if (!clips[id]) {
      clips[id] = { bytes: fs.statSync(path.join(dir, `${id}.mp3`)).size, added: today() };
      changed = true;
    }
  }
  for (const id of Object.keys(clips)) {
    if (!files.has(id)) {
      delete clips[id];
      changed = true;
    }
  }
  if (changed) writeClips(dir, clips);
  return changed;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Writes one clip into a clip folder and records it in clips.json. No git:
 * builds use this (they may run in CI); the next push commits it.
 * @param {string} dir - The clip folder (clipCacheDirFor).
 * @param {string} id
 * @param {Buffer} audio
 * @param {number | null} [ms]
 */
function saveClipFile(dir, id, audio, ms = null) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.mp3`);
  fs.writeFileSync(`${file}.part`, audio);
  fs.renameSync(`${file}.part`, file);
  const clips = readClips(dir);
  clips[id] = { bytes: audio.length, ...(ms ? { ms } : {}), added: today() };
  writeClips(dir, clips);
}

/**
 * The book's clips, for the narration tools: what's recorded, and saving or
 * removing one (in the checkout only; see pushAudio).
 * @param {string} bookDir
 * @param {(text: string) => void} [log]
 */
function clipStoreFor(bookDir, log) {
  const dir = syncAudioCheckout(bookDir, log);
  const file = (id) => path.join(dir, `${id}.mp3`);
  return {
    dir,
    has: (id) => fs.existsSync(file(id)),
    bytes: (id) => (fs.existsSync(file(id)) ? fs.statSync(file(id)).size : 0),
    /**
     * @param {string} id
     * @param {Buffer} audio
     * @param {number | null} [ms]
     */
    save: (id, audio, ms = null) => saveClipFile(dir, id, audio, ms),
    remove(id) {
      fs.rmSync(file(id), { force: true });
      const clips = readClips(dir);
      delete clips[id];
      writeClips(dir, clips);
    },
  };
}

/**
 * Commits the clips recorded or removed since the last push and pushes the
 * audio branch. Someone else's push in between is rebased on, never
 * overwritten.
 * @param {string} bookDir
 * @param {(text: string) => void} [log]
 * @returns {{ pushed: boolean, changed: number, reason?: string }}
 */
function pushAudio(bookDir, log = () => {}) {
  // A folder of clips a build recorded becomes the branch checkout first, keeping them.
  const dir = syncAudioCheckout(bookDir, log);
  if (!isAudioCheckout(dir)) return { pushed: false, changed: 0, reason: "the book has no git remote" };
  mustGit(dir, ["add", "-A"]);
  const changed = git(dir, ["diff", "--cached", "--name-only"]).out.split("\n").filter((name) => name.endsWith(".mp3")).length;
  const staged = git(dir, ["diff", "--cached", "--quiet"]);
  if (!staged.ok) {
    mustGit(dir, ["commit", "--quiet", "-m", `Narration: ${changed} clip(s) recorded or removed`]);
  }
  const ahead = git(dir, ["rev-list", "--count", `origin/${BRANCH}..HEAD`]);
  const neverPushed = !ahead.ok;
  if (!neverPushed && ahead.out === "0") return { pushed: false, changed: 0 };
  if (!git(dir, ["rev-parse", "--verify", "HEAD"]).ok) return { pushed: false, changed: 0 };

  for (let attempt = 1; attempt <= PUSH_TRIES; attempt++) {
    const pushed = git(dir, ["push", "--quiet", "-u", "origin", BRANCH]);
    if (pushed.ok) {
      log(`  Audio: pushed the audio branch (${changed} clip file(s) changed).`);
      return { pushed: true, changed };
    }
    if (attempt === PUSH_TRIES) {
      return { pushed: false, changed, reason: pushed.err.split("\n")[0] };
    }
    // Someone else pushed clips first: put ours on top of theirs and try again.
    // Clip files never clash (an id is its content); only clips.json can, so
    // ours wins there and the list is then rebuilt from the files present.
    const rebased = git(dir, ["pull", "--quiet", "--rebase", "-X", "theirs", "origin", BRANCH]);
    if (!rebased.ok) {
      git(dir, ["rebase", "--abort"]);
      return { pushed: false, changed, reason: rebased.err.split("\n")[0] };
    }
    if (reconcileClips(dir)) {
      mustGit(dir, ["add", CLIPS_FILE]);
      mustGit(dir, ["commit", "--quiet", "-m", "Narration: clips.json matches the clips"]);
    }
  }
  return { pushed: false, changed };
}

/**
 * The book's clips on this computer, read without the network: how many the
 * audio branch checkout holds, and how many changes wait to be pushed
 * (clips recorded or removed since the last push).
 * @param {string} bookDir - Absolute path to the book folder.
 * @returns {{ checkedOut: boolean, clips: number, waiting: number }}
 */
function localAudioState(bookDir) {
  const dir = clipCacheDirFor(bookDir);
  if (!fs.existsSync(dir)) return { checkedOut: false, clips: 0, waiting: 0 };
  const clips = fs.readdirSync(dir).filter((name) => name.endsWith(".mp3")).length;
  if (!isAudioCheckout(dir)) return { checkedOut: false, clips, waiting: clips };
  const isClip = (line) => /\.mp3"?$/.test(line);
  const status = git(dir, ["status", "--porcelain", "--untracked-files=all"]);
  let waiting = status.ok ? status.out.split("\n").filter(isClip).length : 0;
  // Committed here but not pushed (a push that failed).
  const ahead = git(dir, ["diff", "--name-only", `origin/${BRANCH}`, "HEAD"]);
  if (ahead.ok) waiting += ahead.out.split("\n").filter(isClip).length;
  return { checkedOut: true, clips, waiting };
}

module.exports = { BRANCH, syncAudioCheckout, clipStoreFor, pushAudio, saveClipFile, localAudioState };
