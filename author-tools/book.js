const fs = require("fs");
const path = require("path");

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
 * The root directory a book's build outputs live under: "local" inside the
 * directory containing the "books" folder (or, for a book opened as its own
 * workspace folder with no "books" wrapper, "local" inside the book folder's
 * own parent). Everything under here — manuscript/, draft/, and the dev/
 * stable system-files junctions — is local build/preview output, gitignored
 * as a whole rather than piece by piece.
 * @param {string} bookDir - Absolute path to a book folder.
 */
function outputRootFor(bookDir) {
  const parent = path.dirname(bookDir);
  const root = path.basename(parent) === "books" ? path.dirname(parent) : parent;
  return path.join(root, "local");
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
  outputRootFor,
  manuscriptOutDirFor,
  draftOutDirForBranch,
  listChapters,
  listAssessments,
  listAssessmentsWithTitles,
  readConfig,
  versionNames,
  strandedChapterId,
  validateChapterBaseName,
};
