const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const cheerio = require("cheerio");


// Fully automated chapter narration: reads a published (or locally served)
// chapter's #audio-manifest (see html.js's injectChapterAudio/paragraphHashId), voices
// each narratable element with the edge-tts CLI, and PUTs each clip to the
// same /audio/<slug>/<id>.mp3 endpoint the Chrome narration extension
// (tools/narration-extension) uploads to. Working from a deployed page — not
// a local build — guarantees every clip's id matches what readers' players
// actually request. Ids are content hashes in one flat per-book namespace,
// so clips made from a local build of the manuscript are picked up as-is on publish.

const PUBLIC_SITE_ORIGIN = "https://availabooks.org";
const APP_ORIGIN = "https://app.availabooks.org";
// Where readers' players load clips: R2, a copy of each book repo's audio
// branch (github.com/availabooks/site scripts/audio.mjs).
const CLIP_ORIGIN = "https://audio.availabooks.org";

const MANIFEST_PATTERN_ID = "audio-manifest";
const AUDIO_SRC_PATTERN = /^\/audio\/([^/]+)\/[^/]+\.mp3$/;

// Waits before each retry of a failed clip. The free edge-tts endpoint
// intermittently answers with no audio (NoAudioReceived) or drops the
// connection. A short clip can fail three times in a row and then succeed,
// so a two-retry budget drops lines out of a long lesson.
const RETRY_DELAYS_MS = [3000, 8000, 20000, 40000];

// ---------------------------------------------------------------------------
// Narration text — a cheerio port of tools/narration-extension/content/
// extract.js's narrationTextFor/collectParagraphs. Keep the two in sync: a
// change to what one reads aloud should be made in both.
// ---------------------------------------------------------------------------

// Literal copies of css.css's ::before callout labels (never real DOM text).
const CALLOUT_LABELS = {
  note: "Note: ",
  tip: "Tip: ",
  term: "Term: ",
  caution: "Caution: ",
  review: "Review: ",
};

// css.css's `.objectives::before` lead-in, plus a trailing space.
const OBJECTIVES_LABEL = "After completing this lesson, the successful student will be able to: ";

const PARAGRAPH_TAGS = new Set(["p", "li", "h1", "h2", "h3", "h4", "h5", "h6"]);
const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);

// Elements read by the book's "heading" voice: every heading (including the
// chapter's own H1 title), the note/tip/term/caution/review callouts, and the
// .learning objectives box. Unlike extract.js's isCalloutElement, figures
// stay with the body voice.
const HEADING_VOICE_CLASSES = new Set([...Object.keys(CALLOUT_LABELS), "learning"]);

/**
 * Collects one narration-paragraph string per block-level element (or bare
 * text run) under `node`, in document order.
 * @param {import("cheerio").CheerioAPI} $
 * @param {any} node - A domhandler node.
 * @param {string[]} out
 */
function collectParagraphs($, node, out) {
  if (node.type === "text") {
    const text = node.data.trim();
    if (text) out.push(text);
    return;
  }
  if (node.type !== "tag") {
    return;
  }
  // A long paragraph narrated in parts: each part is one run of text.
  if (PARAGRAPH_TAGS.has(node.name) || $(node).hasClass("audio-chunk")) {
    const text = $(node).text().replace(/\s+/g, " ").trim();
    if (text) out.push(text);
    return;
  }
  for (const child of node.children || []) {
    collectParagraphs($, child, out);
  }
}

/**
 * An element's narration text — footnote markers removed, the section number
 * split out of a heading, CSS-only labels reinserted, and each underlying
 * block joined with a paragraph break. Mutates a clone, never `el` itself.
 * @param {import("cheerio").CheerioAPI} $
 * @param {any} el
 */
function narrationTextFor($, el) {
  const clone = $(el).clone();
  clone.find(".footnote-ref").remove();

  const paragraphs = [];
  const sectionNumberEl = clone.find(".header-section-number").first();
  if (sectionNumberEl.length) {
    const numberText = sectionNumberEl.text().trim();
    sectionNumberEl.remove();
    if (numberText) {
      paragraphs.push(numberText);
    }
  }

  for (const [className, label] of Object.entries(CALLOUT_LABELS)) {
    if (clone.hasClass(className)) {
      const firstParagraph = clone.find("blockquote p:first-child").first();
      if (firstParagraph.length) {
        firstParagraph.prepend(label);
      }
    }
  }

  const objectivesEl = clone.find(".objectives").first();
  if (objectivesEl.length) {
    objectivesEl.prepend(OBJECTIVES_LABEL);
  }

  collectParagraphs($, clone.get(0), paragraphs);
  return paragraphs.length > 0 ? paragraphs.join("\n\n") : clone.text().trim().replace(/\s+/g, " ");
}

