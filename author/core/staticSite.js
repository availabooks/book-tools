const fs = require("fs");
const path = require("path");

const { versionNames, outputRootFor, sourceBaseForChapterId } = require("./book");
const { localChapterHtml, chapterModules } = require("./markdown");
const { loadSkills, skillsForVersion, addProfileBoxes, skillsBookJson } = require("./skills");
const {
  prependChapterHeading,
  insertChapterModuleScripts,
  splitAroundPost,
  joinAroundPost,
  replacePostBodyContent,
  setTitleSpanText,
  sectionsFromChapterHtml,
  markPagefindBody,
  removeDivsWithAnyClass,
  chapterNumberFromFilename,
  chapterDisplayNumber,
  chapterDisplayLabel,
  rewriteBookLinks,
  collectFigureNumbers,
  rewriteFigureLinks,
  injectChapterAudio,
  injectBlockIds,
  injectTutorLessons,
  injectTutorActs,
  applyTutorClipDurations,
  buildAudioManifestScript,
} = require("./html");
const { tutorVoiceSettings, actVoiceSettings, ensureTutorClips } = require("./tutorAudio");
const { buildTocHtml, buildBookJson } = require("./toc");
const { buildAssessmentFiles } = require("./staticAssessments");
const { buildPagefindIndex } = require("./pagefindIndex");
const { audioSlugFor, resolveBuildAudioHost, clipIdsInHtml, copyClipsIntoSite, removeSiteClips } = require("./audioHost");

// Matches template.html's <head> comment: production's own origin
// proxies /dev/* and /stable/* here so a plain root-relative
// <script src="/<systemVersion>/..."> tag resolves to the shared system
// files without a per-book rebuild whenever they change.
const SYSTEM_FILES_ORIGIN = "https://availabooks-system.pages.dev";

// `app` Worker origin serving narration clips (app/src/routes/api/audio.ts).
const AUDIO_ORIGIN = "https://app.availabooks.com";

/**
 * A book's chosen system-files version, from config.json's "system" field
 * ("dev" or "stable") — defaults to "dev" for books that haven't set it, so
 * existing config.json files keep building exactly as before. Any other
 * value also falls back to "dev" rather than emitting a broken path.
 * @param {object} config - Parsed config.json.
 */
function systemVersionFor(config) {
  return config.system === "stable" ? "stable" : "dev";
}

// The live, public origin — distinct from SYSTEM_FILES_ORIGIN above (that
// one is the internal _redirects proxy target). This is what a script tag
// in the browser actually needs when it can't load system files off local
// disk, since only the router (router/src/worker.js) knows how to reach
// the shared system-files project from the outside.
const PRODUCTION_ORIGIN = "https://availabooks.com";

/**
 * Whether this machine can see the chosen system-files version locally —
 * i.e. whether tools/system-files/<systemVersion>/ is reachable via the
 * dev/stable junction inside local/ (see decision #2 in
 * MIGRATION_NOTES.md). True for the primary monorepo checkout; false for an
 * author who only has their own book's repo — outputRootFor(bookDir)
 * resolves to a "local" folder next to that book's own parent in that case
 * (see its own doc comment), which has no such junction. Checked by looking
 * for the version's own system.js rather than just the folder, so a
 * junction that exists but is empty/broken doesn't false-positive.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} systemVersion - "dev" or "stable", see systemVersionFor.
 */
function systemFilesAvailableLocally(bookDir, systemVersion) {
  return fs.existsSync(path.join(outputRootFor(bookDir), systemVersion, "system.js"));
}

/**
 * Base to prepend to every /<systemVersion>/... system-files reference in
 * the built page: "" (root-relative — resolves locally via the dev/stable
 * junction, and in production via the router) when this machine can see
 * them locally, or the live production origin when it can't, so the build
 * still works for an author previewing/publishing without the private
 * tools/system-files codebase — @see systemFilesAvailableLocally.
 *
 * A standalone build (one staged at its own *.pages.dev origin rather than
 * served through the router) always gets the production origin: Pages
 * ignores _redirects' 200 rewrite to SYSTEM_FILES_ORIGIN and serves its HTML
 * fallback, so a root-relative /<systemVersion>/css.css would load as HTML.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} systemVersion - "dev" or "stable", see systemVersionFor.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {boolean} [standalone] - Whether the build is staged at its own origin.
 */
