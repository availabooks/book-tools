const fs = require("fs");
const path = require("path");

const { BETA_WORKFLOW, BETA_WORKFLOW_PATH } = require("./ciWorkflow");

// Same shape as staticDeploy.js's PROJECT_NAME_PATTERN — this slug doubles
// as config.json's appSlug and feeds the default pagesProjectName.
const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

// The org's single Cloudflare account id — identical today across every
// existing book's config.json (see books/js and books/sql).
const DEFAULT_CLOUDFLARE_ACCOUNT_ID = "56ae4ee353abdf6d3abb11acc10c1041";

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

// Opens a brand-new book's AGENTS.md: the first AI session interviews the
// author, then drafts one summary file per chapter. Books that already have
// chapters (an older book getting its first AGENTS.md) don't get this.
const PLANNING_INTERVIEW = `## Start here: plan the book with the author

This book is brand new. Before doing anything else, interview the author, then make a first pass at the book by creating its chapter files. Remove this section once that's done.

### 1. Interview the author

Ask these questions in conversation, one or two at a time, and follow up where an answer is vague. Don't guess at an answer the author hasn't given.

1. **Title.** Is the title above the one they want, or a working title? Is there a subtitle?
2. **Description.** What will the book cover? Who is it for, and what should a reader be able to do after reading it?
3. **Chapters.** About how many chapters should it have? Do they already have a list of topics or an outline (if it's in a file, ask where)?
4. **Class.** Will the book support a particular class? If so, which one, at what level, and how many weeks does the class run? Should the chapters map to the weeks (for example, one chapter a week, or some weeks with two)?
5. **AI.** How should AI be used in the book? For example, as a topic the book teaches, as a recurring sidebar, as exercises where readers work with an AI tool, or not at all. Are there rules for how readers should and shouldn't use AI?

Before moving on, read the answers back to the author as a short summary and ask them to confirm or correct it.

### 2. Make the first pass: one file per chapter

Build the book's chapter files from the interview, without writing the chapters themselves yet.

- Create one file per chapter in \`chapters/\`, named with a two-digit number and a short slug (\`01-introduction.md\`, \`02-market-structure.md\`, ...), and delete the placeholder chapter the book started with.
- In each file, write a summary of what that chapter will cover: its main topics in the order they'll appear, three to five draft learning objectives, where AI comes into the chapter (following the author's answer), and, if the book supports a class, which week it belongs to. Use \`##\` headings only for the planned sections, never a \`#\` heading.
- List every chapter in \`config.json\` under \`versions.default.chapters\`, in order, each with an \`id\` (the file's slug, such as \`"introduction"\`), a \`title\` and a \`filename\` (\`"1.html"\`, \`"2.html"\`, ...). Add the \`versions\` key if it isn't there, and remove the placeholder chapter's entry if there is one.
- Show the author the list of chapters and ask what to change before writing any chapter in full.

### 3. Record the answers here

Fill in "About this book" below from the interview, including the class and its length if there is one. Add a "How to treat AI in the book" section with the author's answer to question 5. Then delete this "Start here" section.

`;

/**
 * The starter AGENTS.md for a book called `title`. With `interview`, it
 * opens with PLANNING_INTERVIEW for a brand-new book.
 * @param {string} title
 * @param {{ interview?: boolean }} [options]
 */
function agentInstructionsFor(title, { interview = false } = {}) {
  return `# AI instructions for ${title}

${interview ? PLANNING_INTERVIEW : ""}This file is for AI assistants working on this book only. The platform's general rules for writing chapters are in \`tools/system-files/authoring-chapters.md\` in the monorepo (also published at https://availabooks.org/authoring-chapters.md), and they apply here too. Where this file and that one disagree, this file wins for this book.

This file and \`CLAUDE.md\` are not published. The build reads only \`chapters/\`, \`assessments/\` and \`images/\`.

## Tools

If the \`availabooks\` command is installed (\`tools/author/cli\` in the monorepo), use it to work on this book from a terminal. Run \`availabooks agent-guide\` first: it explains the whole workflow (checking, local preview, publishing). \`availabooks guide\` has the chapter conventions, \`availabooks --help\` lists every command, and \`--json\` gives machine-readable output.

## About this book

<!-- Who the book is for, what it covers, and its tone. -->

## Conventions

<!-- Rules for this book: terminology, chapter structure, recurring examples, files to treat as reference, and things never to do. -->
`;
}

