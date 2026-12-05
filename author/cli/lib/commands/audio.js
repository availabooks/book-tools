const fs = require("fs");
const path = require("path");

const authClient = require("availabooks-author-core/authClient");
const narration = require("availabooks-author-core/narration");
const audioHost = require("availabooks-author-core/audioHost");
const { deployPreview } = require("availabooks-author-core/staticDeploy");
const { versionNames, readConfig } = require("availabooks-author-core/book");
const { stagedPreviewsFor } = require("availabooks-author-core/stagedPreviews");
const { initAuth, resolveBook, prepareEdit, translateAuthError, authorNameFor } = require("../context");
const { runSubcommand } = require("../subcommand");
const { CliError, usageError } = require("../output");

function writeConfig(bookDir, config) {
  fs.writeFileSync(path.join(bookDir, "config.json"), JSON.stringify(config, null, 2), "utf8");
}

function requireAudioEnabled(config) {
  if (!config.audioEnabled) {
    throw new CliError("This book doesn't have audio enabled.", {
      code: "audio_disabled",
      hint: "Run `availabooks audio enable`, then `availabooks stage` (or publish) so its pages get audio ids.",
    });
  }
}

/**
 * The deployed site to work on, from --site: "published" (default) is
 * availabooks.org/<slug>; "staged" is the newest remembered `availabooks
 * stage` of --branch (any, if not given); or a full URL. A book with several
 * versions needs --version, since each deploys under its own folder.
 */
function resolveSite(bookDir, config, flags) {
  if (!config.appSlug) {
    throw new CliError("config.json is missing 'appSlug'.");
  }
  const site = flags.site || "published";
  let baseUrl;
  let isPublished = false;
  let explicitUrl = false;
  if (site === "published") {
    baseUrl = `${narration.PUBLIC_SITE_ORIGIN}/${config.appSlug}`;
    isPublished = true;
  } else if (site === "staged") {
    const staged = stagedPreviewsFor(bookDir).filter((p) => !flags.branch || p.branch === flags.branch);
    if (!staged.length) {
      throw new CliError(`This book has no staged preview${flags.branch ? ` of ${flags.branch}` : ""} on record.`, {
        hint: "Run `availabooks stage` first, or use --site published, or --site <url>.",
      });
    }
    baseUrl = staged[0].url;
  } else if (/^https?:\/\//.test(site)) {
    baseUrl = site;
    explicitUrl = true;
    isPublished = site.startsWith(narration.PUBLIC_SITE_ORIGIN);
  } else {
    throw usageError("--site must be published, staged, or a URL.");
  }
  const names = versionNames(config);
  if (names.length > 1 && !explicitUrl) {
    if (!flags.version || !names.includes(flags.version)) {
      throw usageError(`This book has several versions; say which with --version (${names.join(", ")}).`);
    }
    baseUrl = `${baseUrl.replace(/\/$/, "")}/${flags.version}`;
  }
  return { baseUrl: baseUrl.replace(/\/$/, ""), isPublished };
}

async function siteChapters(baseUrl, isPublished) {
  try {
    return await narration.fetchSiteChapters(baseUrl);
  } catch (error) {
    throw new CliError(`${error.message} ${isPublished ? "Has this book been published?" : "Stage the preview again (`availabooks stage`)."}`);
  }
}

/** Finds one chapter among a site's: by href (3.html or 3), label ("Chapter 3"), or title. */
function pickChapter(chapters, ref) {
  const wanted = String(ref).trim().toLowerCase();
  const found = chapters.find(
    (c) => c.href.toLowerCase() === wanted || c.href.toLowerCase() === `${wanted}.html` || c.label.toLowerCase() === wanted || c.title.toLowerCase() === wanted,
  );
  if (!found) {
    throw new CliError(`No chapter on the site matches '${ref}'.`, {
      hint: `Chapters: ${chapters.map((c) => `${c.href} (${c.label}: ${c.title})`).join("; ")}`,
    });
  }
  return found;
}

function voicesFor(bookDir) {
  const config = readConfig(bookDir) || {};
  const voices = config.narration || {};
  if (!voices.headingVoice || !voices.bodyVoice) {
    throw new CliError("This book has no narration voices set.", {
      code: "no_voices",
      hint: "See the choices with `availabooks audio voices`, then `availabooks audio voices set --heading <voice> --body <voice>`.",
    });
  }
  return voices;
}

