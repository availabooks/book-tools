const fs = require("fs");
const path = require("path");
const { Jimp } = require("jimp");

// Longest side an added image is allowed to keep, in pixels -- past this, a
// straight-from-camera/phone photo is far larger than any book page will
// ever display it, so it's downscaled on the way in rather than shipping
// (and having every reader download) the original resolution.
const MAX_IMAGE_DIMENSION = 2000;

// Skipped by downscaling (but still copied in as-is): .svg is vector (Jimp
// can't read it at all -- falls into readAsImage's own catch below anyway),
// and .gif is usually animated, where a naive resize would collapse it to a
// single frame.
const NEVER_DOWNSCALE_EXTENSIONS = new Set([".svg", ".gif"]);

/**
 * True when dir directly contains a config.json (i.e. is a book folder).
 * @param {string} dir - Candidate absolute directory path.
 */
function isBookFolder(dir) {
  try {
    return fs.statSync(dir).isDirectory() && fs.existsSync(path.join(dir, "config.json"));
  } catch {
    return false;
  }
}

/**
 * Display label for a book folder: its config.json title, falling back to
 * the folder name when there's no title (or no readable config.json).
 * @param {string} dir - Absolute path to a book folder.
 * @param {string} folderName - That folder's own basename, used as a fallback.
 */
function bookLabel(dir, folderName) {
  const config = readConfig(dir);
  return (config && config.title) || folderName;
}

/**
 * Book folders directly inside dir (its immediate subdirectories).
 * @param {string} dir - Absolute directory path.
 */
function booksDirectlyIn(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const books = [];
  for (const name of names.sort()) {
    const bookPath = path.join(dir, name);
    if (isBookFolder(bookPath)) {
      books.push({ label: bookLabel(bookPath, name), path: bookPath });
    }
  }
  return books;
}

/**
 * Book folders visible from an open workspace folder: itself; its immediate
 * subdirectories (for a workspace opened one level above several books); or
 * the immediate subdirectories of a "books" folder inside it.
 * @param {string} workspaceFolderPath - Absolute path of an open workspace folder.
 */
function booksInWorkspaceFolder(workspaceFolderPath) {
  if (isBookFolder(workspaceFolderPath)) {
    const name = path.basename(workspaceFolderPath);
    return [{ label: bookLabel(workspaceFolderPath, name), path: workspaceFolderPath }];
  }
  return [
    ...booksDirectlyIn(workspaceFolderPath),
    ...booksDirectlyIn(path.join(workspaceFolderPath, "books")),
  ];
}

/**
 * All book folders discoverable across the given workspace folders.
 * @param {string[]} workspaceFolderPaths - Absolute paths of open workspace folders.
 */
function findBooks(workspaceFolderPaths) {
  const books = [];
  const seen = new Set();
  for (const folderPath of workspaceFolderPaths) {
    for (const book of booksInWorkspaceFolder(folderPath)) {
      if (!seen.has(book.path)) {
        seen.add(book.path);
        books.push(book);
      }
    }
  }
  return books;
}

/**
 * The monorepo root directory for a book: the directory containing the
 * "books" folder (or, for a book opened as its own workspace folder with no
 * "books" wrapper, the book folder's own parent) — the same level as "tools".
 * @param {string} bookDir - Absolute path to a book folder.
 */
function repoRootFor(bookDir) {
  const parent = path.dirname(bookDir);
  return path.basename(parent) === "books" ? path.dirname(parent) : parent;
}

/**
 * The root directory a book's build outputs live under: "local" inside
 * repoRootFor(bookDir). Everything under here — manuscript/, draft/, and the
 * dev/stable system-files junctions — is local build/preview output,
 * gitignored as a whole rather than piece by piece.
 * @param {string} bookDir - Absolute path to a book folder.
 */
function outputRootFor(bookDir) {
  return path.join(repoRootFor(bookDir), "local");
}

/**
 * Absolute path to a book's manuscript-branch build output:
 * <root>/local/manuscript/<bookName>, not nested inside the book folder.
 * This is the only output ever deployed to Cloudflare Pages (see
 * staticDeploy.js) — "local" here just means "gitignored build output", not
 * "local-only": deploy reads from this same folder.
 * @param {string} bookDir - Absolute path to a book folder.
 */
