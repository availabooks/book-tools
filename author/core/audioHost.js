// Copying a book's narration clips into its built site, for a site that serves
// them itself (the book's GitHub Pages beta: ci-build --audio pages). The site
// gets audio/<id>.mp3 and <meta name="availabooks-clip-base">, and
// audio-player.js / tutor.js load <clip-base><id>.mp3 from it. availabooks.org
// plays clips from audio.availabooks.org instead (--audio r2, the default).
//
// Clips come from local/audio-cache/<book>, the checkout of the book repo's
// audio branch (audioBranch.js); one it lacks is downloaded from
// audio.availabooks.org.

const fs = require("fs");
const path = require("path");

const { outputRootFor } = require("./book");
const { PUBLIC_SITE_ORIGIN, clipUrl } = require("./narration");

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

module.exports = {
  audioSlugFor,
  clipCacheDirFor,
  pagesClipUrl,
  clipIdsInHtml,
  copyClipsIntoSite,
  removeSiteClips,
};
