// Where a book's narration clips are served from: "r2" (the app's /audio
// route, the default, and the working copy while narration is edited) or
// "pages" (copied into the book's own Cloudflare Pages site at each build,
// where serving them costs nothing). The choice is kept by the app
// (GET/PUT /audio/<slug>/hosting) rather than in config.json, so every
// author and every branch builds the same way.
//
// Clip srcs in the pages never change (/audio/<slug>/<id>.mp3, which the
// narration tools read). A book served from Pages also gets
// <meta name="availabooks-clip-base">, and audio-player.js / tutor.js then
// load <clip-base><id>.mp3 from the book's own site, falling back to R2.

const fs = require("fs");
const path = require("path");

const authClient = require("./authClient");
const { outputRootFor, versionNames, manuscriptOutDirFor } = require("./book");
const { APP_ORIGIN, PUBLIC_SITE_ORIGIN, fetchSiteChapters, clipUrl } = require("./narration");

// Cloudflare Pages' file limit for one deployment on the Free plan.
const PAGES_FILE_LIMIT = 20000;

// Every clip path a built page mentions: narration manifest entries, tutor
// lesson steps and chapter acts (the last two inside JSON attributes, which
// leave the path itself unescaped).
const CLIP_PATH_PATTERN = /\/audio\/([_A-Za-z0-9][_A-Za-z0-9-]*)\/([0-9a-z]{4,12}(?:-[0-9]+)?)\.mp3/g;

const DOWNLOAD_CONCURRENCY = 8;

/**
 * A book's clip namespace: its folder name, as html.js's injectChapterAudio uses.
 * @param {string} bookDir - Absolute path to the book folder.
 */
function audioSlugFor(bookDir) {
  return path.basename(bookDir);
}

/**
 * Where downloaded clips are kept between builds: local/audio-cache/<book>,
 * beside the build output and gitignored with it. A clip id never changes
 * meaning, so a cached file is never stale.
 * @param {string} bookDir - Absolute path to the book folder.
 */
function clipCacheDirFor(bookDir) {
  return path.join(outputRootFor(bookDir), "audio-cache", audioSlugFor(bookDir));
}

/**
 * A clip's address on the book's published Pages site.
 * @param {string} appSlug - config.json's appSlug.
 * @param {string} id - Clip id.
 */
function pagesClipUrl(appSlug, id) {
  return `${PUBLIC_SITE_ORIGIN}/${appSlug}/audio/${id}.mp3`;
}

/**
 * The book's hosting setting from the app.
 * @param {string} audioSlug - See audioSlugFor.
 * @returns {Promise<{ host: "r2" | "pages", updatedAt: string | null, version: string | null }>}
 */
async function fetchAudioHosting(audioSlug) {
  const url = `${APP_ORIGIN}/audio/${audioSlug}/hosting`;
  const response = await fetch(url, { cache: "no-store" });
  // An app from before this route existed: no book can be served from Pages there.
  if (response.status === 404) {
    return { host: "r2", updatedAt: null, version: null };
  }
  if (!response.ok) {
    throw new Error(`Could not read where this book's audio is served from (${url}: HTTP ${response.status}).`);
  }
  return response.json();
}

/**
 * The host a build should use. A publish (strict) stops when the setting
 * can't be read, since guessing "r2" could point readers at clips that were
 * removed from R2; a local build warns and uses "r2".
 * @param {string} audioSlug - See audioSlugFor.
 * @param {{ strict?: boolean }} options
 * @param {(text: string) => void} log
 * @returns {Promise<"r2" | "pages">}
 */
async function resolveBuildAudioHost(audioSlug, { strict } = {}, log) {
  try {
    const { host } = await fetchAudioHosting(audioSlug);
    return host === "pages" ? "pages" : "r2";
  } catch (error) {
    if (strict) {
      throw error;
    }
    log(`  Warning: ${error.message} Building with audio served from R2.`);
    return "r2";
  }
}

/**
 * Every clip id named in one page's HTML.
 * @param {string} html - A built chapter page.
 * @param {Set<string>} [into] - Set to add to.
 */
function clipIdsInHtml(html, into = new Set()) {
  for (const match of html.matchAll(CLIP_PATH_PATTERN)) {
    into.add(match[2]);
  }
  return into;
}

/**
 * Runs fn over items, `limit` at a time.
 * @template T
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T) => Promise<void>} fn
 */