async function runNarration(bookDir, config, flags, out, chapters, baseUrl, isPublished, mode, onlyIds) {
  const voices = voicesFor(bookDir);
  const token = { isCancellationRequested: false };
  const stop = () => {
    token.isCancellationRequested = true;
    out.log("\nStopping after the current clip…");
  };
  process.once("SIGINT", stop);
  let summary;
  try {
    out.log(`Voices — headings/callouts: ${voices.headingVoice}; body: ${voices.bodyVoice}; rate ${voices.rate || "+0%"}.`);
    summary = await narration.generateChapterAudio(
      { baseUrl, chapters, mode, onlyIds, voices: { heading: voices.headingVoice, body: voices.bodyVoice }, rate: voices.rate || "+0%" },
      out.log,
      { report() {} },
      token,
    );
  } finally {
    process.removeListener("SIGINT", stop);
  }
  const everyPageLacksIds = !summary.cancelled && summary.noAudioIds.length === chapters.length;
  if (everyPageLacksIds) {
    throw new CliError(
      `${isPublished ? "The published site" : "This staged preview"} was built before audio was enabled, so its chapters have no audio ids.`,
      { code: "no_audio_ids", hint: `Run \`availabooks ${isPublished ? "publish" : "stage"}\` again, then re-run this.` },
    );
  }
  const text = `${summary.cancelled ? "Cancelled: " : ""}${summary.generated} clip(s) generated, ${summary.skipped} skipped${summary.failed.length ? `, ${summary.failed.length} failed (${summary.failed.join(", ")})` : ""}${summary.noAudioIds.length ? `; no audio ids on: ${summary.noAudioIds.join(", ")}` : ""}.`;
  out.result({ baseUrl, ...summary }, text);
  if (summary.failed.length) {
    process.exitCode = 3;
  }
}

async function enable({ flags, out }) {
  const { bookDir } = await prepareEdit(flags, out);
  const config = readConfig(bookDir);
  config.audioEnabled = true;
  writeConfig(bookDir, config);
  out.result({ audioEnabled: true }, 'Set "audioEnabled": true in config.json. Stage or publish again so its pages get audio ids, then run `availabooks audio generate`.');
}

async function voices({ args, flags, out }) {
  if (args[0] === "set") {
    if (!flags.heading || !flags.body) {
      throw usageError("Usage: availabooks audio voices set --heading <voice> --body <voice> [--rate +10%].");
    }
    const available = await narration.listVoices();
    for (const name of [flags.heading, flags.body]) {
      if (!available.some((v) => v.name === name)) {
        throw usageError(`'${name}' isn't an edge-tts voice.`, "List them with `availabooks audio voices`.");
      }
    }
    const { bookDir } = await prepareEdit(flags, out);
    const config = readConfig(bookDir);
    const previous = config.narration || {};
    config.narration = { headingVoice: flags.heading, bodyVoice: flags.body, rate: flags.rate || previous.rate || "+0%" };
    writeConfig(bookDir, config);
    out.result(
      { narration: config.narration },
      `Saved narration voices: headings ${flags.heading}, body ${flags.body}. Existing clips keep their old voice — re-run \`audio generate --mode all\` to re-voice them.`,
    );
    return;
  }
  if (args.length) {
    throw usageError("Usage: availabooks audio voices [set --heading <voice> --body <voice>].");
  }
  const { config } = resolveBook(flags.book);
  const all = await narration.listVoices();
  const list = (flags.all ? all : all.filter((v) => v.locale.startsWith("en-"))).map((v) => ({ name: v.name, gender: v.gender, locale: v.locale }));
  out.result(
    { current: config.narration || null, voices: list },
    `Current: ${config.narration ? `headings ${config.narration.headingVoice}, body ${config.narration.bodyVoice}` : "(none set)"}\n\n${list.map((v) => `${v.name}  ${v.gender}  ${v.locale}`).join("\n")}`,
  );
}

async function generate({ args, flags, out }) {
  const { bookDir, config } = resolveBook(flags.book);
  initAuth(out);
  requireAudioEnabled(config);
  const mode = flags.mode || "missing";
  if (mode !== "missing" && mode !== "all") {
    throw usageError("--mode must be missing (default) or all.");
  }
  const { baseUrl, isPublished } = resolveSite(bookDir, config, flags);
  const all = await siteChapters(baseUrl, isPublished);
  const chapters = args.length ? [pickChapter(all, args[0])] : all;
  out.log(`Generating audio for ${args.length ? chapters[0].label : "all chapters"} of ${baseUrl} (${mode === "all" ? "every paragraph" : "missing clips only"}).`);
  await runNarration(bookDir, config, flags, out, chapters, baseUrl, isPublished, mode);
}

