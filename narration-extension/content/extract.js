// Runs on https://availabooks.com/* chapter pages. Reads the same
// #audio-manifest tag audio-player.js consumes (see
// tools/author/core/html.js's injectChapterAudio/paragraphHashId) and
// returns each narratable element's stable id + text. Does not scrape the
// DOM to build the list itself — the manifest is the authoritative,
// ordered list per CHROME_EXTENSION_AUDIO_INTEGRATION.md, and covers more
// than just <p> tags (headings, callouts as one unit each, and a top-level
// list's individual <li>s each as their own unit).

/**
 * The book slug is the first path segment, e.g.
 * "/interpretation/1.html" -> "interpretation".
 */
function currentBookSlug() {
  const segment = location.pathname.split("/").filter(Boolean)[0];
  return segment || null;
}

/**
 * Chapter display title for the popup — the page's own title span (see
 * tools/system-files template.html's id="title") when present, else
 * document.title.
 */
function currentChapterTitle() {
  const titleSpan = document.getElementById("title");
  const text = titleSpan ? titleSpan.textContent.trim() : "";
  return text || document.title;
}

// Callout labels ("Note: ", "Caution: ", ...) are injected purely via CSS
// ::before content on each callout type's own class (see
// tools/system-files/{dev,stable}/css.css) — never real DOM text, so
// .textContent alone never sees them. Kept as literal copies of those CSS
// strings (trailing space included) rather than derived from the class
// name, since e.g. .term's label is "Term: " but the class is "term" —
// close enough to derive, but literal copies can't silently drift out of
// sync with a css.css wording change without this comment being the one
// place both live.
const CALLOUT_LABELS = {
  note: "Note: ",
  tip: "Tip: ",
  term: "Term: ",
  caution: "Caution: ",
  review: "Review: ",
};

// Also CSS-only: the "After completing this lesson..." lead-in before a
// .learning callout's objectives list (css.css's `.objectives::before`).
// The source CSS string has no trailing space (a block-level layout break
// provides the visual separation instead) — added here since flattening to
// plain text has no such break.
const OBJECTIVES_LABEL = "After completing this lesson, the successful student will be able to: ";

// Tags whose own flattened text is one narration "paragraph" — hitting one
// of these stops further descent (its own nested inline markup, e.g. <em>/
// <a>/<sup>, stays merged into one continuous sentence, not fragmented).
// Anything else (DIV, BLOCKQUOTE, UL/OL, ...) is just a container: recurse
// into its children looking for these instead.
const PARAGRAPH_TAGS = new Set(["P", "LI", "H1", "H2", "H3", "H4", "H5", "H6"]);

/**
 * Collects one narration-paragraph string per block-level element (or bare
 * text run) found under `node`, in document order, appending to `out`. See
 * PARAGRAPH_TAGS for what counts as a paragraph boundary — e.g. a callout's
 * blockquote with two <p>s, or a list nested inside a callout with several
 * <li>s, each becomes its own entry rather than one another run together.
 * (A *top-level* list's <li>s are each their own manifest entry/clip
 * already — see html.js's injectChapterAudio — so this function is only
 * ever called with a single <li> as `node` for those, which the
 * PARAGRAPH_TAGS check below handles as one atomic paragraph.)
 * @param {Node} node
 * @param {string[]} out
 */
function collectParagraphs(node, out) {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent.trim();
    if (text) out.push(text);
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return; // comments, etc.
  }
  // A long paragraph narrated in parts: each part is one run of text.
  if (PARAGRAPH_TAGS.has(node.tagName) || node.classList.contains("audio-chunk")) {
    const text = node.textContent.replace(/\s+/g, " ").trim();
    if (text) out.push(text);
    return;
  }
  for (const child of node.childNodes) {
    collectParagraphs(child, out);
  }
}

/**
 * An element's narration text, adjusted so a clone (never the live page)
 * matches what a reader actually sees/reads before flattening to plain
 * text:
 * - Inline footnote reference markers (Pandoc's
 *   `<a class="footnote-ref"><sup>1</sup></a>`) are removed — unlike the
 *   footnotes *section* itself (excluded entirely from the manifest), a
 *   footnote *reference* sits inline inside whatever paragraph cites it, so
 *   a plain .textContent read would hand Revoicer "...as noted.1 The
 *   next..." with a bare digit mid-sentence.
 * - CSS-only callout/objectives labels (see above) are reinserted as real
 *   text nodes at the same position their ::before counterpart would
 *   render, so they end up narrated too.
 * - When the element's text actually comes from more than one underlying
 *   block (a callout with several <p>s in its blockquote, a list's several
 *   <li>s, a .learning block's heading text plus its objectives list, a
 *   section heading's number separate from its title), each one becomes its
 *   own paragraph, joined with a paragraph break — rather than a single
 *   .textContent flatten running them all together.
 * @param {Element} el
 */
