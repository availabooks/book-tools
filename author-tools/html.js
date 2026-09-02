const path = require("path");
const cheerio = require("cheerio");
const { decodeHTML } = require("entities");

const POST_BODY_OPEN_TAG = /<div\b[^>]*\bclass=(["'])[^"']*\bpost-body\b[^"']*\1[^>]*>/i;
const DIV_TAG = /<div\b[^>]*>|<\/div>/gi;

/**
 * Marks the start of the theme's per-post title span, e.g.
 * `<h1 class='post-title entry-title' ...><span id='title'>2. Understanding
 * SQL</span></h1>`. Lives just outside the post-body div (in splitAroundPost's
 * `before`), so it's chapter-specific chrome, not part of `content`.
 */
const TITLE_SPAN_MARKER = "id='title'>";

/**
 * Reads the text currently inside a page's id='title' span, or null if the
 * page has no such span.
 * @param {string} html - Full page HTML.
 */
function getTitleSpanText(html) {
  const markerIndex = html.indexOf(TITLE_SPAN_MARKER);
  if (markerIndex === -1) {
    return null;
  }
  const afterMarker = html.slice(markerIndex + TITLE_SPAN_MARKER.length);
  const closingSpanIndex = afterMarker.indexOf("</span>");
  return closingSpanIndex === -1 ? null : afterMarker.slice(0, closingSpanIndex);
}

/**
 * Returns html with the text inside its id='title' span replaced by newTitle.
 * No-op (returns html unchanged) if the page has no such span.
 * @param {string} html - Full page HTML.
 * @param {string} newTitle - Replacement title text.
 */
function setTitleSpanText(html, newTitle) {
  const markerIndex = html.indexOf(TITLE_SPAN_MARKER);
  if (markerIndex === -1) {
    return html;
  }
  const before = html.slice(0, markerIndex);
  const afterMarker = html.slice(markerIndex + TITLE_SPAN_MARKER.length);
  const closingSpanIndex = afterMarker.indexOf("</span>");
  const after = closingSpanIndex === -1 ? afterMarker : afterMarker.slice(closingSpanIndex + "</span>".length);
  return `${before}${TITLE_SPAN_MARKER}${newTitle}</span>${after}`;
}

/**
 * Loads an HTML fragment the way BeautifulSoup('html.parser') would: no
 * auto-inserted <html>/<head>/<body> wrapper.
 * @param {string} html - HTML (a full chapter body, not a full document).
 */
function loadFragment(html) {
  return cheerio.load(html, {}, false);
}

/**
 * staticSiteTemplate.html's marker for where a page's own chapter-module
 * <script> tags go, in its <head> — see insertChapterModuleScripts.
 */
const CHAPTER_MODULE_SCRIPTS_PLACEHOLDER = "<!--CHAPTER_MODULE_SCRIPTS-->";

/**
 * Replaces the CHAPTER_MODULE_SCRIPTS_PLACEHOLDER marker in a built page
 * with one deferred <script> tag per module name declared in that chapter's
 * frontmatter (see markdown.js's chapterModules) — matching the template's
 * own {{SYSTEM_VERSION}}/{{SYSTEM_FILES_BASE}} substitution so module
 * scripts load from the same system-files version and base as
 * system.js/css.css. Empty moduleNames just removes the marker.
 * @param {string} html - Full page HTML containing the marker.
 * @param {string[]} moduleNames - Module names to load for this page.
 * @param {string} systemVersion - "dev" or "stable" — this book's
 *   config.json "system" field.
 * @param {string} systemFilesBase - "" (root-relative) or the production
 *   origin, see staticSite.js's systemFilesBaseFor.
 */
function insertChapterModuleScripts(html, moduleNames, systemVersion, systemFilesBase) {
  const scriptsHtml = moduleNames
    .map((name) => `<script src="${systemFilesBase}/${systemVersion}/${name}.js" defer></script>`)
    .join("\n");
  return html.replace(CHAPTER_MODULE_SCRIPTS_PLACEHOLDER, scriptsHtml);
}

/**
 * Chapter title text from its first H1, with pandoc's own -N section-number
 * prefix (a number and a space) stripped off.
 * @param {string} html - Generated chapter HTML.
 */
function chapterDisplayTitle(html) {
  const $ = loadFragment(html);
  const h1Text = $("h1").first().text();
  const firstSpace = h1Text.indexOf(" ");
  return firstSpace === -1 ? "" : h1Text.slice(firstSpace + 1);
}

/**
 * Chapter display title from its first H1, e.g. "1. Becoming an Electrician".
 * @param {string} html - Generated chapter HTML.
 * @param {string} chapterBase - Chapter id without extension, e.g. '1'.
 */
function getTitle(html, chapterBase) {
  return `${chapterBase}. ${chapterDisplayTitle(html)}`;
}

/**
 * Prepends an `<h1>` with headingText as the first element of a chapter's
 * body content, e.g. "Lesson 1: Becoming an Electrician".
 * @param {string} html - Generated chapter HTML.
 * @param {string} headingText - Full chapter name for the heading.
 */
function prependChapterHeading(html, headingText) {
  const $ = loadFragment(html);
  const $heading = $("<h1></h1>").text(headingText);
  $.root().prepend($heading);
  return $.html();
}

/**
 * Chapter display title for the TOC (without the leading 'N. ' blog title prefix).
 * @param {string} html - Generated chapter HTML.
 * @param {string} chapterBase - Chapter id without extension.
 */
function chapterTitleForToc(html, chapterBase) {
  const fullTitle = getTitle(html, chapterBase);
  const prefix = `${chapterBase}. `;
  const stripped = fullTitle.startsWith(prefix) ? fullTitle.slice(prefix.length) : fullTitle;
  return stripped.replace(/\s+/g, " ").trim();
}

/**
 * Collects h2 headings as TOC section entries.
 * @param {string} html - Generated chapter HTML.
 */
function sectionsFromChapterHtml(html) {
  const $ = loadFragment(html);
  const sections = [];
  $("h2").each((_, el) => {
    const $heading = $(el);
    const id = $heading.attr("id");
    if (!id) {
      return;
    }
    const text = $heading.text().replace(/\s+/g, " ").trim();
    sections.push({ text, id });
  });
  return sections;
}

/**
 * Injects a clickable AI-prompt affordance into each div.ai-conversation's
 * first blockquote, sourced from the div's data-prompt attribute.
 * @param {string} html - Chapter HTML that may contain ai-conversation divs.
 */
function makeAiConversation(html) {
  const $ = loadFragment(html);
  const aiDivs = $("div.ai-conversation");
  if (aiDivs.length === 0) {
    return html;
  }
  aiDivs.each((_, el) => {
    const $aiDiv = $(el);
    const $blockquote = $aiDiv.find("blockquote").first();
    if ($blockquote.length === 0) {
      return;
    }
    const $promptDiv = $('<div class="ai-prompt"></div>');
    const $textSpan = $('<span class="ai-prompt-text"></span>').text($aiDiv.attr("data-prompt") || "");
    const $xSpan = $(
      '<span class="ai-prompt-x material-symbols-outlined" onclick="copyThisPrompt(event)">send</span>',
    );
    $promptDiv.append($textSpan).append($xSpan);
    $blockquote.prepend($promptDiv);
  });
  return $.html();
}

/**
 * Runs post-conversion HTML preprocessing. Currently just the AI-conversation
 * prompt injection; mirrors tools/utils.py's runPreProcess.
 * @param {string} html - Chapter HTML fresh from pandoc.
 */
function runPreProcess(html) {
  return makeAiConversation(html);
}

/**
 * Removes every <div> whose class list includes any of classNames. Used by
 * the versioned static-site build (see staticSite.js) to drop content meant
 * only for a sibling version — e.g. a `<div class="beta">` block is stripped
 * out when building the "alpha" version.
 * @param {string} html - Chapter HTML.
 * @param {string[]} classNames - Class names to strip divs for.
 */
function removeDivsWithAnyClass(html, classNames) {
  if (classNames.length === 0) {
    return html;
  }
  const $ = loadFragment(html);
  $("div").each((_, el) => {
    const $div = $(el);
    if (classNames.some((name) => $div.hasClass(name))) {
      $div.remove();
    }
  });
  return $.html();
}

/**
 * A version chapter's display number, derived from its own published
 * filename rather than its position in the list, e.g. "2.html" -> "2".
 * @param {string} filename - A version chapter's filename, from config.json.
 */
function chapterNumberFromFilename(filename) {
  return path.basename(filename, path.extname(filename));
}

/**
 * Rewrites each `class="book-link"` anchor for one built version of a book.
 * Such a link comes out of pandoc as `<a class="book-link" href="chapter-id">
 * link text</a>` (from markdown `[link text](chapter-id){.book-link}`) — its
 * href is a bare chapter id, not a real filename. This replaces that href
 * with the target chapter's filename plus a "#"-anchor generated from the
 * link's own text, and prefixes the link text with the target chapter's
 * number (its published filename, e.g. "2.html" -> "2"), label and title,
 * e.g. "Chapter 2. Your First Lines of Code: link text". Anchors whose href
 * doesn't match any chapter in versionChapters are left untouched.
 * @param {string} html - Chapter HTML.
 * @param {string} chapterLabel - config.json's chapterLabel (e.g. "Chapter").
 * @param {{id: string, title: string, filename: string}[]} versionChapters - This version's chapter list, from config.json.
 */
function rewriteBookLinks(html, chapterLabel, versionChapters) {
  const $ = loadFragment(html);
  $("a.book-link").each((_, el) => {
    const $link = $(el);
    const targetId = ($link.attr("href") || "").trim();
    const target = versionChapters.find((chapter) => chapter.id === targetId);
    if (!target) {
      return;
    }
    const linkText = $link.text();
    const anchor = linkText.trim().toLowerCase().replace(/\s+/g, "-");
    const chapterNumber = chapterNumberFromFilename(target.filename);
    $link.attr("href", `${target.filename}#${anchor}`);
    $link.text(`${chapterLabel} ${chapterNumber}. ${target.title}: ${linkText}`);
  });
  return $.html();
}

/**
 * Normalizes HTML so local generation can be compared to the Blogger feed's content.
 * @param {string} htmlText - Raw HTML string.
 */
function normalizeHtmlForCompare(htmlText) {
  const text = htmlText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return decodeHTML(text).trim();
}

/**
 * True when local and remote chapter HTML match after normalization.
 * @param {string} localHtml - HTML generated from markdown.
 * @param {string} remoteHtml - content.$t from the chapter feed entry.
 */
function htmlContentEquals(localHtml, remoteHtml) {
  return normalizeHtmlForCompare(localHtml) === normalizeHtmlForCompare(remoteHtml);
}

/**
 * Splits a full Blogger page into the template chrome before the post, the
 * post itself, and the chrome after, using the theme's
 * `<div class='post-body ...'>...</div>` as the post boundary (found by
 * brace-matching nested divs, since Blogger's own markup nests divs inside
 * it). Every chapter page shares the same before/after chrome; only the post
 * differs. `content` is the whole post-body div, tags included, so its own
 * per-post attributes (e.g. data-post-id) travel with it rather than getting
 * overwritten by another chapter's. Returns null when no post-body div is found.
 * @param {string} html - Full downloaded chapter page HTML.
 */
function splitAroundPost(html) {
  const openMatch = POST_BODY_OPEN_TAG.exec(html);
  if (!openMatch) {
    return null;
  }
  const startIndex = openMatch.index;
  DIV_TAG.lastIndex = startIndex;
  let depth = 0;
  let match;
  while ((match = DIV_TAG.exec(html))) {
    if (match[0].toLowerCase() === "</div>") {
      depth -= 1;
      if (depth === 0) {
        const endIndex = match.index + match[0].length;
        return { before: html.slice(0, startIndex), content: html.slice(startIndex, endIndex), after: html.slice(endIndex) };
      }
    } else {
      depth += 1;
    }
  }
  return null;
}

/**
 * Reassembles a page from template chrome and the post-body block, inverse of splitAroundPost.
 * @param {string} before - Chrome before the post-body div.
 * @param {string} content - The post-body div, tags included.
 * @param {string} after - Chrome after the post-body div.
 */
function joinAroundPost(before, content, after) {
  return `${before}${content}${after}`;
}

/**
 * Swaps the inner HTML of a post-body div (as returned in splitAroundPost's
 * `content`) while keeping its own opening/closing tags — and so its own
 * data-post-id and similar per-post attributes — intact.
 * @param {string} postBodyBlock - The post-body div, tags included.
 * @param {string} newInnerHtml - Replacement HTML for everything between its tags.
 */
function replacePostBodyContent(postBodyBlock, newInnerHtml) {
  const openTagEnd = postBodyBlock.indexOf(">") + 1;
  return `${postBodyBlock.slice(0, openTagEnd)}${newInnerHtml}</div>`;
}

module.exports = {
  loadFragment,
  CHAPTER_MODULE_SCRIPTS_PLACEHOLDER,
  insertChapterModuleScripts,
  getTitle,
  chapterDisplayTitle,
  prependChapterHeading,
  getTitleSpanText,
  setTitleSpanText,
  chapterTitleForToc,
  sectionsFromChapterHtml,
  makeAiConversation,
  runPreProcess,
  removeDivsWithAnyClass,
  chapterNumberFromFilename,
  rewriteBookLinks,
  normalizeHtmlForCompare,
  htmlContentEquals,
  splitAroundPost,
  joinAroundPost,
  replacePostBodyContent,
  TITLE_SPAN_MARKER,
};