async function clips({ args, flags, out }) {
  if (args.length !== 1) {
    throw usageError("Say which chapter: availabooks audio list <chapter>.");
  }
  const { bookDir, config } = resolveBook(flags.book);
  requireAudioEnabled(config);
  const { baseUrl, isPublished } = resolveSite(bookDir, config, flags);
  const chapter = pickChapter(await siteChapters(baseUrl, isPublished), args[0]);
  const { audioSlug, items } = await narration.listChapterClips(baseUrl, chapter.href);
  if (!audioSlug) {
    throw new CliError(`${chapter.label} has no audio ids yet.`, { hint: "Stage or publish again after enabling audio." });
  }
  const rows = items.map((item) => ({ id: item.id, role: item.role, exists: item.exists, text: item.text, url: item.exists ? narration.clipUrl(audioSlug, item.id) : null }));
  out.result(
    { chapter: chapter.label, audioSlug, clips: rows },
    rows.map((r) => `${r.exists ? "✓" : "·"} ${r.id}  [${r.role}]  ${r.text.slice(0, 70)}${r.text.length > 70 ? "…" : ""}`).join("\n"),
  );
}

async function deleteClips({ args, flags, out }) {
  if (args.length < 2) {
    throw usageError("Usage: availabooks audio delete <chapter> <clip-id>...");
  }
  const { bookDir, config } = resolveBook(flags.book);
  initAuth(out);
  requireAudioEnabled(config);
  const { baseUrl, isPublished } = resolveSite(bookDir, config, flags);
  const chapter = pickChapter(await siteChapters(baseUrl, isPublished), args[0]);
  const { audioSlug, items } = await narration.listChapterClips(baseUrl, chapter.href);
  const ids = args.slice(1);
  const unknown = ids.filter((id) => !items.some((item) => item.id === id));
  if (unknown.length) {
    throw usageError(`${chapter.label} has no clip(s): ${unknown.join(", ")}.`, "List them with `availabooks audio list`.");
  }
  for (const id of ids) {
    await authClient.deleteAudioClip(audioSlug, id, out.log);
    out.log(`Deleted ${id}.`);
  }
  out.result({ chapter: chapter.label, deleted: ids }, `Deleted ${ids.length} clip(s) from ${chapter.label}.`);
}

/** audioHost.audioStatus's result without its id sets, for --json output. */
function plainStatus(status) {
  const { liveIds, r2Ids, ...rest } = status;
  return { ...rest, missingFromR2: status.missingFromR2.length, missingEverywhere: status.missingEverywhere.length };
}

/**
 * availabooks audio host [status|pages|r2]: where readers load the book's
 * clips from. Switching publishes the book, so its pages point at the new place.
 */
async function host({ args, flags, out }) {
  const action = args[0] || "status";
  const { bookDir, config } = resolveBook(flags.book);
  initAuth(out);
  if (action === "status") {
    const status = await audioHost.audioStatus(bookDir, config, out.log);
    out.result(plainStatus(status), audioHost.describeStatus(status));
    return;
  }
  if (action !== "pages" && action !== "r2") {
    throw usageError("Usage: availabooks audio host [status|pages|r2] [--dry-run].");
  }
  requireAudioEnabled(config);
  if (!flags["dry-run"]) {
    await authorNameFor(bookDir, out.log);
  }
  const publish = () => deployPreview(bookDir, config, out.log);
  const run = action === "pages" ? audioHost.serveFromPages : audioHost.serveFromR2;
  const result = await run(bookDir, config, { dryRun: Boolean(flags["dry-run"]), publish }, out.log);
  const where = action === "pages" ? "its Pages site" : "R2";
  out.result(
    { ...plainStatus(result), url: result.url || null },
    flags["dry-run"] ? `Ready to serve audio from ${where}. Run again without --dry-run to switch and publish.` : `Audio is now served from ${where}: ${result.url}`,
  );
}

/**
 * availabooks audio r2 remove|restore: the R2 copy of a book served from Pages.
 */