function manuscriptOutDirFor(bookDir) {
  return path.join(outputRootFor(bookDir), "manuscript", path.basename(bookDir));
}

/**
 * Absolute path to one author's draft-branch build output:
 * <root>/local/draft/<firstName-lastName>/<bookName> — a sister of
 * "manuscript" inside local/, one folder per author holding all of that
 * author's books. Local preview only; never deployed. Takes the draft branch name directly
 * (e.g. "draft-gove-allen") rather than firstName/lastName — the folder
 * segment is just that branch name with its "draft-" prefix stripped, since
 * draftBranchNameFor (git.js) already slugs firstName/lastName the same way.
 * @param {string} bookDir - Absolute path to a book folder.
 * @param {string} draftBranch - e.g. "draft-gove-allen".
 */
function draftOutDirForBranch(bookDir, draftBranch) {
  const folderName = draftBranch.replace(/^draft-/, "");
  return path.join(outputRootFor(bookDir), "draft", folderName, path.basename(bookDir));
}

/**
 * Chapter bases (the "1" in 1.md, or "01-welcome" in 01-welcome.md) for a
 * book folder, sorted naturally (numeric-aware, so "2" sorts before "10").
 * Chapters live in the book folder's "chapters" subdirectory.
 * @param {string} bookDir - Absolute path to a book folder.
 */
function listChapters(bookDir) {
  let names;
  try {
    names = fs.readdirSync(path.join(bookDir, "chapters"));
  } catch {
    return [];
  }
  const bases = [];
  for (const name of names) {
    const match = /^(.+)\.md$/i.exec(name);
    if (match) {
      bases.push(match[1]);
    }
  }
  return bases.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
}

/**
 * Chapter bases (from listChapters) rearranged into an author's own saved
 * display order -- purely a sidebar viewing preference, unrelated to chapter
 * numbering or config.json. Saved bases that still exist keep their saved
 * order; any file not in savedOrder (e.g. a newly added chapter) follows at
 * the end in listChapters' natural order; saved bases whose file is gone are
 * dropped.
 * @param {string[]} bases - Chapter bases, from listChapters.
 * @param {string[] | undefined} savedOrder - Previously saved display order.
 */
function orderChapters(bases, savedOrder) {
  if (!Array.isArray(savedOrder) || savedOrder.length === 0) {
    return bases;
  }
  const existing = new Set(bases);
  const ordered = savedOrder.filter((base, index) => existing.has(base) && savedOrder.indexOf(base) === index);
  const placed = new Set(ordered);
  return ordered.concat(bases.filter((base) => !placed.has(base)));
}

/**
 * A saved chapter display order (see orderChapters) with oldBase swapped for
 * newBase in place, so a renamed chapter file keeps its position in the
 * sidebar list instead of dropping to the end.
 * @param {string[] | undefined} savedOrder - Previously saved display order.
 * @param {string} oldBase - Chapter file base before the rename.
 * @param {string} newBase - Chapter file base after the rename.
 */
function renameInChapterOrder(savedOrder, oldBase, newBase) {
  if (!Array.isArray(savedOrder)) {
    return savedOrder;
  }
  return savedOrder.map((base) => (base === oldBase ? newBase : base));
}

// workspaceState (not a file in the book) since the sidebar's chapter order
// is one author's own viewing preference, not book content co-authors should
// see diffs for. Stored as { [bookDir]: string[] }.
const CHAPTER_ORDER_KEY = "authorTools.chapterOrder";

/**
 * An author's saved sidebar chapter order for a book (see orderChapters), or
 * undefined if they've never reordered it.
 * @param {{ workspaceState: { get: (key: string) => any } }} context - The extension context.
 * @param {string} bookDir - Absolute path to a book folder.
 */
function getChapterOrder(context, bookDir) {
  const all = context.workspaceState.get(CHAPTER_ORDER_KEY) || {};
  return all[bookDir];
}

/**
 * Saves an author's sidebar chapter order for a book.
 * @param {{ workspaceState: { get: (key: string) => any, update: (key: string, value: any) => Thenable<void> } }} context - The extension context.
 * @param {string} bookDir - Absolute path to a book folder.
 * @param {string[]} order - Chapter bases, in display order.
 */