async function eachLimited(items, limit, fn) {
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await fn(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * Downloads one clip, or null when it isn't there. A Pages site answers a
 * missing file with an HTML page, so anything not served as audio counts as
 * missing.
 * @param {string} url
 * @returns {Promise<Buffer | null>}
 */
async function downloadClip(url) {
  let response;
  try {
    response = await fetch(url);
  } catch (error) {
    return null;
  }
  const type = response.headers.get("content-type") || "";
  if (!response.ok || !type.startsWith("audio/")) {
    return null;
  }
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Whether a clip is served as audio from a URL, without downloading it.
 * @param {string} url
 */
async function clipServed(url) {
  try {
    const response = await fetch(url, { method: "HEAD" });
    return response.ok && (response.headers.get("content-type") || "").startsWith("audio/");
  } catch (error) {
    return false;
  }
}

/**
 * Puts every clip in `ids` into the local cache, downloading from R2 and,
 * failing that, from the book's Pages site.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} appSlug - config.json's appSlug.
 * @param {Iterable<string>} ids - Clip ids.
 * @param {(text: string) => void} log
 * @returns {Promise<{ cacheDir: string, downloaded: number, missing: string[] }>}
 */
async function ensureCachedClips(bookDir, appSlug, ids, log) {
  const cacheDir = clipCacheDirFor(bookDir);
  fs.mkdirSync(cacheDir, { recursive: true });
  const audioSlug = audioSlugFor(bookDir);
  const needed = [...ids].filter((id) => !fs.existsSync(path.join(cacheDir, `${id}.mp3`)));
  const missing = [];
  let downloaded = 0;
  if (needed.length) {
    log(`  Downloading ${needed.length} clip(s) into ${cacheDir}...`);
  }
  await eachLimited(needed, DOWNLOAD_CONCURRENCY, async (id) => {
    const mp3 = (await downloadClip(clipUrl(audioSlug, id))) || (appSlug ? await downloadClip(pagesClipUrl(appSlug, id)) : null);
    if (!mp3) {
      missing.push(id);
      return;
    }
    // Written under a temporary name first, so a stopped download never
    // leaves a truncated clip that looks cached.
    const target = path.join(cacheDir, `${id}.mp3`);
    fs.writeFileSync(`${target}.part`, mp3);
    fs.renameSync(`${target}.part`, target);
    downloaded += 1;
  });
  return { cacheDir, downloaded, missing };
}

/**
 * Makes outDir/audio/ hold exactly the clips in `ids` (from the cache), for a
 * book served from Pages. A clip that isn't recorded yet is left out and
 * reported; the player falls back to R2 for it.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} outDir - The built site's root (the Pages deployment root).
 * @param {Set<string>} ids - Every clip id the site's pages name.
 * @param {(text: string) => void} log
 * @returns {Promise<{ copied: number, total: number, missing: string[] }>}
 */
async function copyClipsIntoSite(bookDir, config, outDir, ids, log) {
  const { cacheDir, missing } = await ensureCachedClips(bookDir, config.appSlug, ids, log);
  const siteAudioDir = path.join(outDir, "audio");
  fs.mkdirSync(siteAudioDir, { recursive: true });
  const missingSet = new Set(missing);
  let copied = 0;
  for (const id of ids) {
    if (missingSet.has(id)) {
      continue;
    }
    const target = path.join(siteAudioDir, `${id}.mp3`);
    if (!fs.existsSync(target)) {
      fs.copyFileSync(path.join(cacheDir, `${id}.mp3`), target);
      copied += 1;
    }
  }
  // Clips from wording that has since changed.
  for (const name of fs.readdirSync(siteAudioDir)) {
    if (name.endsWith(".mp3") && !ids.has(name.slice(0, -".mp3".length))) {
      fs.unlinkSync(path.join(siteAudioDir, name));
    }
  }
  return { copied, total: ids.size - missing.length, missing };
}

/**
 * Takes the clips out of a built site, for a book served from R2. Only .mp3
 * files are removed, and the folder only when that empties it.
 * @param {string} outDir - The built site's root.
 */
function removeSiteClips(outDir) {
  const siteAudioDir = path.join(outDir, "audio");
  if (!fs.existsSync(siteAudioDir)) {
    return;
  }
  for (const name of fs.readdirSync(siteAudioDir)) {
    if (name.endsWith(".mp3")) {
      fs.unlinkSync(path.join(siteAudioDir, name));
    }
  }
  if (fs.readdirSync(siteAudioDir).length === 0) {
    fs.rmdirSync(siteAudioDir);
  }
}

/**
 * Every clip id the published book's pages name, across all its versions.
 * @param {object} config - Parsed config.json.
 * @returns {Promise<Set<string>>}
 */
async function liveSiteClipIds(config) {
  const root = `${PUBLIC_SITE_ORIGIN}/${config.appSlug}`;
  const names = versionNames(config);
  const bases = names.length > 1 ? names.map((name) => `${root}/${name}`) : [root];
  const ids = new Set();
  for (const base of bases) {
    const chapters = await fetchSiteChapters(base);
    for (const chapter of chapters) {
      const url = `${base}/${chapter.href}`;
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Could not load ${url} (HTTP ${response.status}).`);
      }
      clipIdsInHtml(await response.text(), ids);
    }
  }
  return ids;
}

/**
 * Number of files in the last manuscript build, not counting its clips.
 * @param {string} bookDir - Absolute path to the book folder.
 */
function siteFileCountWithoutClips(bookDir) {
  const outDir = manuscriptOutDirFor(bookDir);
  if (!fs.existsSync(outDir)) {
    return 0;
  }
  let count = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (full !== path.join(outDir, "audio")) {
          walk(full);
        }
      } else {
        count += 1;
      }
    }
  };
  walk(outDir);
  return count;
}

/**
 * Where the book's audio stands: the hosting setting, what the published
 * pages need, and what R2 holds. Needs publish access (for the R2 listing).
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {(text: string) => void} log
 */
async function audioStatus(bookDir, config, log) {
  if (!config.appSlug) {
    throw new Error("config.json is missing 'appSlug'.");
  }
  const audioSlug = audioSlugFor(bookDir);
  const [hosting, liveIds, r2] = await Promise.all([
    fetchAudioHosting(audioSlug),
    liveSiteClipIds(config),
    authClient.listAudioClips(audioSlug, log),
  ]);
  const r2Ids = new Set(r2.clips.map((clip) => clip.id));
  const sizes = new Map(r2.clips.map((clip) => [clip.id, clip.size]));
  const neededInR2 = [...liveIds].filter((id) => r2Ids.has(id));
  const cacheDir = clipCacheDirFor(bookDir);
  const missingFromR2 = [...liveIds].filter((id) => !r2Ids.has(id));
  const missingEverywhere = missingFromR2.filter((id) => !fs.existsSync(path.join(cacheDir, `${id}.mp3`)));
  return {
    audioSlug,
    host: hosting.host,
    hostVersion: hosting.version,
    hostUpdatedAt: hosting.updatedAt,
    liveCount: liveIds.size,
    liveIds,
    liveBytes: neededInR2.reduce((total, id) => total + sizes.get(id), 0),
    r2Count: r2.count,
    r2Bytes: r2.bytes,
    r2Ids,
    missingFromR2,
    missingEverywhere,
  };
}

/**
 * A short plain description of audioStatus's result.
 * @param {Awaited<ReturnType<typeof audioStatus>>} status
 */
function describeStatus(status) {
  const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;
  const where = status.host === "pages"
    ? `Served from Pages · ${status.r2Count ? `R2 copy kept (${status.r2Count} clips, ${mb(status.r2Bytes)})` : "no R2 copy"}`
    : `Served from R2 (${status.r2Count} clips, ${mb(status.r2Bytes)})`;
  const missing = status.missingFromR2.length ? ` · ${status.missingFromR2.length} not recorded` : "";
  return `${where} · published pages use ${status.liveCount} clips${missing}`;
}

/**
 * Switches readers to clips on the book's Pages site, then publishes. Stops
 * first when a clip the published pages use isn't recorded, or when the site
 * would pass Pages' file limit.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {{ dryRun?: boolean, publish: () => Promise<string> }} options -
 *   publish: deploys the book (staticDeploy.js's deployPreview).
 * @param {(text: string) => void} log
 */
async function serveFromPages(bookDir, config, { dryRun, publish }, log) {
  const status = await audioStatus(bookDir, config, log);
  if (status.missingEverywhere.length) {
    throw new Error(
      `${status.missingEverywhere.length} clip(s) the published pages use aren't recorded yet, so this book can't be served from Pages until they are: ${status.missingEverywhere.slice(0, 20).join(", ")}${status.missingEverywhere.length > 20 ? ", ..." : ""}`,
    );
  }
  const files = status.liveCount + siteFileCountWithoutClips(bookDir);
  if (files > PAGES_FILE_LIMIT) {
    throw new Error(`The site would have about ${files} files, more than Cloudflare Pages allows in one deployment (${PAGES_FILE_LIMIT}).`);
  }
  const report = { ...status, files };
  if (dryRun) {
    log(`Ready: ${status.liveCount} clip(s) (${(status.liveBytes / 1e6).toFixed(1)} MB), about ${files} files in the site.`);
    return report;
  }
  if (status.host !== "pages") {
    await authClient.setAudioHosting(status.audioSlug, "pages", status.hostVersion, log);
    log("Readers will load this book's audio from its Pages site after this publish.");
  }
  report.url = await publish();
  return report;
}

/**
 * Switches readers back to clips in R2, then publishes. Stops when R2 is
 * missing clips the published pages use (restore the R2 copy first).
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {{ dryRun?: boolean, publish: () => Promise<string> }} options
 * @param {(text: string) => void} log
 */
async function serveFromR2(bookDir, config, { dryRun, publish }, log) {
  const status = await audioStatus(bookDir, config, log);
  const recoverable = status.missingFromR2.length - status.missingEverywhere.length;
  if (status.host === "pages" && recoverable > 0) {
    throw new Error(`${recoverable} clip(s) the published pages use aren't in R2. Restore the R2 copy first.`);
  }
  if (dryRun) {
    log("Ready to serve this book's audio from R2.");
    return status;
  }
  if (status.host !== "r2") {
    await authClient.setAudioHosting(status.audioSlug, "r2", status.hostVersion, log);
    log("Readers will load this book's audio from R2 after this publish.");
  }
  return { ...status, url: await publish() };
}

/**
 * Deletes the book's clips from R2, once it's served from Pages and the
 * published site really serves every clip its pages use.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {{ dryRun?: boolean }} options
 * @param {(text: string) => void} log
 */
async function removeR2Copy(bookDir, config, { dryRun } = {}, log) {
  const status = await audioStatus(bookDir, config, log);
  if (status.host !== "pages") {
    throw new Error("This book's audio is served from R2. Serve it from Pages (and publish) before removing the R2 copy.");
  }
  if (status.r2Count === 0) {
    log("There is no R2 copy to remove.");
    return { ...status, deleted: 0 };
  }
  log(`Checking that the published site serves all ${status.liveCount} clip(s)...`);
  const notServed = [];
  await eachLimited([...status.liveIds], DOWNLOAD_CONCURRENCY, async (id) => {
    if (!(await clipServed(pagesClipUrl(config.appSlug, id)))) {
      notServed.push(id);
    }
  });
  if (notServed.length) {
    throw new Error(
      `The published site doesn't serve ${notServed.length} clip(s) yet (${notServed.slice(0, 10).join(", ")}${notServed.length > 10 ? ", ..." : ""}). Publish the book again, then retry.`,
    );
  }
  const unused = status.r2Count - status.liveIds.size + status.missingFromR2.length;
  log(`R2 holds ${status.r2Count} clip(s), ${(status.r2Bytes / 1e6).toFixed(1)} MB${unused > 0 ? `, ${unused} of them not used by the published pages (old recordings)` : ""}.`);
  if (dryRun) {
    return { ...status, deleted: 0 };
  }
  const { deleted } = await authClient.removeAllAudioClips(status.audioSlug, log);
  log(`Removed ${deleted} clip(s) from R2.`);
  return { ...status, deleted };
}

/**
 * Puts the clips the published pages use back into R2, from the local cache
 * or the book's Pages site, so the book can be served from R2 or narrated
 * again. Clips already in R2 are skipped.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {{ dryRun?: boolean }} options
 * @param {(text: string) => void} log
 */
async function restoreR2Copy(bookDir, config, { dryRun } = {}, log) {
  const status = await audioStatus(bookDir, config, log);
  const toUpload = status.missingFromR2;
  log(`${toUpload.length} of ${status.liveCount} clip(s) the published pages use are not in R2.`);
  if (dryRun || toUpload.length === 0) {
    return { ...status, uploaded: 0, failed: [] };
  }
  const { cacheDir, missing } = await ensureCachedClips(bookDir, config.appSlug, toUpload, log);
  const missingSet = new Set(missing);
  const failed = [...missing];
  let uploaded = 0;
  await eachLimited(toUpload.filter((id) => !missingSet.has(id)), 4, async (id) => {
    try {
      await authClient.uploadAudioClip(status.audioSlug, id, fs.readFileSync(path.join(cacheDir, `${id}.mp3`)), log);
      uploaded += 1;
      if (uploaded % 100 === 0) {
        log(`  Uploaded ${uploaded} of ${toUpload.length}...`);
      }
    } catch (error) {
      failed.push(id);
    }
  });
  log(`Uploaded ${uploaded} clip(s) to R2${failed.length ? `; ${failed.length} could not be restored (${failed.slice(0, 10).join(", ")}${failed.length > 10 ? ", ..." : ""})` : ""}.`);
  return { ...status, uploaded, failed };
}

module.exports = {
  PAGES_FILE_LIMIT,
  audioSlugFor,
  clipCacheDirFor,
  pagesClipUrl,
  fetchAudioHosting,
  resolveBuildAudioHost,
  clipIdsInHtml,
  copyClipsIntoSite,
  removeSiteClips,
  audioStatus,
  describeStatus,
  serveFromPages,
  serveFromR2,
  removeR2Copy,
  restoreR2Copy,
};