/**
 * Which of the book's two voices reads `el`: "heading" or "body".
 * @param {import("cheerio").CheerioAPI} $
 * @param {any} el
 */
function narrationRoleFor($, el) {
  if (HEADING_TAGS.has(el.name)) {
    return "heading";
  }
  for (const className of HEADING_VOICE_CLASSES) {
    if ($(el).hasClass(className)) {
      return "heading";
    }
  }
  return "body";
}

// ---------------------------------------------------------------------------
// Deployed site (published, or a local build being served)
// ---------------------------------------------------------------------------

/**
 * A deployed book's chapter list from its book.json.
 * @param {string} baseUrl - The site root, e.g. "https://availabooks.org/js" or a local
 *   "http://127.0.0.1:8080/js" (no trailing slash).
 * @returns {Promise<{ href: string, label: string, title: string }[]>}
 */
async function fetchSiteChapters(baseUrl) {
  const url = `${baseUrl}/book.json`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not load ${url} (HTTP ${response.status}).`);
  }
  const book = await response.json();
  const chapters = Array.isArray(book.chapters) ? book.chapters : [];
  if (chapters.length === 0) {
    throw new Error(`${url} lists no chapters.`);
  }
  return chapters.map((chapter) => ({
    href: chapter.href,
    label: chapter.label || chapter.href,
    title: chapter.text || chapter.href,
  }));
}

/**
 * Every narratable element of one deployed chapter, in manifest order.
 * `audioSlug` is the clip namespace taken from the manifest's own src paths
 * (the build uses the book folder name for it, which needn't match appSlug).
 * @param {string} baseUrl - See fetchSiteChapters.
 * @param {string} href - Chapter href from book.json, e.g. "1.html".
 * @returns {Promise<{ url: string, audioSlug: string | null, items: { id: string, text: string, role: "heading" | "body" }[] }>}
 */
async function fetchChapterItems(baseUrl, href) {
  const url = `${baseUrl}/${href}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not load ${url} (HTTP ${response.status}).`);
  }
  const $ = cheerio.load(await response.text());

  const manifestEl = $(`script#${MANIFEST_PATTERN_ID}`);
  if (!manifestEl.length) {
    return { url, audioSlug: null, items: [] };
  }
  let manifest;
  try {
    manifest = JSON.parse(manifestEl.text());
  } catch (error) {
    throw new Error(`${url} has an unparseable audio manifest: ${error.message}`);
  }
  if (!Array.isArray(manifest)) {
    return { url, audioSlug: null, items: [] };
  }

  const srcMatch = manifest.length ? AUDIO_SRC_PATTERN.exec(manifest[0].src || "") : null;
  const items = manifest.map(({ id }) => {
    const el = $(`[data-audio-id="${id}"]`).get(0);
    return {
      id,
      text: el ? narrationTextFor($, el) : "",
      role: el ? narrationRoleFor($, el) : "body",
    };
  });
  return { url, audioSlug: srcMatch ? srcMatch[1] : null, items };
}

/**
 * Whether a clip is published (unauthenticated HEAD on audio.availabooks.org).
 * @param {string} audioSlug
 * @param {string} id
 */
async function clipExists(audioSlug, id) {
  const response = await fetch(clipUrl(audioSlug, id), { method: "HEAD" });
  return response.ok;
}

/**
 * Public URL of one published clip.
 * @param {string} audioSlug
 * @param {string} id
 */
function clipUrl(audioSlug, id) {
  return `${CLIP_ORIGIN}/audio/${audioSlug}/${id}.mp3`;
}

// HEAD checks in flight at once when listing a chapter's clips.
const CLIP_CHECK_CONCURRENCY = 8;

/**
 * A deployed chapter's narratable elements, each flagged with whether its
 * clip is recorded: in the book's audio branch checkout (store) or published.
 * @param {string} baseUrl - See fetchSiteChapters.
 * @param {string} href - Chapter href from book.json.
 * @param {{ has: (id: string) => boolean }} [store] - The book's clips (audioBranch.clipStoreFor).
 * @returns {Promise<{ audioSlug: string | null, items: { id: string, text: string, role: "heading" | "body", exists: boolean }[] }>}
 */
async function listChapterClips(baseUrl, href, store) {
  const { audioSlug, items } = await fetchChapterItems(baseUrl, href);
  if (!audioSlug) {
    return { audioSlug, items: [] };
  }
  const flagged = items.map((item) => ({ ...item, exists: false }));
  let next = 0;
  async function worker() {
    while (next < flagged.length) {
      const item = flagged[next];
      next += 1;
      item.exists = (store && store.has(item.id)) || (await clipExists(audioSlug, item.id));
    }
  }
  await Promise.all(Array.from({ length: Math.min(CLIP_CHECK_CONCURRENCY, flagged.length) }, worker));
  return { audioSlug, items: flagged };
}

