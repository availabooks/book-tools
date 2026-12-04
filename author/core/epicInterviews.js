const fs = require("fs");
const path = require("path");

const { convertMarkdownToHtml } = require("./pandoc");
const { listChapters, sourceBaseForChapterId } = require("./book");

// Interview practice pages live on EPIC, not in the book. Each interview is
// one file, interviews/<id>.md, holding the whole `::: {.interview #<id> …}`
// block (and optionally a `title:` in YAML front matter). The chapter keeps
// only an empty `::: {.interview #<id>}` block, which interview.js turns into
// a link to the EPIC page plus the box where the reader pastes the debrief
// card. The build never ships interviews/, so the persona, the facts the
// interviewee holds back, and the record stay off the chapter page.
//
// Publishing sends each file's HTML to EPIC with a grant the Availabooks app
// signs for the book's owners (app/src/epic/grant.ts). EPIC stores it
// unlisted at /interviews/<appSlug>/<id>/.

const EPIC_ORIGIN = "https://epic.availabooks.com";
const BOOK_ORIGIN = "https://availabooks.com";
const INTERVIEW_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;

/** Absolute paths of the book's interview files, as [{ id, file }]. */
function listInterviewFiles(bookDir) {
  const dir = path.join(bookDir, "interviews");
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs.readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => ({ id: name.slice(0, -3), file: path.join(dir, name) }));
}

/** The front matter's `title:`, or "" when there is none. */
function interviewTitle(markdownText) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdownText);
  const line = front && /^title:\s*(.+)$/m.exec(front[1]);
  return line ? line[1].trim().replace(/^(["'])(.*)\1$/, "$2") : "";
}

/** The ids of every `.interview` block in a chapter's markdown. */
function interviewIdsIn(markdownText) {
  const ids = [];
  for (const match of markdownText.matchAll(/^:::+\s*\{([^}]*)\}/gm)) {
    const attrs = match[1];
    const id = /(?:^|\s)#([A-Za-z0-9_-]+)/.exec(attrs);
    if (/(?:^|\s)\.interview(?:\s|$)/.test(attrs) && id) {
      ids.push(id[1]);
    }
  }
  return ids;
}

/**
 * The published URL of the chapter whose markdown has the interview's block,
 * or "" when no chapter in the default version has it.
 * @param {string} bookDir
 * @param {object} config - Parsed config.json.
 * @param {string} id - The interview's id.
 */
function chapterUrlFor(bookDir, config, id) {
  const chapters = (config.versions && config.versions.default && config.versions.default.chapters) || [];
  for (const chapter of chapters) {
    let base;
    try {
      base = sourceBaseForChapterId(bookDir, chapter.id);
    } catch {
      continue;
    }
    const text = fs.readFileSync(path.join(bookDir, "chapters", `${base}.md`), "utf8");
    if (interviewIdsIn(text).includes(id)) {
      return `${BOOK_ORIGIN}/${config.appSlug}/${chapter.filename.replace(/\.html$/, "")}`;
    }
  }
  return "";
}

/** Pandoc's HTML for an interview file, trimmed to its div.interview. */
function interviewDivHtml(html, id) {
  const trimmed = html.trim();
  const opening = new RegExp(`^<div id="${id}" class="[^"]*\\binterview\\b`);
  if (!opening.test(trimmed)) {
    throw new Error(`interviews/${id}.md must hold one block that starts ::: {.interview #${id} …}`);
  }
  return trimmed;
}

/**
 * Chapter interview blocks that have no interviews/<id>.md, so their link
 * would lead to a page EPIC doesn't have.
 */
function unpublishableLinks(bookDir) {
  const files = new Set(listInterviewFiles(bookDir).map(({ id }) => id));
  const missing = [];
  for (const base of listChapters(bookDir)) {
    const text = fs.readFileSync(path.join(bookDir, "chapters", `${base}.md`), "utf8");
    for (const match of text.matchAll(/^:::+\s*\{([^}]*)\}\s*\r?\n:::+\s*$/gm)) {
      const [id] = interviewIdsIn(match[0]);
      if (id && !files.has(id)) {
        missing.push(`${base}.md: #${id}`);
      }
    }
  }
  return missing;
}

