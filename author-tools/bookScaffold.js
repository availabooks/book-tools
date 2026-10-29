const fs = require("fs");
const path = require("path");

// Same shape as staticDeploy.js's PROJECT_NAME_PATTERN — this slug doubles
// as config.json's appSlug and feeds the default pagesProjectName.
const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

// The org's single Cloudflare account id — identical today across every
// existing book's config.json (see books/js and books/sql).
const DEFAULT_CLOUDFLARE_ACCOUNT_ID = "0bfdb544606ce71a8c67be03fabd48ee";

// Every book's repo lives under this GitHub org today (books/js ->
// availabooks/js, books/sql -> availabooks/sql) — the default when "Add
// Book" is given a bare repo name rather than a full owner/repo or URL.
const AVAILABOOKS_ORG = "availabooks";

const PLACEHOLDER_CHAPTER = "# Chapter 1\n\nStart writing here.\n";

// The one placeholder chapter an admin's "New Availabook" stub starts with.
// The static site pairs config.json's chapters with chapters/*.md in sorted
// order (see book.js's listChapters), so "01-" keeps it first, and the
// build adds the "Chapter 1: Coming Soon" heading itself.
const STUB_CHAPTER = { id: "coming-soon", title: "Coming Soon", filename: "1.html" };
const STUB_CHAPTER_FILE = "01-coming-soon.md";
const STUB_CHAPTER_BODY = "Coming soon.\n";

// A book's own instructions for AI assistants. AI tools load AGENTS.md on
// their own, and CLAUDE.md imports it for Claude Code. Neither is published:
// the build reads only chapters/, assessments/ and images/.
const AGENTS_FILE = "AGENTS.md";
const CLAUDE_FILE = "CLAUDE.md";
const CLAUDE_BODY = "@AGENTS.md\n";

/**
 * The starter AGENTS.md for a book called `title`.
 * @param {string} title
 */
function agentInstructionsFor(title) {
  return `# AI instructions for ${title}

This file is for AI assistants working on this book only. The platform's general rules for writing chapters are in \`tools/system-files/authoring-chapters.md\` in the monorepo (also published at https://availabooks-system.pages.dev/authoring-chapters.md), and they apply here too. Where this file and that one disagree, this file wins for this book.

This file and \`CLAUDE.md\` are not published. The build reads only \`chapters/\`, \`assessments/\` and \`images/\`.

## About this book

<!-- Who the book is for, what it covers, and its tone. -->

## Conventions

<!-- Rules for this book: terminology, chapter structure, recurring examples, files to treat as reference, and things never to do. -->
`;
}

/**
 * Writes AGENTS.md and CLAUDE.md into bookDir, leaving either one alone if
 * it already exists.
 * @param {string} bookDir
 * @param {string} title
 */
function writeAgentInstructions(bookDir, title) {
  const files = [
    [AGENTS_FILE, agentInstructionsFor(title)],
    [CLAUDE_FILE, CLAUDE_BODY],
  ];
  for (const [name, body] of files) {
    const filePath = path.join(bookDir, name);
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, body, "utf8");
    }
  }
}

/**
 * Resolves a clone URL from what "Add Book" was given: a full URL or
 * git@ SSH remote used verbatim, an "owner/repo" pair assumed to be on
 * GitHub, or a bare repo name assumed to live under the availabooks org.
 * @param {string} input
 */
function resolveCloneUrl(input) {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input) || input.startsWith("git@")) {
    return input;
  }
  const slugPath = input.includes("/") ? input : `${AVAILABOOKS_ORG}/${input}`;
  return `https://github.com/${slugPath}.git`;
}

/**
 * The local folder name a clone of `input` (see resolveCloneUrl) should
 * use — its bare repo name, with any path prefix and trailing ".git"
 * stripped. Works whether input was a bare name, an "owner/repo" pair, or
 * a full URL.
 * @param {string} input
 */