// ---------------------------------------------------------------------------
// edge-tts CLI
// ---------------------------------------------------------------------------

// Tried in order; the first that answers `--help` is cached. pip doesn't
// always put its Scripts folder on PATH, hence the `-m` fallbacks.
const EDGE_TTS_CANDIDATES = [
  { command: "edge-tts", prefix: [] },
  { command: "python", prefix: ["-m", "edge_tts"] },
  { command: "py", prefix: ["-m", "edge_tts"] },
  { command: "python3", prefix: ["-m", "edge_tts"] },
];

let edgeTtsCommand;

/**
 * Runs one process to completion, collecting stdout/stderr.
 * @param {string} command
 * @param {string[]} args
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
function runProcess(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    const stdoutChunks = [];
    const stderrChunks = [];
    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

/**
 * The working edge-tts invocation, throwing a friendly install hint when
 * none is found. Cached after the first success.
 * @returns {Promise<{ command: string, prefix: string[] }>}
 */
async function resolveEdgeTts() {
  if (edgeTtsCommand) {
    return edgeTtsCommand;
  }
  for (const candidate of EDGE_TTS_CANDIDATES) {
    try {
      const result = await runProcess(candidate.command, [...candidate.prefix, "--help"]);
      if (result.code === 0) {
        edgeTtsCommand = candidate;
        return candidate;
      }
    } catch {
      // ENOENT etc. — try the next candidate.
    }
  }
  throw new Error(
    "edge-tts was not found. Install it with `pip install edge-tts` (Python 3.8+), then run this command again.",
  );
}

/**
 * Runs edge-tts with args, throwing its stderr on a non-zero exit.
 * @param {string[]} args
 */