function narrationTextFor(el) {
  const clone = el.cloneNode(true);
  clone.querySelectorAll(".footnote-ref").forEach((ref) => ref.remove());

  // Section headings render as e.g. "8.3 Consent Matters" — the number is
  // its own <span class="header-section-number">, a sibling of the plain
  // title text, both inside one heading tag. A heading is one of our
  // PARAGRAPH_TAGS (atomic — collectParagraphs never descends into it), so
  // splitting the number from the title has to happen here, before that:
  // pull the number out as its own paragraph, then let collectParagraphs
  // handle whatever text is left in the (now-shorter) heading as usual.
  const paragraphs = [];
  const sectionNumberEl = clone.querySelector(".header-section-number");
  if (sectionNumberEl) {
    const numberText = sectionNumberEl.textContent.trim();
    sectionNumberEl.remove();
    if (numberText) {
      paragraphs.push(numberText);
    }
  }

  for (const [className, label] of Object.entries(CALLOUT_LABELS)) {
    if (clone.classList.contains(className)) {
      const firstParagraph = clone.querySelector("blockquote p:first-child");
      if (firstParagraph) {
        firstParagraph.prepend(document.createTextNode(label));
      }
    }
  }

  const objectivesEl = clone.querySelector(".objectives");
  if (objectivesEl) {
    objectivesEl.prepend(document.createTextNode(OBJECTIVES_LABEL));
  }

  collectParagraphs(clone, paragraphs);
  return paragraphs.length > 0 ? paragraphs.join("\n\n") : clone.textContent.trim().replace(/\s+/g, " ");
}

// Classes that make an element a "callout" for selection purposes: the
// note/tip/term/caution/review boxes (CALLOUT_LABELS) plus the chapter-
// opening .learning objectives box — the set of narratable elements a
// producer might want to batch-select separately from ordinary body text.
const CALLOUT_CLASSES = new Set([...Object.keys(CALLOUT_LABELS), "learning"]);

// Section headings (H2-H6) and figures also belong to the "Callouts"
// batch-select. H1 is excluded since it's always the chapter's own
// auto-generated title (see html.js's injectChapterAudio), never authored
// content worth a separate selection pass. A <figure> is pandoc's wrapper
// for both a formal, numbered figure and a plain solo image with alt text
// (image.js's implicit_figures note) — either way it's one narratable unit
// of image + <figcaption>, i.e. an "image/figure caption" in producer terms.
const CALLOUT_TAGS = new Set(["H2", "H3", "H4", "H5", "H6", "FIGURE"]);

/**
 * Whether a narratable element belongs to the "Callouts" selection: a
 * CALLOUT_CLASSES box or a CALLOUT_TAGS element.
 * @param {Element} el
 */
function isCalloutElement(el) {
  if (CALLOUT_TAGS.has(el.tagName)) return true;
  for (const className of CALLOUT_CLASSES) {
    if (el.classList.contains(className)) return true;
  }
  return false;
}

/**
 * Reads #audio-manifest and resolves each entry's text from the DOM.
 * Returns null when the page has no manifest at all (book isn't
 * audioEnabled, or this chapter has zero narratable elements). Ids live in
 * a `data-audio-id` attribute, not the plain `id` attribute — headings
 * already use `id` for anchor navigation, so audio ids are kept separate to
 * avoid colliding with that.
 */
function extractNarrationItems() {
  const manifestEl = document.getElementById("audio-manifest");
  if (!manifestEl) {
    return null;
  }

  /** @type {{id: string, src: string}[]} */
  let manifest;
  try {
    manifest = JSON.parse(manifestEl.textContent);
  } catch {
    return null;
  }
  if (!Array.isArray(manifest) || manifest.length === 0) {
    return null;
  }

  return manifest.map(({ id }) => {
    const el = document.querySelector(`[data-audio-id="${CSS.escape(id)}"]`);
    return {
      id,
      text: el ? narrationTextFor(el) : "",
      isCallout: el ? isCalloutElement(el) : false,
    };
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "AVAILABOOKS_EXTRACT") {
    return undefined;
  }

  const slug = currentBookSlug();
  const items = extractNarrationItems();

  if (!slug || !items) {
    sendResponse({ ok: false, reason: !slug ? "no-slug" : "no-manifest" });
    return undefined;
  }

  sendResponse({
    ok: true,
    slug,
    chapterTitle: currentChapterTitle(),
    url: location.href,
    items,
  });
  return undefined;
});