function systemFilesBaseFor(bookDir, systemVersion, log, standalone) {
  if (standalone) {
    log(`  Standalone build: system-files script tags will point at ${PRODUCTION_ORIGIN}.`);
    return PRODUCTION_ORIGIN;
  }
  if (systemFilesAvailableLocally(bookDir, systemVersion)) {
    return "";
  }
  log(
    `  No local ${systemVersion}/system.js found (outputRootFor(bookDir) has no dev/stable junction) — ` +
      `building as if this is an author without the private tools/system-files codebase: system-files script tags ` +
      `will point at ${PRODUCTION_ORIGIN} instead of loading off local disk.`,
  );
  return PRODUCTION_ORIGIN;
}

/**
 * Loads the canonical page template — a system file
 * (tools/system-files/<systemVersion>/template.html), not something checked
 * into author/core, so editing it and promoting/redeploying system files
 * (see systemFilesPromote.js/systemDeploy.js) updates every book's next
 * build without an author tools release. Read straight off disk when this
 * machine can see system-files locally (same check systemFilesBaseFor
 * already made for this build), otherwise fetched from the same
 * systemFilesBase/systemVersion an author without the private
 * tools/system-files codebase already gets their system.js/css.css from.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} systemVersion - "dev" or "stable", see systemVersionFor.
 * @param {string} systemFilesBase - "" or the production origin, see systemFilesBaseFor.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function loadTemplateHtml(bookDir, systemVersion, systemFilesBase, log) {
  if (systemFilesAvailableLocally(bookDir, systemVersion)) {
    return fs.readFileSync(path.join(outputRootFor(bookDir), systemVersion, "template.html"), "utf8");
  }
  const url = `${systemFilesBase}/${systemVersion}/template.html`;
  log(`  Fetching page template from ${url}...`);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch page template from ${url}: ${response.status} ${response.statusText}`);
  }
  return response.text();
}

/**
 * Writes outDir's _redirects file: a Cloudflare Pages same-origin proxy
 * rewrite (status 200, not a redirect) so /<systemVersion>/* resolves to the
 * shared availabooks-system Pages project. Written once at the deployed
 * root, since a versioned book's outDir/<versionName>/ subfolders are all
 * part of the same Cloudflare Pages deployment (see buildStaticSite).
 * With audio enabled, /audio/* is listed too, but Pages ignores 200 rewrites
 * to another origin and serves its HTML fallback instead, so audio-player.js
 * loads clips straight from `app` off availabooks.com (where the router
 * proxies /audio/* itself, so requests never get here).
 * @param {string} outDir - Absolute path to the site being built.
 * @param {string} systemVersion - "dev" or "stable", see systemVersionFor.
 * @param {boolean} [audioEnabled] - config.json's audioEnabled.
 */
function writeSystemRedirects(outDir, systemVersion, audioEnabled) {
  const lines = [`/${systemVersion}/* ${SYSTEM_FILES_ORIGIN}/${systemVersion}/:splat 200`];
  if (audioEnabled) {
    lines.push(`/audio/* ${AUDIO_ORIGIN}/audio/:splat 200`);
  }
  fs.writeFileSync(path.join(outDir, "_redirects"), `${lines.join("\n")}\n`, "utf8");
}

/**
 * Splices bodyHtml into templateHtml's post-body div and sets its title
 * span, the same way preview.js splices a chapter into a downloaded Blogger
 * mirror page — except templateHtml here is the canonical template (see
 * loadTemplateHtml), not a page fetched from Blogger.
 * @param {string} templateHtml - Canonical page template.
 * @param {string} bodyHtml - Replacement content for the post-body div.
 * @param {string} title - Text for the page's id='title' span.
 */
function splicePage(templateHtml, bodyHtml, title) {
  const split = splitAroundPost(templateHtml);
  if (!split) {
    throw new Error("Could not find the post-body div in the page template (template.html).");
  }
  const spliced = joinAroundPost(split.before, replacePostBodyContent(split.content, bodyHtml), split.after);
  return setTitleSpanText(spliced, title);
}