async function runEdgeTts(args) {
  const { command, prefix } = await resolveEdgeTts();
  const result = await runProcess(command, [...prefix, ...args]);
  if (result.code !== 0) {
    throw new Error(`edge-tts exited with code ${result.code}: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return result.stdout;
}

/**
 * Every voice edge-tts offers. Handles both the older "Name: …/Gender: …"
 * block output and the newer table output.
 * @returns {Promise<{ name: string, gender: string, locale: string }[]>}
 */
async function listVoices() {
  const stdout = await runEdgeTts(["--list-voices"]);
  const voices = [];
  const blockPattern = /^Name:\s*(\S+)[\s\S]*?^Gender:\s*(\S+)/gm;
  let match;
  while ((match = blockPattern.exec(stdout))) {
    voices.push({ name: match[1], gender: match[2] });
  }
  if (voices.length === 0) {
    for (const line of stdout.split(/\r?\n/)) {
      const row = /^([a-z]{2,3}-[A-Za-z0-9-]+Neural)\s+(\S+)/.exec(line.trim());
      if (row) {
        voices.push({ name: row[1], gender: row[2] });
      }
    }
  }
  return voices.map((voice) => ({ ...voice, locale: voice.name.split("-").slice(0, 2).join("-") }));
}

/**
 * The last non-empty line of an edge-tts error — its exception, e.g.
 * "edge_tts.exceptions.NoAudioReceived: No audio was received…" — rather
 * than the whole Python traceback.
 * @param {Error} error
 */
function edgeTtsErrorSummary(error) {
  const lines = String(error.message || error).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const summary = (lines[lines.length - 1] || "unknown error").replace(/\)$/, "");
  // edge-tts says "verify that your parameters are correct" for an empty
  // reply. The voice and the text are fine; the service just sent nothing.
  if (summary.includes("NoAudioReceived")) {
    return "speech service returned no audio";
  }
  return summary;
}

/**
 * The error reported once a clip has used every retry.
 * @param {Error} error - The last failure.
 * @param {number} tries - How many times edge-tts was run.
 */
function edgeTtsGiveUpMessage(error, tries) {
  const summary = edgeTtsErrorSummary(error);
  if (/no audio|empty file|ECONNRESET|ETIMEDOUT|socket hang up|timed out/i.test(summary)) {
    return `the speech service returned no audio after ${tries} tries. Build again to record this line.`;
  }
  return `edge-tts failed ${tries} times: ${summary}`;
}

/**
 * Voices `text` to an MP3 at outFile, retrying after each RETRY_DELAYS_MS
 * pause — the free endpoint occasionally drops a connection or throttles.
 * @param {string} text
 * @param {{ voice: string, rate: string }} options
 * @param {string} outFile
 * @param {(text: string) => void} log
 */
async function synthesize(text, { voice, rate }, outFile, log) {
  const textFile = `${outFile}.txt`;
  fs.writeFileSync(textFile, text, "utf8");
  const args = ["--file", textFile, "--voice", voice, `--rate=${rate}`, "--write-media", outFile];
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        // A failed attempt can leave a partial file. The next one must start clean.
        fs.rmSync(outFile, { force: true });
        await runEdgeTts(args);
        const audio = fs.readFileSync(outFile);
        if (audio.length === 0) {
          throw new Error("edge-tts produced an empty file.");
        }
        return audio;
      } catch (error) {
        if (attempt >= RETRY_DELAYS_MS.length) {
          throw new Error(edgeTtsGiveUpMessage(error, attempt + 1));
        }
        const delay = RETRY_DELAYS_MS[attempt];
        log(`  edge-tts failed (${edgeTtsErrorSummary(error)}); retrying in ${delay / 1000}s…`);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  } finally {
    fs.rmSync(textFile, { force: true });
  }
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

/**
 * Narrates and uploads every narratable element of the given deployed
 * chapters. One failed clip is logged and skipped rather than aborting the
 * run; cancellation is honoured between clips.
 * @param {{
 *   baseUrl: string,
 *   chapters: { href: string, label: string, title: string }[],
 *   mode: "missing" | "all",
 *   onlyIds?: Set<string>,
 *   voices: { heading: string, body: string },
 *   rate: string,
 * }} options - onlyIds limits the run to those clips, which are always
 *   re-recorded whatever the mode (Manage Chapter Audio's Regenerate).
 * @param {(text: string) => void} log
 * @param {{ report: (value: { message?: string, increment?: number }) => void }} progress
 * @param {{ isCancellationRequested: boolean }} token
 * @returns {Promise<{ generated: number, skipped: number, failed: string[], noAudioIds: string[], cancelled: boolean }>}
 *   noAudioIds lists the labels of chapters whose deployed page had no
 *   #audio-manifest (built before audioEnabled was turned on).
 */
async function generateChapterAudio({ baseUrl, chapters, mode, onlyIds, voices, rate, store }, log, progress, token) {
  if (!store) {
    throw new Error("generateChapterAudio needs the book's clip store (audioBranch.clipStoreFor).");
  }
  await resolveEdgeTts();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "availabooks-narration-"));
  const summary = { generated: 0, skipped: 0, failed: [], noAudioIds: [], cancelled: false };
  const chapterShare = 100 / chapters.length;

  try {
    for (const chapter of chapters) {
      if (token.isCancellationRequested) {
        summary.cancelled = true;
        break;
      }
      log(`\n${chapter.label}: ${chapter.title}`);
      progress.report({ message: `${chapter.label} · loading page` });
      const page = await fetchChapterItems(baseUrl, chapter.href);
      const { audioSlug } = page;
      const items = onlyIds ? page.items.filter((item) => onlyIds.has(item.id)) : page.items;
      if (!audioSlug || page.items.length === 0) {
        log("  No audio manifest on this page — is audioEnabled on, and was the site published since?");
        summary.noAudioIds.push(chapter.label);
        progress.report({ increment: chapterShare });
        continue;
      }

      for (const [index, item] of items.entries()) {
        if (token.isCancellationRequested) {
          summary.cancelled = true;
          break;
        }
        progress.report({
          message: `${chapter.label} · ${index + 1}/${items.length}`,
          increment: chapterShare / items.length,
        });

        if (!item.text) {
          log(`  ${item.id}: no text on the page, skipped.`);
          summary.skipped += 1;
          continue;
        }
        if (mode === "missing" && !onlyIds && store.has(item.id)) {
          summary.skipped += 1;
          continue;
        }

        const voice = voices[item.role];
        try {
          const outFile = path.join(tempDir, `${item.id}.mp3`);
          const audio = await synthesize(item.text, { voice, rate }, outFile, log);
          store.save(item.id, audio);
          fs.rmSync(outFile, { force: true });
          summary.generated += 1;
          log(`  ${item.id} (${item.role}, ${voice}): recorded ${Math.round(audio.length / 1024)} KB.`);
        } catch (error) {
          summary.failed.push(item.id);
          log(`  ${item.id}: FAILED — ${error.message || error}`);
        }
      }
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  return summary;
}

module.exports = {
  PUBLIC_SITE_ORIGIN,
  fetchSiteChapters,
  fetchChapterItems,
  listChapterClips,
  clipUrl,
  APP_ORIGIN,
  CLIP_ORIGIN,
  listVoices,
  generateChapterAudio,
  resolveEdgeTts,
  synthesize,
};