function setChapterOrder(context, bookDir, order) {
  const all = { ...(context.workspaceState.get(CHAPTER_ORDER_KEY) || {}) };
  all[bookDir] = order;
  return context.workspaceState.update(CHAPTER_ORDER_KEY, all);
}

// A solo `![alt](src)` immediately followed by a pandoc bracketed attribute
// list carrying a `#fig:some-id` (see chapterMarkdownExtensions/image.js's
// own IMAGE_ATTRS_RE, which this deliberately keeps simpler than -- it only
// needs the alt text and the figure id, not width/height/title, since this
// runs over another chapter's raw markdown text server-side, for the
// cross-chapter "Figure ref" picker, not over a live editor document).
const FORMAL_FIGURE_RE = /!\[([^\]]*)\]\([^)]*\)\s*\{[^}]*#fig:([a-z0-9-]+)[^}]*\}/gi;

/**
 * Every formal (numbered) figure in a chapter's raw markdown text, in
 * document order -- id and caption only. Used to populate the "Figure ref"
 * picker's figure list for a chapter *other* than the one currently open in
 * the editor (chapterEditor.js), where formalFigures() in
 * media/chapterEditorPanel.js -- which scans the live TipTap document -- has
 * no access to that other chapter's content.
 * @param {string} markdownText - Full markdown file contents.
 */
function listFormalFigures(markdownText) {
  const figures = [];
  FORMAL_FIGURE_RE.lastIndex = 0;
  let match;
  while ((match = FORMAL_FIGURE_RE.exec(markdownText))) {
    const [, alt, figureId] = match;
    figures.push({ figureId, label: alt.trim() || `(untitled figure ${figureId})` });
  }
  return figures;
}

/**
 * The source chapter base (e.g. "01-welcome", for chapters/01-welcome.md) for
 * a version chapter's id (e.g. "welcome") — matched by suffix, since a
 * version's chapters are declared by id in config.json while source files
 * keep their own numeric-prefixed names.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} chapterId - A version chapter's id, from config.json.
 */
function sourceBaseForChapterId(bookDir, chapterId) {
  const bases = listChapters(bookDir);
  const match = bases.find((base) => base === chapterId) || bases.find((base) => base.endsWith(chapterId));
  if (!match) {
    throw new Error(`No chapter file in ${bookDir}'s chapters/ folder ends with id '${chapterId}'.`);
  }
  return match;
}

/**
 * Absolute path to the book folder containing a chapter file, given the
 * chapter file's own absolute path -- inverts the fixed
 * "<bookDir>/chapters/<file>.md" layout listChapters (above) assumes.
 * chapterEditor.js's ChapterEditorProvider needs this because
 * resolveCustomTextEditor is only ever handed a vscode.Uri for the chapter
 * file itself, not the bookDir/config an ordinary function call could pass
 * in directly.
 * @param {string} chapterFilePath - Absolute path to a chapter .md file.
 */
function bookDirForChapterFile(chapterFilePath) {
  return path.dirname(path.dirname(chapterFilePath));
}

/**
 * Filenames directly inside a book's assessments/ folder, sorted.
 * @param {string} bookDir - Absolute path to a book folder.
 */
function listAssessments(bookDir) {
  const assessmentsDir = path.join(bookDir, "assessments");
  let names;
  try {
    names = fs.readdirSync(assessmentsDir);
  } catch {
    return [];
  }
  return names.filter((name) => {
    try {
      return fs.statSync(path.join(assessmentsDir, name)).isFile();
    } catch {
      return false;
    }
  }).sort();
}

/**
 * Filename/title pairs for every assessment in a book's assessments/ folder,
 * sorted by filename — for a UI that lists assignments by their title rather
 * than their opaque id-based filename. Falls back to the filename itself
 * when a file can't be parsed or has no title, so a bad file still shows up
 * rather than silently vanishing from the list.
 * @param {string} bookDir - Absolute path to a book folder.
 */