function repoFolderNameFor(input) {
  return input.replace(/\.git$/i, "").split("/").filter(Boolean).pop();
}

/**
 * Writes a brand-new book's config.json + chapters/1.md (plus AGENTS.md and
 * CLAUDE.md, see writeAgentInstructions) into an empty
 * (or at least book-less) folder. Throws if config.json already exists —
 * never scaffolds over an existing book.
 *
 * No "versions" key: staticSite.js falls back to a chapter's bare filename
 * when a book has no declared versions, so the book builds as a flat
 * single-version site immediately.
 * chapterLabel and system are left unset too, since both already default
 * sensibly ("Chapter", "dev").
 * @param {string} bookDir - Absolute path to the (already cloned, empty) book folder.
 * @param {{ title: string, slug: string, authorName: string }} options
 */
function scaffoldBook(bookDir, { title, slug, authorName }) {
  const configPath = path.join(bookDir, "config.json");
  if (fs.existsSync(configPath)) {
    throw new Error(`${configPath} already exists — this folder is already a book.`);
  }
  if (!SLUG_PATTERN.test(slug)) {
    throw new Error(
      `Invalid book slug '${slug}' — use only lowercase letters, digits, and hyphens (not leading/trailing).`,
    );
  }

  const config = {
    title,
    authors: [authorName],
    appSlug: slug,
    pagesProjectName: `book-${slug}`,
    cloudflareAccountId: DEFAULT_CLOUDFLARE_ACCOUNT_ID,
  };
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8");

  const chaptersDir = path.join(bookDir, "chapters");
  fs.mkdirSync(chaptersDir, { recursive: true });
  fs.writeFileSync(path.join(chaptersDir, "1.md"), PLACEHOLDER_CHAPTER, "utf8");
  writeAgentInstructions(bookDir, title);
}

/**
 * A suggested slug for a title: lowercase, runs of anything but letters and
 * digits collapsed to one hyphen, trimmed to SLUG_PATTERN's 63 characters.
 * @param {string} title
 */
function slugFromTitle(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/, "");
}

/**
 * Writes an admin's "New Availabook" stub — config.json plus one chapter
 * that just says "Coming soon.", plus AGENTS.md and CLAUDE.md — into bookDir
 * (created if needed). Throws
 * rather than overwrite an existing config.json.
 *
 * Unlike scaffoldBook, this declares a "default" version listing the
 * chapter (the same shape martin/ and lowth/ use), so the stub publishes
 * as "Chapter 1: Coming Soon" rather than a bare filename.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {{ title: string, slug: string, authors: string[] }} options
 */
function writeBookStub(bookDir, { title, slug, authors }) {
  if (!SLUG_PATTERN.test(slug)) {
    throw new Error(
      `Invalid book slug '${slug}' — use only lowercase letters, digits, and hyphens (not leading/trailing).`,
    );
  }
  const configPath = path.join(bookDir, "config.json");
  if (fs.existsSync(configPath)) {
    throw new Error(`${configPath} already exists — this folder is already a book.`);
  }

  const config = {
    title,
    authors,
    appSlug: slug,
    pagesProjectName: `book-${slug}`,
    cloudflareAccountId: DEFAULT_CLOUDFLARE_ACCOUNT_ID,
    versions: {
      default: {
        chapters: [STUB_CHAPTER],
      },
    },
  };
  fs.mkdirSync(path.join(bookDir, "chapters"), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(bookDir, "chapters", STUB_CHAPTER_FILE), STUB_CHAPTER_BODY, "utf8");
  writeAgentInstructions(bookDir, title);
}

module.exports = {
  SLUG_PATTERN,
  AVAILABOOKS_ORG,
  scaffoldBook,
  slugFromTitle,
  writeBookStub,
  agentInstructionsFor,
  writeAgentInstructions,
  resolveCloneUrl,
  repoFolderNameFor,
};