/**
 * Builds one chapter's full static page.
 * @param {string} templateHtml - Canonical page template.
 * @param {string} chapterHtml - Chapter HTML (from localChapterHtml).
 * @param {string} title - Chapter title (config.json's chapter.title).
 */
function chapterPageHtml(templateHtml, chapterHtml, title) {
  return splicePage(templateHtml, chapterHtml, title);
}

/**
 * Builds the book's static table-of-contents page.
 * @param {string} templateHtml - Canonical page template.
 * @param {string} tocHtml - TOC HTML (from toc.js's buildTocHtml).
 * @param {string} title - Page title, typically the book's title.
 */
function tocPageHtml(templateHtml, tocHtml, title) {
  return splicePage(templateHtml, tocHtml, title);
}

/**
 * Codes worth retrying a filesystem write/delete on Windows: EBUSY/EPERM/
 * ENOTEMPTY/EMFILE/ENFILE are what Node's own fs.rmSync's built-in
 * maxRetries already covers (only for recursive removal, which this file no
 * longer does wholesale -- see copyImages); EIO is added on top because it's
 * what libuv can actually surface for the same underlying transient
 * ERROR_ACCESS_DENIED (antivirus/indexer briefly holding a handle open right
 * after a file was written), confirmed against a real failure naming this
 * function's own destDir, and fs.rmSync's own retry list does not include it.
 */
const RETRYABLE_FS_CODES = new Set(["EBUSY", "EPERM", "ENOTEMPTY", "EMFILE", "ENFILE", "EIO"]);

/**
 * Runs a synchronous filesystem operation, retrying past a handful of
 * transient Windows-only errors (see RETRYABLE_FS_CODES) with a short delay
 * between attempts, before letting a real failure propagate.
 * @param {() => void} fn - The fs operation to attempt.
 * @param {number} [retries] - Extra attempts after the first, on a retryable error.
 */
async function withFsRetry(fn, retries = 5) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fn();
      return;
    } catch (error) {
      if (attempt >= retries || !RETRYABLE_FS_CODES.has(error.code)) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
}

/**
 * Copies a book's images/ folder (if it has one) into versionOutDir/images/,
 * so chapter markdown's "images/<fileName>" references resolve the same way
 * relative to a built chapter page as they do relative to the source
 * chapters/ folder. Called once per version (see buildOneVersion) rather
 * than once for the whole build, since a multi-version book's versions each
 * get their own versionOutDir subfolder — sibling to that version's chapter
 * pages, not the book's outDir root.
 *
 * Syncs file-by-file (copy new/changed files, delete stale ones) rather than
 * deleting versionOutDir/images wholesale and recopying -- a recursive
 * delete of a folder immediately after writing to it is exactly the
 * situation that trips the Windows hazard withFsRetry exists for (confirmed
 * against a real "EIO, Access is denied" naming this destDir), so avoiding
 * the wholesale delete removes most of the exposure rather than just
 * retrying past it.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} versionOutDir - Absolute path this version's site is being written into.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function copyImages(bookDir, versionOutDir, log) {
  const imagesDir = path.join(bookDir, "images");
  if (!fs.existsSync(imagesDir)) {
    return 0;
  }
  const destDir = path.join(versionOutDir, "images");
  await withFsRetry(() => fs.mkdirSync(destDir, { recursive: true }));

  const sourceNames = fs.readdirSync(imagesDir).filter((name) => fs.statSync(path.join(imagesDir, name)).isFile());
  const sourceNameSet = new Set(sourceNames);

  for (const name of fs.readdirSync(destDir)) {
    if (!sourceNameSet.has(name)) {
      await withFsRetry(() => fs.rmSync(path.join(destDir, name), { force: true }));
    }
  }
  for (const name of sourceNames) {
    await withFsRetry(() => fs.copyFileSync(path.join(imagesDir, name), path.join(destDir, name)));
  }

  return sourceNames.length;
}

/**
 * Whether a build should make and upload spoken clips for a chapter's acts. An act runs from the
 * narration bar's manifest, which a book only has with "audioEnabled": true, so with narration off
 * the clips would be generated and uploaded for acts that never play.
 * @param {{ audioEnabled?: boolean }} config - The book's config.json.
 * @param {{ clips: object[] }} acts - The result of injectTutorActs.
 */