function listAssessmentsWithTitles(bookDir) {
  return listAssessments(bookDir).map((fileName) => {
    let title;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(bookDir, "assessments", fileName), "utf8"));
      title = data.title;
    } catch {
      title = undefined;
    }
    return { fileName, title: title || fileName };
  });
}

/**
 * Filenames directly inside a book's images/ folder, sorted — sister folder
 * to chapters/ and assessments/, referenced from chapter markdown as
 * "images/<fileName>" (see chapterMarkdownExtensions/image.js's resolveSrc
 * and staticSite.js's per-version copy).
 * @param {string} bookDir - Absolute path to a book folder.
 */
function listImages(bookDir) {
  const imagesDir = path.join(bookDir, "images");
  let names;
  try {
    names = fs.readdirSync(imagesDir);
  } catch {
    return [];
  }
  return names.filter((name) => {
    try {
      return fs.statSync(path.join(imagesDir, name)).isFile();
    } catch {
      return false;
    }
  }).sort();
}

/**
 * Downscales sourcePath into destPath if it's a raster image wider or taller
 * than MAX_IMAGE_DIMENSION, preserving aspect ratio -- returns true if it did
 * (destPath was written). Returns false (destPath untouched) for a format
 * Jimp can't decode (e.g. .svg), one of NEVER_DOWNSCALE_EXTENSIONS, or one
 * already within the size limit; callers fall back to a plain copy.
 * @param {string} sourcePath - Absolute path to the source image file.
 * @param {string} destPath - Absolute path to write the downscaled image to.
 * @param {(text: string) => void} [log] - Output sink for a progress line.
 */
async function downscaleIfNeeded(sourcePath, destPath, log) {
  if (NEVER_DOWNSCALE_EXTENSIONS.has(path.extname(sourcePath).toLowerCase())) {
    return false;
  }
  let image;
  try {
    image = await Jimp.read(sourcePath);
  } catch {
    return false;
  }
  const { width, height } = image.bitmap;
  if (width <= MAX_IMAGE_DIMENSION && height <= MAX_IMAGE_DIMENSION) {
    return false;
  }
  image.resize(width >= height ? { w: MAX_IMAGE_DIMENSION } : { h: MAX_IMAGE_DIMENSION });
  await image.write(destPath);
  if (log) {
    log(`  Downscaled ${path.basename(sourcePath)} from ${width}x${height} to ${image.bitmap.width}x${image.bitmap.height}.`);
  }
  return true;
}

/**
 * Copies an external image file into a book's images/ folder (creating it if
 * needed), keeping its original file name unless that would clobber an
 * existing image -- in which case a "-2", "-3", ... suffix is inserted
 * before the extension until the name is free. A raster image wider or
 * taller than MAX_IMAGE_DIMENSION is downscaled to fit on the way in (see
 * downscaleIfNeeded); anything else (already within the limit, a vector/
 * animated format, or a file Jimp can't decode) is copied through as-is.
 * Returns the resulting file name (not a full path) so callers can build its
 * "images/<fileName>" markdown reference.
 * @param {string} bookDir - Absolute path to a book folder.
 * @param {string} sourcePath - Absolute path to the image file being added.
 * @param {(text: string) => void} [log] - Output sink for a progress line.
 */
async function addImageToBook(bookDir, sourcePath, log) {
  const imagesDir = path.join(bookDir, "images");
  fs.mkdirSync(imagesDir, { recursive: true });
  const ext = path.extname(sourcePath);
  const base = path.basename(sourcePath, ext);
  let destName = `${base}${ext}`;
  let suffix = 2;
  while (fs.existsSync(path.join(imagesDir, destName))) {
    destName = `${base}-${suffix}${ext}`;
    suffix += 1;
  }
  const destPath = path.join(imagesDir, destName);
  const downscaled = await downscaleIfNeeded(sourcePath, destPath, log);
  if (!downscaled) {
    fs.copyFileSync(sourcePath, destPath);
  }
  return destName;
}

/**
 * A book's accepted-word list for the chapter editor's spell checker
 * (dictionary.json, sibling to config.json) -- shared per-book rather than
 * per-author, since the words involved (proper nouns, place names, period
 * terms) are properties of the book's own content, not personal preference,
 * and every collaborator editing that book's chapters should see the same
 * ones as accepted. Empty (not an error) if the file doesn't exist yet --
 * every book had no custom words before this feature existed.
 * @param {string} bookDir - Absolute path to a book folder.
 */
