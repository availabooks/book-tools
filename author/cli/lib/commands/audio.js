const fs = require("fs");
const path = require("path");

const narration = require("availabooks-author-core/narration");
const { clipStoreFor, pushAudio } = require("availabooks-author-core/audioBranch");
const { versionNames, readConfig } = require("availabooks-author-core/book");
const { resolveBook, prepareEdit, translateAuthError } = require("../context");
const { runSubcommand } = require("../subcommand");
const { CliError, usageError } = require("../output");

function writeConfig(bookDir, config) {
  fs.writeFileSync(path.join(bookDir, "config.json"), JSON.stringify(config, null, 2), "utf8");
}

function requireAudioEnabled(config) {
  if (!config.audioEnabled) {
    throw new CliError("This book doesn't have audio enabled.", {
      code: "audio_disabled",
      hint: "Run `availabooks audio enable`, then publish (or build and `availabooks serve` it) so its pages get audio ids.",
    });
  }
}

/**
 * The deployed site to work on, from --site: "published" (default) is
 * availabooks.org/<slug>; or a full URL, such as a local `availabooks serve`. A book with several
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
  } else if (/^https?:\/\//.test(site)) {
    baseUrl = site;
    explicitUrl = true;
    isPublished = site.startsWith(narration.PUBLIC_SITE_ORIGIN);
  } else {
    throw usageError("--site must be published or a URL (such as the one `availabooks serve` prints).");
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
    throw new CliError(`${error.message} ${isPublished ? "Has this book been published?" : "Is that site still running?"}`);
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
    const store = clipStoreFor(bookDir, out.log);
    summary = await narration.generateChapterAudio(
      { baseUrl, chapters, mode, onlyIds, voices: { heading: voices.headingVoice, body: voices.bodyVoice }, rate: voices.rate || "+0%", store },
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
      `${isPublished ? "The published site" : "This site"} was built before audio was enabled, so its chapters have no audio ids.`,
      { code: "no_audio_ids", hint: isPublished ? "Run `availabooks publish` again, then re-run this." : "Build it again, then re-run this." },
    );
  }
  const pushed = summary.generated ? pushAudio(bookDir, out.log) : { pushed: false };
  summary.pushed = pushed.pushed;
  const pushNote = summary.generated
    ? pushed.pushed
      ? " Pushed to the audio branch; availabooks.org plays them after the next publish, the beta after its next build."
      : ` Not pushed yet (${pushed.reason || "nothing to push"}); run \`availabooks audio push\`.`
    : "";
  const text = `${summary.cancelled ? "Cancelled: " : ""}${summary.generated} clip(s) generated, ${summary.skipped} skipped${summary.failed.length ? `, ${summary.failed.length} failed (${summary.failed.join(", ")})` : ""}${summary.noAudioIds.length ? `; no audio ids on: ${summary.noAudioIds.join(", ")}` : ""}.${pushNote}`;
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
  out.result({ audioEnabled: true }, 'Set "audioEnabled": true in config.json. Publish again (or build and serve it) so its pages get audio ids, then run `availabooks audio generate`.');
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
  const { audioSlug, items } = await narration.listChapterClips(baseUrl, chapter.href, clipStoreFor(bookDir, out.log));
  if (!audioSlug) {
    throw new CliError(`${chapter.label} has no audio ids yet.`, { hint: "Publish (or build) again after enabling audio." });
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
  requireAudioEnabled(config);
  const { baseUrl, isPublished } = resolveSite(bookDir, config, flags);
  const chapter = pickChapter(await siteChapters(baseUrl, isPublished), args[0]);
  const { items } = await narration.fetchChapterItems(baseUrl, chapter.href);
  const ids = args.slice(1);
  const unknown = ids.filter((id) => !items.some((item) => item.id === id));
  if (unknown.length) {
    throw usageError(`${chapter.label} has no clip(s): ${unknown.join(", ")}.`, "List them with `availabooks audio list`.");
  }
  const store = clipStoreFor(bookDir, out.log);
  for (const id of ids) {
    store.remove(id);
    out.log(`Deleted ${id}.`);
  }
  const pushed = pushAudio(bookDir, out.log);
  out.result(
    { chapter: chapter.label, deleted: ids, pushed: pushed.pushed },
    `Deleted ${ids.length} clip(s) from ${chapter.label}${pushed.pushed ? " and pushed the audio branch" : `; not pushed yet (${pushed.reason || "nothing to push"})`}.`,
  );
}

/** availabooks audio push: commits and pushes clips recorded on this computer. */
async function push({ flags, out }) {
  const { bookDir } = resolveBook(flags.book);
  const result = pushAudio(bookDir, out.log);
  out.result(
    result,
    result.pushed
      ? `Pushed ${result.changed} clip file(s) to the audio branch.`
      : result.reason
        ? `Not pushed: ${result.reason}.`
        : "Nothing new to push: the audio branch is up to date.",
  );
  if (result.reason) {
    process.exitCode = 3;
  }
}

/** The old hosting choices: clips now always come from the audio branch. */
function retiredHosting() {
  throw usageError(
    "Choosing where clips are served from is retired: every book keeps its clips in its repo's audio branch. " +
      "availabooks.org plays them from audio.availabooks.org (a copy made at each publish), and the book's beta from its own GitHub Pages site.",
  );
}

async function regenerate({ args, flags, out }) {
  if (args.length < 2) {
    throw usageError("Usage: availabooks audio regenerate <chapter> <clip-id>...");
  }
  const { bookDir, config } = resolveBook(flags.book);
  requireAudioEnabled(config);
  const { baseUrl, isPublished } = resolveSite(bookDir, config, flags);
  const chapter = pickChapter(await siteChapters(baseUrl, isPublished), args[0]);
  await runNarration(bookDir, config, flags, out, [chapter], baseUrl, isPublished, "all", new Set(args.slice(1)));
}

module.exports = {
  name: "audio",
  summary: "Narrate chapters with edge-tts: enable, voices, generate, list, delete, push.",
  usage: `availabooks audio <action> [options]

Narration clips are made for a site (published, or a local build that
\`availabooks serve\` is serving), from the paragraph ids in its pages. Needs edge-tts (\`pip install edge-tts\`)
and push access to the book's GitHub repository.

Clips live in the repo's audio branch, checked out at local/audio-cache/<book>.
generate, regenerate and delete record there and push the branch; publish also
pushes any a build recorded. availabooks.org plays them from audio.availabooks.org
(copied at each publish) and the book's beta from its GitHub Pages site.

  enable                    Turn on audioEnabled in config.json (then publish
                            or build again so pages get audio ids).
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
  push                      Commit and push clips recorded on this computer.

Which site (generate, list, delete, regenerate):
  --site published|<url>          Default published (availabooks.org/<slug>), or
                                  a URL such as the one \`availabooks serve\` prints.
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
  },
  async run(ctx) {
    try {
      await runSubcommand("audio", ctx, {
        enable,
        voices,
        generate,
        list: clips,
        delete: deleteClips,
        regenerate,
        push,
        host: retiredHosting,
        r2: retiredHosting,
      });
    } catch (error) {
      throw translateAuthError(error);
    }
  },
};