function actAudioNeeded(config, acts) {
  return Boolean(config.audioEnabled) && acts.clips.length > 0;
}

/**
 * Builds one version's static site into versionOutDir: its chapter pages (at
 * the filenames config.json declares for this version, not the source
 * chapter's own base name), index.html, book.json,
 * assessments/*.json, and (last, once everything else is on disk) a Pagefind
 * search index into pagefind/ (see pagefindIndex.js) — the static/client-side
 * replacement for Blogger's feed-API search. Chapter HTML is post-processed for this version: divs
 * belonging to a sibling version are stripped (removeDivsWithAnyClass), and
 * class="book-link" anchors are rewritten to point at this version's chapter
 * filenames (rewriteBookLinks) — see html.js for both. When config.json sets
 * "audioEnabled": true, every chapter also gets stable content-hash
 * paragraph ids and an embedded manifest pointing at
 * "/audio/<slug>/<id>.mp3" (html.js's injectChapterAudio) plus the shared
 * audio-player module — those clips are uploaded directly to that endpoint
 * by an external tool, not built or copied from anything local, so whether
 * a given clip actually exists yet is entirely a runtime concern (see
 * audio-player.js). Books that don't opt in are completely unaffected.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} templateHtml - Canonical page template (BOOK_TITLE and
 *   SYSTEM_VERSION already substituted).
 * @param {string} versionOutDir - Absolute path to write this version's site into.
 * @param {string} versionName - This version's key in config.json's "versions" object.
 * @param {string[]} allVersionNames - Every declared version's key, for div stripping.
 * @param {string[] | undefined} chapterBases - Source chapter bases to (re)build, or
 *   undefined to build every chapter this version declares.
 * @param {string} systemVersion - "dev" or "stable", see systemVersionFor. Computed
 *   once by the caller (shared across every version being built) rather than
 *   re-derived here.
 * @param {string} systemFilesBase - "" or the production origin, see
 *   systemFilesBaseFor. Also computed once by the caller — besides being
 *   the same value for every version, systemFilesBaseFor logs when it falls
 *   back, and that should only happen once per build, not once per version.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {{ clipBase: string | null, clipIds: Set<string> }} audio - clipBase:
 *   for a book whose clips are served from its Pages site, where they are
 *   relative to this version's pages ("audio/" or "../audio/"), written into
 *   each chapter as <meta name="availabooks-clip-base">; null when served
 *   from R2. clipIds collects every clip id this version's pages name.
 */