function readDictionary(bookDir) {
  try {
    const raw = fs.readFileSync(path.join(bookDir, "dictionary.json"), "utf8");
    const words = JSON.parse(raw);
    return Array.isArray(words) ? words : [];
  } catch {
    return [];
  }
}

/**
 * Adds a word to a book's dictionary.json (creating it if needed), sorted
 * and deduped (case-insensitively, keeping the first-seen casing) so the
 * file stays a clean, low-churn diff for collaborators. Returns the full
 * updated word list.
 * @param {string} bookDir - Absolute path to a book folder.
 * @param {string} word
 */
function addDictionaryWord(bookDir, word) {
  const trimmed = (word || "").trim();
  const words = readDictionary(bookDir);
  if (trimmed && !words.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())) {
    words.push(trimmed);
  }
  words.sort((a, b) => a.localeCompare(b));
  fs.writeFileSync(path.join(bookDir, "dictionary.json"), `${JSON.stringify(words, null, 2)}\n`, "utf8");
  return words;
}

/**
 * Reads a book's config.json, or null if it cannot be parsed.
 * @param {string} bookDir - Absolute path to a book folder.
 */
function readConfig(bookDir) {
  try {
    const raw = fs.readFileSync(path.join(bookDir, "config.json"), "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Names of a book's published versions (config.json's "versions" object
 * keys), in declaration order — empty for a book with no "versions"
 * property, which still builds/publishes as a single flat site.
 * @param {object} config - Parsed config.json.
 */
function versionNames(config) {
  return config.versions ? Object.keys(config.versions) : [];
}

/**
 * After renaming a chapter file from oldBase to newBase, the id of a
 * config.json version chapter that no longer matches the new file name (so
 * it would silently lose its title and drop out of the build) — or
 * undefined if every version chapter that matched oldBase also matches
 * newBase.
 * @param {object} config - Parsed config.json.
 * @param {string} oldBase - Chapter file base before the rename.
 * @param {string} newBase - Chapter file base after the rename.
 */
function strandedChapterId(config, oldBase, newBase) {
  for (const name of versionNames(config)) {
    const chapters = config.versions[name].chapters || [];
    for (const chapter of chapters) {
      const matchedOld = chapter.id === oldBase || oldBase.endsWith(chapter.id);
      const matchesNew = chapter.id === newBase || newBase.endsWith(chapter.id);
      if (matchedOld && !matchesNew) {
        return chapter.id;
      }
    }
  }
  return undefined;
}

/**
 * Validates a proposed chapter file base name (no extension) for a book:
 * non-empty, filesystem-safe characters only, and not already used by
 * another chapter. Returns an error message, or null if the name is valid.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} proposedBase - Candidate file base name.
 * @param {string} [excludeBase] - The chapter's own current base, so
 *   leaving the name unchanged isn't flagged as a collision with itself.
 */
function validateChapterBaseName(bookDir, proposedBase, excludeBase) {
  const trimmed = (proposedBase || "").trim();
  if (!trimmed) {
    return "Enter a file name.";
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(trimmed)) {
    return "Use only letters, numbers, dots, hyphens, and underscores.";
  }
  const existing = new Set(listChapters(bookDir));
  if (excludeBase) {
    existing.delete(excludeBase);
  }
  if (existing.has(trimmed)) {
    return "A chapter with that name already exists.";
  }
  return null;
}

module.exports = {
  findBooks,
  repoRootFor,
  outputRootFor,
  manuscriptOutDirFor,
  draftOutDirForBranch,
  listChapters,
  orderChapters,
  renameInChapterOrder,
  getChapterOrder,
  setChapterOrder,
  listFormalFigures,
  sourceBaseForChapterId,
  bookDirForChapterFile,
  listAssessments,
  listAssessmentsWithTitles,
  listImages,
  addImageToBook,
  readDictionary,
  addDictionaryWord,
  readConfig,
  versionNames,
  strandedChapterId,
  validateChapterBaseName,
};
