const cheerio = require("cheerio");
const { decodeHTML } = require("entities");

/**
 * Loads an HTML fragment the way BeautifulSoup('html.parser') would: no
 * auto-inserted <html>/<head>/<body> wrapper.
 * @param {string} html - HTML (a full chapter body, not a full document).
 */
function loadFragment(html) {
  return cheerio.load(html, {}, false);
}

/**
 * Chapter display title from its first H1, e.g. "1. Becoming an Electrician".
 * Pandoc's -N prefixes the H1 text with its own section number and a space;
 * this drops that and substitutes chapterBase + ". " instead.
 * @param {string} html - Generated chapter HTML.
 * @param {string} chapterBase - Chapter id without extension, e.g. '1'.
 */
function getTitle(html, chapterBase) {
  const $ = loadFragment(html);
  const h1Text = $("h1").first().text();
  const firstSpace = h1Text.indexOf(" ");
  const rest = firstSpace === -1 ? "" : h1Text.slice(firstSpace + 1);
  return `${chapterBase}. ${rest}`;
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

module.exports = {
  loadFragment,
  getTitle,
  chapterTitleForToc,
  sectionsFromChapterHtml,
  makeAiConversation,
  runPreProcess,
  normalizeHtmlForCompare,
  htmlContentEquals,
};