/**
 * Writes AGENTS.md and CLAUDE.md into bookDir, leaving either one alone if
 * it already exists. Pass `interview` for a brand-new book (see
 * agentInstructionsFor).
 * @param {string} bookDir
 * @param {string} title
 * @param {{ interview?: boolean }} [options]
 */
function writeAgentInstructions(bookDir, title, options) {
  const files = [
    [AGENTS_FILE, agentInstructionsFor(title, options)],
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
  writeAgentInstructions(bookDir, title, { interview: true });
  // The beta on GitHub Pages (ciWorkflow.js); publish.yml is added by the first publish.
  const betaPath = path.join(bookDir, ...BETA_WORKFLOW_PATH.split("/"));
  fs.mkdirSync(path.dirname(betaPath), { recursive: true });
  fs.writeFileSync(betaPath, BETA_WORKFLOW, "utf8");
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
 * The files of a brand-new book's stub, by repo-relative path: config.json
 * plus one chapter that just says "Coming soon.", plus AGENTS.md (opening
 * with the planning interview) and CLAUDE.md.
 *
 * Unlike scaffoldBook, this declares a "default" version listing the
 * chapter (the same shape martin/ and lowth/ use), so the stub publishes
 * as "Chapter 1: Coming Soon" rather than a bare filename.
 * @param {{ title: string, slug: string, authors: string[] }} options
 * @returns {Record<string, string>}
 */
function newBookStubFiles({ title, slug, authors }) {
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
  return {
    "config.json": JSON.stringify(config, null, 2) + "\n",
    [`chapters/${STUB_CHAPTER_FILE}`]: STUB_CHAPTER_BODY,
    [AGENTS_FILE]: agentInstructionsFor(title, { interview: true }),
    [CLAUDE_FILE]: CLAUDE_BODY,
    [BETA_WORKFLOW_PATH]: BETA_WORKFLOW,
  };
}

// Stands in for each value in newBookTemplate.
const TEMPLATE_PLACEHOLDERS = { title: "{{title}}", slug: "{{slug}}", author: "{{author}}" };

/**
 * newBookStubFiles with placeholders, as author/shared/new-book.json, which
 * the Availabooks app's authoring connector reads from this repository so it
 * starts books with exactly these files instead of keeping its own copy
 * (author/core/scripts/write-new-book-template.js writes it; a test checks
 * it's current).
 */
function newBookTemplate() {
  return {
    $comment:
      "Generated from tools/author/core/bookScaffold.js (newBookStubFiles) by author/core/scripts/write-new-book-template.js; don't edit by hand. " +
      "A new book's files by path. Replace {{title}}, {{slug}} and {{author}} (the first author's full name); in .json files, with the value JSON-escaped.",
    files: newBookStubFiles({
      title: TEMPLATE_PLACEHOLDERS.title,
      slug: TEMPLATE_PLACEHOLDERS.slug,
      authors: [TEMPLATE_PLACEHOLDERS.author],
    }),
  };
}

/**
 * Writes an admin's "New Availabook" stub (newBookStubFiles) into bookDir
 * (created if needed). Throws rather than overwrite an existing
 * config.json; leaves an existing AGENTS.md or CLAUDE.md alone.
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
  for (const [relative, text] of Object.entries(newBookStubFiles({ title, slug, authors }))) {
    const filePath = path.join(bookDir, relative);
    if ((relative === AGENTS_FILE || relative === CLAUDE_FILE) && fs.existsSync(filePath)) continue;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, text, "utf8");
  }
}

module.exports = {
  SLUG_PATTERN,
  AVAILABOOKS_ORG,
  scaffoldBook,
  slugFromTitle,
  writeBookStub,
  newBookStubFiles,
  newBookTemplate,
  agentInstructionsFor,
  writeAgentInstructions,
  resolveCloneUrl,
  repoFolderNameFor,
};