/**
 * Each interviews/<id>.md as the body EPIC's PUT /api/interviews/<book>/<id>
 * takes ({ title, book_title, chapter_url, system, html }). An interview that
 * can't be rendered is reported in `failures` instead.
 * @param {string} bookDir
 * @param {object} config - Parsed config.json.
 * @param {(text: string) => void} log
 * @returns {Promise<{ interviews: { id: string, body: object }[], failures: { id: string, message: string }[] }>}
 */
async function renderInterviews(bookDir, config, log) {
  const interviews = [];
  const failures = [];
  for (const { id, file } of listInterviewFiles(bookDir)) {
    try {
      if (!INTERVIEW_ID.test(id)) {
        throw new Error("the file name must be the interview's id: letters, digits, - and _.");
      }
      const markdown = fs.readFileSync(file, "utf8");
      const html = interviewDivHtml(await convertMarkdownToHtml(markdown, 0), id);
      const chapterUrl = chapterUrlFor(bookDir, config, id);
      if (!chapterUrl) {
        log(`  Warning: no chapter has a ::: {.interview #${id}} block, so the EPIC page won't link back to one.`);
      }
      interviews.push({
        id,
        body: {
          title: interviewTitle(markdown) || "Interview practice",
          book_title: config.title || "",
          chapter_url: chapterUrl,
          // the same rule as staticSite.js's systemVersionFor
          system: config.system === "stable" ? "stable" : "dev",
          html,
        },
      });
    } catch (error) {
      failures.push({ id, message: error.message || String(error) });
    }
  }
  return { interviews, failures };
}

/**
 * Publishes every interviews/<id>.md to EPIC. Resolves to the pages'
 * URLs; rejects when any interview couldn't be published.
 * @param {string} bookDir
 * @param {object} config - Parsed config.json.
 * @param {(text: string) => void} log
 */
async function publishInterviews(bookDir, config, log) {
  const files = listInterviewFiles(bookDir);
  for (const link of unpublishableLinks(bookDir)) {
    log(`  Warning: ${link} links to an interview with no interviews/ file, so its EPIC page won't exist.`);
  }
  if (!files.length) {
    return [];
  }
  const book = config.appSlug;
  if (!book) {
    throw new Error("config.json needs an appSlug before interviews can be published to EPIC.");
  }

  log(`\nPublishing ${files.length} interview(s) to EPIC...`);
  // loaded here so Node tests can use the rest of this file without VS Code
  const authClient = require("./authClient");
  const grant = await authClient.requestEpicGrant(book, log);
  const { interviews, failures: renderFailures } = await renderInterviews(bookDir, config, log);
  const failures = [];
  for (const { id, message } of renderFailures) {
    failures.push(id);
    log(`  ${id}: not published. ${message}`);
  }
  const urls = [];
  for (const { id, body } of interviews) {
    try {
      const response = await fetch(`${EPIC_ORIGIN}/api/interviews/${book}/${id}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${grant.exp}.${grant.sig}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(result.error || `EPIC answered ${response.status}.`);
      }
      const url = new URL(result.url, EPIC_ORIGIN).href;
      urls.push(url);
      log(`  ${id}: ${url}`);
    } catch (error) {
      failures.push(id);
      log(`  ${id}: not published. ${error.message || error}`);
    }
  }
  if (failures.length) {
    throw new Error(`Couldn't publish ${failures.length} interview(s) to EPIC: ${failures.join(", ")}.`);
  }
  return urls;
}

module.exports = {
  listInterviewFiles,
  interviewTitle,
  interviewIdsIn,
  chapterUrlFor,
  interviewDivHtml,
  unpublishableLinks,
  renderInterviews,
  publishInterviews,
};