async function r2({ args, flags, out }) {
  const action = args[0];
  const { bookDir, config } = resolveBook(flags.book);
  initAuth(out);
  const dryRun = Boolean(flags["dry-run"]);
  if (action === "remove") {
    const slug = audioHost.audioSlugFor(bookDir);
    if (!dryRun && flags.confirm !== slug) {
      throw usageError(
        `Removing the R2 copy deletes every clip this book has in R2. Say --confirm ${slug} to go ahead, or --dry-run to only check.`,
        "Restore it later with `availabooks audio r2 restore`.",
      );
    }
    const result = await audioHost.removeR2Copy(bookDir, config, { dryRun }, out.log);
    out.result({ ...plainStatus(result), deleted: result.deleted }, dryRun ? "Ready to remove the R2 copy." : `Removed ${result.deleted} clip(s) from R2.`);
    return;
  }
  if (action === "restore") {
    const result = await audioHost.restoreR2Copy(bookDir, config, { dryRun }, out.log);
    out.result(
      { ...plainStatus(result), uploaded: result.uploaded, failed: result.failed },
      dryRun ? `${result.missingFromR2.length} clip(s) would be restored.` : `Restored ${result.uploaded} clip(s) to R2.`,
    );
    if (result.failed.length) {
      process.exitCode = 3;
    }
    return;
  }
  throw usageError("Usage: availabooks audio r2 remove|restore [--dry-run] [--confirm <slug>].");
}

async function regenerate({ args, flags, out }) {
  if (args.length < 2) {
    throw usageError("Usage: availabooks audio regenerate <chapter> <clip-id>...");
  }
  const { bookDir, config } = resolveBook(flags.book);
  initAuth(out);
  requireAudioEnabled(config);
  const { baseUrl, isPublished } = resolveSite(bookDir, config, flags);
  const chapter = pickChapter(await siteChapters(baseUrl, isPublished), args[0]);
  await runNarration(bookDir, config, flags, out, [chapter], baseUrl, isPublished, "all", new Set(args.slice(1)));
}

module.exports = {
  name: "audio",
  summary: "Narrate chapters with edge-tts: enable, voices, generate, list, delete; choose where clips are served from.",
  usage: `availabooks audio <action> [options]

Narration clips are made for a deployed site (published, or a staged preview),
from the paragraph ids in its pages. Needs edge-tts (\`pip install edge-tts\`)
and \`availabooks login\`.

  enable                    Turn on audioEnabled in config.json (then stage or
                            publish again so pages get audio ids).
  voices [--all]            List the edge-tts voices (English by default) and
                            the book's current ones.
  voices set --heading <voice> --body <voice> [--rate +10%]
                            Choose the two voices, saved in config.json.
  generate [chapter]        Narrate one chapter, or all of them.
      --mode missing|all    missing (default): only paragraphs without a clip;
                            all: re-record every paragraph.
  list <chapter>            Each paragraph's clip id, role, text, and whether a
                            clip exists.
  delete <chapter> <id>...  Delete clips.
  regenerate <chapter> <id>...  Re-record just those clips.

Where readers load clips from (narration is always edited in R2):
  host [status]             Served from R2 or the book's Pages site, clip
                            counts, and whether R2 still has a copy.
  host pages [--dry-run]    Serve clips from the book's Pages site (free to
                            serve), then publish. Stops if any clip the
                            published pages use isn't recorded.
  host r2 [--dry-run]       Serve clips from R2 again, then publish.
  r2 remove --confirm <slug>  Delete the book's clips from R2 once its Pages
                            site serves them all (--dry-run to check only).
  r2 restore [--dry-run]    Copy the clips back into R2 from the Pages site,
                            to narrate again or serve from R2.

Which site (generate, list, delete, regenerate):
  --site published|staged|<url>   Default published (availabooks.org/<slug>).
                                  staged uses your newest \`availabooks stage\`
                                  (--branch picks which one).
  --version <v>                   Required when the book has several versions.

A <chapter> is a published filename (3 or 3.html), its label (Chapter 3), or its title.`,
  options: {
    site: { type: "string" },
    branch: { type: "string" },
    version: { type: "string" },
    mode: { type: "string" },
    heading: { type: "string" },
    body: { type: "string" },
    rate: { type: "string" },
    all: { type: "boolean" },
    "dry-run": { type: "boolean" },
    confirm: { type: "string" },
  },
  async run(ctx) {
    try {
      await runSubcommand("audio", ctx, { enable, voices, generate, list: clips, delete: deleteClips, regenerate, host, r2 });
    } catch (error) {
      throw translateAuthError(error);
    }
  },
};