async function buildOneVersion(
  bookDir, config, templateHtml, versionOutDir, versionName, allVersionNames, chapterBases, systemVersion, systemFilesBase, log,
  audio,
) {
  const chapterLabel = config.chapterLabel || "Chapter";
  const versionChapters = config.versions[versionName].chapters || [];
  const otherVersionNames = allVersionNames.filter((name) => name !== versionName);
  const logPrefix = allVersionNames.length > 1 ? `${versionName}/` : "";
  const bookSlug = path.basename(bookDir);
  // One Set shared across every chapter in this book: audio ids now live in
  // a single flat per-book namespace (/audio/<slug>/<id>.mp3, no chapter
  // subfolder), so collision-dedup has to see every chapter's ids, not just
  // one chapter's, to avoid two different paragraphs in different chapters
  // silently sharing the same clip.
  const usedAudioIds = new Set();
  // Same flat per-book namespace for the annotation anchors (data-block-id).
  const usedBlockIds = new Set();

  fs.mkdirSync(versionOutDir, { recursive: true });

  const imageCount = await copyImages(bookDir, versionOutDir, log);
  if (imageCount > 0) {
    log(`  Copied ${imageCount} image(s) into ${logPrefix}images/`);
  }
  // A missing heroImage just leaves the TOC background blank (the browser
  // 404s the url() quietly), so call it out here instead.
  if (config.heroImage && !fs.existsSync(path.join(bookDir, "images", config.heroImage))) {
    log(`  Warning: config.json's heroImage '${config.heroImage}' is not in images/ — the table of contents will have no background image.`);
  }

  // Learner skills (skills.yaml) turn on the learner profile for every
  // chapter. Invalid skills files stop the build rather than publishing
  // profiles that silently leave skills out.
  const skills = config.learnerProfileEnabled === false ? null : loadSkills(bookDir);
  if (skills && skills.errors.length > 0) {
    throw new Error(`skills.yaml has problems:\n  ${skills.errors.join("\n  ")}`);
  }

  const built = [];
  for (const chapter of versionChapters) {
    const base = sourceBaseForChapterId(bookDir, chapter.id);
    // A number for a regular chapter, a letter ("A") for an appendix.
    const chapterNumber = chapter.appendix
      ? chapterDisplayNumber(chapter, versionChapters)
      : Number(chapterNumberFromFilename(chapter.filename));
    const rawHtml = await localChapterHtml(bookDir, base, chapterNumber);
    const stripped = removeDivsWithAnyClass(rawHtml, otherVersionNames);
    const linked = rewriteBookLinks(stripped, chapterLabel, versionChapters);
    built.push({ chapter, base, html: linked });
  }

  // Where each skill is taught depends on the version's chapter order, so
  // skills are worked out across the whole version before headings and audio
  // ids are added.
  let skillsJson = null;
  if (skills) {
    const { htmls, taughtIn, warnings } = skillsForVersion(
      skills.catalog, built.map(({ chapter, html }) => ({ id: chapter.id, html })),
    );
    for (const warning of warnings) {
      log(`  ${logPrefix}skills: ${warning}`);
    }
    built.forEach((entry, index) => {
      entry.html = addProfileBoxes(htmls[index]);
    });
    skillsJson = skillsBookJson(skills.catalog, taughtIn);
  }

  for (const entry of built) {
    const { chapter } = entry;
    const heading = `${chapterDisplayLabel(chapter, versionChapters, chapterLabel)}: ${chapter.title}`;
    // Tutor lessons first: it swaps each ::: {.tutor} YAML block for an empty
    // div, so the block-id and narration passes below never see its text.
    const tutor = injectTutorLessons(entry.html, bookSlug, usedAudioIds, chapter.title);
    // Acts are empty divs, so the narration pass below does not voice them.
    const acts = injectTutorActs(tutor.html, chapter.title, bookSlug, usedAudioIds);
    tutor.html = acts.html;
    entry.hasTutor = tutor.tutorClips.length > 0;
    entry.hasActs = acts.count > 0;
    if (!chapterBases || chapterBases.includes(entry.base)) {
      const logLine = (text) => log(`${logPrefix}${text}`);
      if (entry.hasTutor) {
        const durations = await ensureTutorClips(
          bookSlug, tutor.tutorClips, tutorVoiceSettings(config), logLine,
        );
        tutor.html = applyTutorClipDurations(tutor.html, durations);
      }
      if (actAudioNeeded(config, acts)) {
        await ensureTutorClips(bookSlug, acts.clips, actVoiceSettings(config), logLine);
      } else if (acts.count > 0 && !config.audioEnabled) {
        logLine(`  Warning: ${chapter.title} has acts, but this book has narration off ("audioEnabled" in config.json), so they will not play.`);
      }
    }
    const { html: headed, contentHash } = injectBlockIds(prependChapterHeading(tutor.html, heading), usedBlockIds);
    entry.contentHash = contentHash;
    if (!config.audioEnabled) {
      entry.html = headed;
      entry.audioClips = [];
      continue;
    }
    const { html: withAudioIds, audioClips } = injectChapterAudio(headed, bookSlug, usedAudioIds, {
      chunkWords: config.audioChunkWords,
    });
    entry.html = withAudioIds + buildAudioManifestScript(audioClips);
    entry.audioClips = audioClips;
  }

  // A figure's real chapter-prefixed number (e.g. "6.1") is only known once
  // its own chapter has been built (see html.js's prefixFigureNumbers) — so a
  // cross-chapter figure-link (rewriteFigureLinks) can't be resolved inline
  // in the loop above, since the chapter it targets may not have been built
  // yet. Collecting every chapter's figure numbers first, then rewriting
  // every chapter's figure-links against that complete map, is why `built`
  // holds every chapter's HTML before anything is written to disk.
  const figureNumbers = {};
  for (const { html } of built) {
    Object.assign(figureNumbers, collectFigureNumbers(html));
  }
  for (const entry of built) {
    entry.html = rewriteFigureLinks(entry.html, figureNumbers, versionChapters);
    // Every chapter, even ones a partial build doesn't rewrite: a site
    // served from Pages has to carry the whole book's clips.
    clipIdsInHtml(entry.html, audio.clipIds);
  }

  let writtenCount = 0;
  for (const { chapter, base, html, audioClips, hasTutor, hasActs } of built) {
    if (chapterBases && !chapterBases.includes(base)) {
      continue;
    }
    const modules = chapterModules(bookDir, base);
    if (audioClips.length > 0) {
      modules.push("audio-player");
    }
    // A one-tool lesson or a chapter act both run from tutor.js.
    if (hasTutor || hasActs) {
      modules.push("tutor");
    }
    // Highlight-and-comment feedback works from the chapter's own blocks, not
    // audio ids, so it's on for every book unless config opts out.
    if (config.feedbackEnabled !== false) {
      modules.push("feedback");
    }
    // The learner profile is built in for every book with a skills.yaml.
    if (skillsJson) {
      modules.push("learner-profile");
    }
    // Reader notes and highlights (signed-in readers), on for every book
    // unless config opts out.
    if (config.annotationsEnabled !== false) {
      modules.push("annotations-anchor", "annotations");
    }
    // Off unless config opts in: a button that copies a quiz-me prompt
    // (with the chapter's text) for the reader to paste into their own AI.
    if (config.comprehensionPromptEnabled) {
      modules.push("comprehension-prompt");
    }
    let page = insertChapterModuleScripts(
      markPagefindBody(chapterPageHtml(templateHtml, html, chapter.title)),
      modules,
      systemVersion,
      systemFilesBase,
    );
    if (audio.clipBase) {
      page = page.replace("</head>", `<meta name="availabooks-clip-base" content="${audio.clipBase}">
</head>`);
    }
    fs.writeFileSync(path.join(versionOutDir, chapter.filename), page, "utf8");
    log(`  Wrote ${logPrefix}${chapter.filename}`);
    writtenCount += 1;
  }

  const tocChapters = built.map(({ chapter, html, contentHash }) => ({
    label: chapterDisplayLabel(chapter, versionChapters, chapterLabel),
    id: chapter.id,
    href: chapter.filename,
    text: chapter.title,
    sections: sectionsFromChapterHtml(html),
    // Changes whenever the chapter's text does; annotations compare it to
    // the hash they were anchored against (annotations-anchor.js).
    contentHash,
  }));
  const tocHtml = buildTocHtml(config, tocChapters, log);
  const tocPage = tocPageHtml(templateHtml, tocHtml, config.title || "Table of Contents");
  fs.writeFileSync(
    path.join(versionOutDir, "index.html"),
    insertChapterModuleScripts(tocPage, [], systemVersion, systemFilesBase),
    "utf8",
  );
  log(`  Wrote ${logPrefix}index.html`);

  // currentVersion tells annotations which variant of a multi-version book
  // they were made in.
  const bookJsonInfo = {
    ...config,
    ...(skillsJson ? { skills: skillsJson } : {}),
    ...(allVersionNames.length > 1 ? { currentVersion: versionName } : {}),
  };
  fs.writeFileSync(path.join(versionOutDir, "book.json"), buildBookJson(bookJsonInfo, tocChapters), "utf8");
  log(`  Wrote ${logPrefix}book.json`);

  const { fileCount: assessmentCount } = await buildAssessmentFiles(bookDir, versionOutDir, log);

  const searchPageCount = await buildPagefindIndex(versionOutDir, log);

  return { chapterCount: writtenCount, assessmentCount, searchPageCount };
}

/**
 * Builds a book's full static site (chapter pages, index.html, book.json,
 * assessments/*.json) into outDir, ready to deploy as-is to Cloudflare
 * Pages. Every book declares config.json's "versions" object; with exactly
 * one version, it's written flat into outDir (published at the book's bare
 * appSlug); with more than one, each version gets its own outDir/<versionName>
 * subfolder (published at appSlug/<versionName>) plus a simple version-chooser
 * index.html at outDir's root, since deploying outDir as-is otherwise leaves
 * the bare appSlug URL with nothing to serve.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} outDir - Absolute path to write the built site into.
 * @param {(text: string) => void} log - Output sink for progress lines.
 * @param {string[]} [chapterBases] - Source chapter bases to (re)build, from a
 *   picker selection. Applies across every version being built.
 * @param {{standalone?: boolean, strictAudioHost?: boolean}} [options] - standalone: the site will be
 *   staged at its own *.pages.dev origin, see systemFilesBaseFor.
 *   strictAudioHost: stop when the app can't say where the book's clips are
 *   served from (a publish), rather than assuming R2 (see audioHost.js).
 */
async function buildStaticSite(bookDir, config, outDir, log, chapterBases, options = {}) {
  const systemVersion = systemVersionFor(config);
  const systemFilesBase = systemFilesBaseFor(bookDir, systemVersion, log, options.standalone);
  const rawTemplate = await loadTemplateHtml(bookDir, systemVersion, systemFilesBase, log);
  const templateHtml = rawTemplate
    .replace("{{BOOK_TITLE}}", config.title || "Availabooks")
    .replaceAll("{{SYSTEM_VERSION}}", systemVersion)
    .replaceAll("{{SYSTEM_FILES_BASE}}", systemFilesBase);
  const allVersionNames = versionNames(config);
  const flat = allVersionNames.length === 1;
  fs.mkdirSync(outDir, { recursive: true });

  // Where readers load clips from (audioHost.js). Clips served from Pages go
  // once at the deployment root, so a versioned book's pages (one folder
  // down) reach them with "../audio/".
  const audioHost = await resolveBuildAudioHost(audioSlugFor(bookDir), { strict: options.strictAudioHost }, log);
  const audio = { clipBase: audioHost === "pages" ? (flat ? "audio/" : "../audio/") : null, clipIds: new Set() };

  let chapterCount = 0;
  let assessmentCount = 0;
  for (const versionName of allVersionNames) {
    const versionOutDir = flat ? outDir : path.join(outDir, versionName);
    const result = await buildOneVersion(
      bookDir, config, templateHtml, versionOutDir, versionName, allVersionNames, chapterBases,
      systemVersion, systemFilesBase, log, audio,
    );
    chapterCount += result.chapterCount;
    assessmentCount += result.assessmentCount;
  }
  // Each version gets its own Pagefind index (built at the end of
  // buildOneVersion, into versionOutDir/pagefind/) rather than one shared
  // index across the whole book — versions can have different chapter
  // filenames/content, and system.js's searchBook() loads the index via a
  // page-relative "./pagefind/pagefind.js" import, which only resolves
  // correctly when the index sits next to the chapter pages it covers.

  if (!flat) {
    const links = allVersionNames
      .map((name) => `<div class="book-chapter"><a href="${name}/index.html">${name}</a></div>`)
      .join("\n");
    const chooserHtml = `<div class="book-title">${config.title || ""}</div>\n<div class="book-toc"><div class="book-chapters">\n${links}\n</div></div>`;
    const chooserPage = tocPageHtml(templateHtml, chooserHtml, config.title || "Choose a version");
    fs.writeFileSync(
      path.join(outDir, "index.html"),
      insertChapterModuleScripts(chooserPage, [], systemVersion, systemFilesBase),
      "utf8",
    );
    log("  Wrote index.html (version chooser)");
  }

  if (audioHost === "pages") {
    const { copied, total, missing } = await copyClipsIntoSite(bookDir, config, outDir, audio.clipIds, log);
    log(`  Audio served from this site: ${total} clip(s) in audio/ (${copied} new)`);
    if (missing.length) {
      log(`  Warning: ${missing.length} clip(s) aren't recorded yet, so readers' players will look for them in R2: ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? ", ..." : ""}`);
    }
  } else {
    removeSiteClips(outDir);
  }

  writeSystemRedirects(outDir, systemVersion, Boolean(config.audioEnabled) && audioHost === "r2");
  log("  Wrote _redirects");

  return { chapterCount, assessmentCount, outDir };
}

module.exports = {
  chapterPageHtml,
  tocPageHtml,
  buildStaticSite,
  actAudioNeeded,
};
