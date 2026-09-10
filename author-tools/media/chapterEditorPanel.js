import van from "./van.js";
import { Icon } from "./icons.js";

const vscode = acquireVsCodeApi();
const { button, div, header, input, label, option, p, section, select, span, textarea } = van.tags;

const CALLOUT_CLASSES = ["learning", "objectives", "term", "note", "tip", "caution", "review"];

const baseName = van.state("");
const saveMessage = van.state("");
const saveError = van.state("");
const activePopover = van.state(null); // null | "link" | "bookLink" | "image" | "callout" | "figureRef" | "spellcheck"
const searchOpen = van.state(false);
const searchTerm = van.state("");
const searchStatus = van.state({ current: 0, total: 0 });
const markdownModalOpen = van.state(false);
const markdownModalText = van.state("");
const markdownModalError = van.state("");
// Where, as a character offset into markdownModalText, the textarea's cursor
// should land once it mounts -- computed host-side (chapterEditor.js's
// "getMarkdown" handler, via chapterMarkdown.js's estimateBodyOffset) from
// the live editor's selection at the moment the modal was opened. Plain
// module state rather than a van.state: it's read exactly once, in the
// queueMicrotask right after the textarea mounts, not bound into any render.
let pendingMarkdownOffset = 0;

let editor = null;
let bookLinkChoices = [];
// Chapter id -> {title, figures: [{figureId, label}]} for every OTHER chapter
// in the book (see chapterEditor.js's figureChoicesByChapter) -- the current
// chapter's own figures still come from formalFigures() below, which scans
// the live document instead of this precomputed, possibly-stale snapshot.
let figureChoicesByChapter = {};
let imageChoices = [];
let imagesBaseUri = "";
let dictionaryWords = [];
// Set by the spellcheck extension's onWordClick just before activePopover
// flips to "spellcheck" -- read once by SpellcheckPopover, same module-level-
// handoff pattern as activeImageUploadHandler below.
let pendingSpellHit = null;

/**
 * One toolbar button. `isActive` (optional) is a zero-arg predicate polled
 * on every editor transaction, so pressed-state stays in sync with the
 * cursor without a manual re-render wire-up per button.
 * @param {string} iconName
 * @param {string} title
 * @param {() => void} onclick
 * @param {() => boolean} [isActive]
 */
function ToolbarButton(iconName, title, onclick, isActive) {
  const el = button(
    { type: "button", class: "secondary icon-btn toolbar-btn", title, onclick },
    Icon(iconName),
  );
  if (isActive) {
    el.dataset.activeCheck = "1";
    el._isActive = isActive;
  }
  return el;
}

function TextToolbarButton(label_, title, onclick) {
  return button({ type: "button", class: "secondary toolbar-btn-text", title, onclick }, label_);
}

/**
 * Refreshes every toolbar button's pressed state from the current editor
 * selection. Called after every editor transaction.
 */
function refreshToolbarState(toolbarEl) {
  toolbarEl.querySelectorAll("[data-active-check]").forEach((el) => {
    el.classList.toggle("is-active", Boolean(el._isActive()));
  });
}

/** Closes any open inline popover. */
function closePopover() {
  activePopover.val = null;
}

/**
 * Inline popover row shown below the toolbar for actions that need a bit of
 * input (a URL, a chapter pick, a class name) -- VS Code webviews don't
 * support window.prompt(), so this stands in for it.
 */
function PopoverRow() {
  return div({ class: "editor-popover", hidden: () => activePopover.val === null }, () => {
    switch (activePopover.val) {
      case "link":
        return LinkPopover();
      case "bookLink":
        return BookLinkPopover();
      case "image":
        return ImagePopover();
      case "figureRef":
        return FigureRefPopover();
      case "callout":
        return CalloutPopover();
      case "spellcheck":
        return SpellcheckPopover();
      default:
        return div();
    }
  });
}

function LinkPopover() {
  const existing = editor?.getAttributes("link") || {};
  const urlInput = input({
    type: "text",
    placeholder: "https://…",
    value: existing.bookLink ? "" : existing.href || "",
  });
  const confirm = () => {
    const href = urlInput.value.trim();
    if (href) {
      editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    } else {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
    }
    closePopover();
  };
  urlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") confirm();
    if (e.key === "Escape") closePopover();
  });
  queueMicrotask(() => urlInput.focus());
  return div(
    { class: "popover-row" },
    span({ class: "popover-label" }, "Link URL"),
    urlInput,
    button({ type: "button", onclick: confirm }, "Set"),
    button({ type: "button", class: "secondary", onclick: closePopover }, "Cancel"),
  );
}

function BookLinkPopover() {
  const picker = select(
    { class: "popover-select" },
    option({ value: "" }, "Choose a chapter…"),
    ...bookLinkChoices.map((c) => option({ value: c.id }, c.title || c.id)),
  );
  const confirm = () => {
    const chapter = bookLinkChoices.find((c) => c.id === picker.value);
    if (!chapter) {
      closePopover();
      return;
    }
    const { from, to } = editor.state.selection;
    if (from === to) {
      editor
        .chain()
        .focus()
        .insertContent({
          type: "text",
          text: chapter.title || chapter.id,
          marks: [{ type: "link", attrs: { href: chapter.id, bookLink: true } }],
        })
        .run();
    } else {
      editor.chain().focus().setBookLink(chapter.id).run();
    }
    closePopover();
  };
  return div(
    { class: "popover-row" },
    span({ class: "popover-label" }, "Link to chapter"),
    picker,
    button({ type: "button", onclick: confirm }, "Insert"),
    button({ type: "button", class: "secondary", onclick: closePopover }, "Cancel"),
  );
}

const FIGURE_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/**
 * Every formal figure currently in the document (an image node with a
 * figureId), scanned live off editor state rather than tracked separately --
 * a figure only ever needs to be referenceable within the same chapter (see
 * pandoc.js: pandoc-crossref numbers per chapter, one pandoc call each), so
 * the live doc is always the complete and current answer. `label` is the
 * figure's caption -- what the Figure ref picker shows, since a caption is
 * what an author actually recognizes a figure by, not its id.
 */
function formalFigures() {
  const figures = [];
  editor?.state.doc.descendants((node) => {
    if (node.type.name === "image" && node.attrs.figureId) {
      figures.push({ figureId: node.attrs.figureId, label: node.attrs.alt || `(untitled figure ${node.attrs.figureId})` });
    }
  });
  return figures;
}

/**
 * A short opaque figure id: 4 random alphanumeric characters, not derived
 * from the caption -- a caption can change (retitling a figure shouldn't
 * mean re-typing every reference to it elsewhere), and readers never see
 * the id itself, only pandoc-crossref's own "Figure N" numbering and the
 * caption text a reference is picked by (see formalFigures/FigureRefPopover).
 * Regenerates on any collision with a figure id already in this chapter --
 * astronomically unlikely at 36^4 possibilities, but cheap to guard anyway.
 */
function generateFigureId() {
  const existing = new Set(formalFigures().map((f) => f.figureId));
  let id;
  do {
    id = Array.from({ length: 4 }, () => FIGURE_ID_ALPHABET[Math.floor(Math.random() * FIGURE_ID_ALPHABET.length)]).join("");
  } while (existing.has(id));
  return id;
}

// Set while an ImagePopover is mounted, so the "imageAdded" response (async
// round trip through the extension host's file picker + copy-into-book)
// can add the new file to *this* popover's own picker and select it,
// without inserting it into the document or closing the popover -- "Upload
// new…" only loads the file; Insert (using whatever caption/figure state is
// filled in by then) still does the actual insert.
let activeImageUploadHandler = null;

function ImagePopover() {
  const picker = select(
    { class: "popover-select" },
    option({ value: "" }, imageChoices.length ? "Choose an existing image…" : "(no images in this book yet)"),
    ...imageChoices.map((name) => option({ value: name }, name)),
  );
  const srcInput = input({ type: "text", placeholder: "…or paste an image URL" });
  const captionInput = input({ type: "text", placeholder: "Caption" });
  // Percent of the containing column's width -- left blank, an image renders
  // at its natural size (clamped to 100% by css.css/chapterEditor.css). Only
  // written into the pandoc image attribute list (`{width=NN%}`) when set,
  // same as caption/figureId below.
  const widthInput = input({ type: "number", min: "1", max: "100", placeholder: "Width %", class: "popover-width-input" });
  const formalCheckbox = input({ type: "checkbox" });
  // Generated fresh whenever the checkbox is turned on, not derived from the
  // caption -- the id is never shown to a reader (only pandoc-crossref's own
  // "Figure N" numbering is), and a caption can be reworded later without
  // needing to re-point every reference to this figure elsewhere. Shown
  // read-only, purely so an author can see something changed; not editable.
  let generatedFigureId = null;
  const idDisplay = span({ class: "popover-figure-id", hidden: true });
  formalCheckbox.addEventListener("change", () => {
    idDisplay.hidden = !formalCheckbox.checked;
    if (formalCheckbox.checked) {
      generatedFigureId = generateFigureId();
      idDisplay.textContent = `id: ${generatedFigureId}`;
    } else {
      generatedFigureId = null;
    }
  });
  const confirm = () => {
    const src = picker.value ? `images/${picker.value}` : srcInput.value.trim();
    if (src) {
      const width = widthInput.value.trim() ? `${widthInput.value.trim()}%` : null;
      editor
        .chain()
        .focus()
        .setImage({ src, alt: captionInput.value.trim() || null, figureId: formalCheckbox.checked ? generatedFigureId : null, width })
        .run();
    }
    closePopover();
  };
  const upload = () => {
    vscode.postMessage({ type: "pickImage" });
  };
  activeImageUploadHandler = (fileName) => {
    picker.appendChild(option({ value: fileName }, fileName));
    picker.value = fileName;
  };
  queueMicrotask(() => srcInput.focus());
  return div(
    { class: "popover-row" },
    span({ class: "popover-label" }, "Image"),
    picker,
    srcInput,
    captionInput,
    widthInput,
    label({ class: "popover-checkbox-label" }, formalCheckbox, "Figure"),
    idDisplay,
    button({ type: "button", onclick: confirm }, "Insert"),
    button({ type: "button", class: "secondary", onclick: upload }, "Upload new…"),
    button({ type: "button", class: "secondary", onclick: closePopover }, "Cancel"),
  );
}

/**
 * Formal figures available to reference for a given chapter id -- the
 * current chapter (chapterId falsy) still comes from formalFigures()'s live
 * document scan; any other chapter comes from the precomputed
 * figureChoicesByChapter snapshot (see chapterEditor.js).
 * @param {string|null} chapterId
 */
function figuresForChapter(chapterId) {
  if (!chapterId) {
    return formalFigures();
  }
  return figureChoicesByChapter[chapterId]?.figures || [];
}

function FigureRefPopover() {
  const chapterPicker = select(
    { class: "popover-select" },
    option({ value: "" }, "This chapter"),
    ...Object.entries(figureChoicesByChapter).map(([id, { title }]) => option({ value: id }, title || id)),
  );
  const figurePicker = select({ class: "popover-select" });
  const renderFigureOptions = () => {
    const figures = figuresForChapter(chapterPicker.value || null);
    figurePicker.replaceChildren(
      option({ value: "" }, figures.length ? "Choose a figure…" : "(no formal figures in that chapter yet)"),
      ...figures.map((f) => option({ value: f.figureId }, f.label)),
    );
  };
  renderFigureOptions();
  chapterPicker.addEventListener("change", renderFigureOptions);

  const confirm = () => {
    const chapterId = chapterPicker.value || null;
    const figure = figuresForChapter(chapterId).find((f) => f.figureId === figurePicker.value);
    if (figure) {
      editor.chain().focus().insertFigureRef(figure.figureId, figure.label, chapterId).run();
    }
    closePopover();
  };
  return div(
    { class: "popover-row" },
    span({ class: "popover-label" }, "Reference figure"),
    chapterPicker,
    figurePicker,
    button({ type: "button", onclick: confirm }, "Insert"),
    button({ type: "button", class: "secondary", onclick: closePopover }, "Cancel"),
  );
}

function CalloutPopover() {
  const picker = select({ class: "popover-select" }, ...CALLOUT_CLASSES.map((c) => option({ value: c }, c)));
  const confirm = () => {
    editor.chain().focus().insertCallout(picker.value).run();
    closePopover();
  };
  return div(
    { class: "popover-row" },
    span({ class: "popover-label" }, "Callout"),
    picker,
    button({ type: "button", onclick: confirm }, "Insert"),
    button({ type: "button", class: "secondary", onclick: closePopover }, "Cancel"),
  );
}

/**
 * Shown when the spellcheck extension reports a click on a flagged word (see
 * onWordClick / pendingSpellHit). "Ignore" and "Add to Dictionary" both
 * accept the word into the live editor's spellchecker via the
 * addSpellcheckWord command (so it stops being flagged for the rest of this
 * session either way); "Add to Dictionary" additionally persists it to the
 * book's dictionary.json so every collaborator gets it too.
 */
function SpellcheckPopover() {
  const hit = pendingSpellHit;
  if (!hit) {
    return div();
  }
  const replaceWith = (word) => {
    editor.chain().focus().insertContentAt({ from: hit.from, to: hit.to }, word).run();
    closePopover();
  };
  const ignore = () => {
    editor.commands.addSpellcheckWord(hit.word);
    closePopover();
  };
  const addToDictionary = () => {
    editor.commands.addSpellcheckWord(hit.word);
    dictionaryWords = [...dictionaryWords, hit.word];
    vscode.postMessage({ type: "addDictionaryWord", word: hit.word });
    closePopover();
  };
  return div(
    { class: "popover-row" },
    span({ class: "popover-label" }, `"${hit.word}"`),
    ...(hit.suggestions.length
      ? hit.suggestions.map((s) => button({ type: "button", class: "secondary", onclick: () => replaceWith(s) }, s))
      : [span({ class: "popover-label" }, "(no suggestions)")]),
    button({ type: "button", class: "secondary", onclick: ignore }, "Ignore"),
    button({ type: "button", onclick: addToDictionary }, "Add to Dictionary"),
    button({ type: "button", class: "secondary", onclick: closePopover }, "Cancel"),
  );
}

/** Refreshes searchStatus from the editor's search extension storage. */
function refreshSearchStatus() {
  const { matches, activeIndex } = editor.storage.search;
  searchStatus.val = { current: matches.length ? activeIndex + 1 : 0, total: matches.length };
}

/**
 * Opens the find bar, prefilling it with the current text selection (if
 * any) -- same convention as a browser's or VS Code's own Ctrl+F.
 */
function openSearch() {
  const { from, to, empty } = editor.state.selection;
  const selected = empty ? "" : editor.state.doc.textBetween(from, to, " ");
  searchTerm.val = selected;
  searchOpen.val = true;
  editor.commands.setSearchTerm(selected);
  refreshSearchStatus();
  queueMicrotask(() => {
    const el = document.getElementById("search-bar-input");
    if (el) {
      el.focus();
      el.select();
    }
  });
}

function closeSearch() {
  editor.commands.clearSearch();
  searchOpen.val = false;
  searchTerm.val = "";
  editor.commands.focus();
}

function findNext() {
  editor.commands.findNext();
  refreshSearchStatus();
}

function findPrevious() {
  editor.commands.findPrevious();
  refreshSearchStatus();
}

/**
 * The Ctrl+F find bar. Unlike the switch-driven PopoverRow, this element is
 * created once and stays mounted (only its [hidden] state toggles) so the
 * input keeps focus/selection/cursor position across a toggle instead of
 * being torn down and rebuilt.
 */
function SearchBar() {
  const searchInput = input({
    id: "search-bar-input",
    type: "text",
    placeholder: "Find in chapter…",
    value: searchTerm.val,
  });
  searchInput.addEventListener("input", () => {
    searchTerm.val = searchInput.value;
    editor.commands.setSearchTerm(searchInput.value);
    refreshSearchStatus();
  });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) {
        findPrevious();
      } else {
        findNext();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeSearch();
    }
  });
  van.derive(() => {
    if (document.activeElement !== searchInput) {
      searchInput.value = searchTerm.val;
    }
  });
  return div(
    { class: "editor-popover popover-row", hidden: () => !searchOpen.val },
    Icon("search"),
    searchInput,
    span({ class: "search-status" }, () => {
      const { current, total } = searchStatus.val;
      return total ? `${current} of ${total}` : "No results";
    }),
    button(
      { type: "button", class: "secondary icon-btn", title: "Previous match (Shift+Enter)", onclick: findPrevious },
      Icon("chevron-up"),
    ),
    button(
      { type: "button", class: "secondary icon-btn", title: "Next match (Enter)", onclick: findNext },
      Icon("chevron-down"),
    ),
    button({ type: "button", class: "secondary icon-btn", title: "Close (Esc)", onclick: closeSearch }, Icon("x")),
  );
}

/**
 * Editable chapter file name field, replacing the old sidebar rename
 * button -- this is now the one place a chapter's file gets renamed. Commits
 * on blur or Enter by asking the extension host to rename the file on disk
 * (which validates and may reject the name); Escape reverts without
 * committing. The field's value is kept in sync with baseName except while
 * the user is actively editing it.
 */
function ChapterNameField() {
  const nameInput = input({ type: "text", class: "chapter-name-input", value: baseName.val });
  van.derive(() => {
    const name = baseName.val;
    if (document.activeElement !== nameInput) {
      nameInput.value = name;
    }
  });
  const commit = () => {
    const value = nameInput.value.trim();
    if (value && value !== baseName.val) {
      vscode.postMessage({ type: "rename", newBase: value });
    } else {
      nameInput.value = baseName.val;
    }
  };
  nameInput.addEventListener("blur", commit);
  nameInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      nameInput.blur();
    } else if (e.key === "Escape") {
      nameInput.value = baseName.val;
      nameInput.blur();
    }
  });
  return div(
    { class: "chapter-name-field" },
    Icon("book-open"),
    nameInput,
    span({ class: "chapter-name-ext" }, ".md"),
  );
}

/**
 * Builds the toolbar. Returned element is mutated in place by
 * refreshToolbarState after every editor transaction.
 */
function Toolbar() {
  const toggle = (name) => (activePopover.val = activePopover.val === name ? null : name);
  const el = div(
    { class: "editor-toolbar" },
    ToolbarButton("bold", "Bold (Ctrl+B)", () => editor.chain().focus().toggleBold().run(), () =>
      editor?.isActive("bold"),
    ),
    ToolbarButton("italic", "Italic (Ctrl+I)", () => editor.chain().focus().toggleItalic().run(), () =>
      editor?.isActive("italic"),
    ),
    TextToolbarButton("H2", "Heading", () => editor.chain().focus().toggleHeading({ level: 2 }).run(), () =>
      editor?.isActive("heading", { level: 2 }),
    ),
    TextToolbarButton("H3", "Subheading", () => editor.chain().focus().toggleHeading({ level: 3 }).run()),
    ToolbarButton("list", "Bullet list", () => editor.chain().focus().toggleBulletList().run(), () =>
      editor?.isActive("bulletList"),
    ),
    ToolbarButton("list-ordered", "Numbered list", () => editor.chain().focus().toggleOrderedList().run(), () =>
      editor?.isActive("orderedList"),
    ),
    TextToolbarButton("❝", "Blockquote", () => editor.chain().focus().toggleBlockquote().run()),
    ToolbarButton("link", "Link", () => toggle("link"), () => editor?.isActive("link")),
    TextToolbarButton("Book link", "Link to another chapter", () => toggle("bookLink")),
    TextToolbarButton("Image", "Insert image", () => toggle("image")),
    TextToolbarButton("Figure ref", "Insert a reference to a formal figure", () => toggle("figureRef")),
    TextToolbarButton(
      "Table",
      "Insert table",
      () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    ),
    TextToolbarButton("Callout", "Insert callout box", () => toggle("callout")),
    TextToolbarButton(
      "🎯 Objectives",
      "Insert a Learning Objectives box (prefilled with 3 placeholder objectives)",
      () => editor.chain().focus().insertLearningObjectives().run(),
    ),
    TextToolbarButton("¹ Footnote", "Insert footnote", () => editor.chain().focus().insertFootnote().run()),
    ToolbarButton("search", "Find (Ctrl+F)", openSearch),
  );
  return el;
}

/**
 * Requests a Markdown view of the current doc from the extension host (see
 * chapterEditor.js's "getMarkdown" handler) along with a best-effort
 * character offset for the live editor's current cursor, so the modal opens
 * with its own cursor already roughly where the author was working. The
 * modal itself only opens once that reply ("markdownText") arrives.
 */
function openMarkdownModal() {
  markdownModalError.val = "";
  vscode.postMessage({ type: "getMarkdown", doc: editor.getJSON(), pos: editor.state.selection.from });
}

function closeMarkdownModal() {
  markdownModalOpen.val = false;
}

/**
 * Full-screen overlay (covers the whole chapter editor) showing the current
 * doc as raw Markdown text for direct editing. Only the "open" transition
 * (markdownModalOpen flipping true, alongside a fresh markdownModalText)
 * re-creates the textarea -- once mounted, typing in it is plain DOM state,
 * untouched by any later re-render of this component (e.g. an error message
 * appearing after a failed Accept doesn't wipe out what was typed).
 */
function MarkdownModal() {
  return div(
    { class: "markdown-modal-overlay", hidden: () => !markdownModalOpen.val },
    () => {
      if (!markdownModalOpen.val) {
        return div();
      }
      const textareaEl = textarea({ class: "markdown-modal-textarea code-field" });
      textareaEl.value = markdownModalText.val;
      const accept = () => {
        vscode.postMessage({ type: "applyMarkdown", text: textareaEl.value });
      };
      queueMicrotask(() => {
        const offset = Math.max(0, Math.min(pendingMarkdownOffset, textareaEl.value.length));
        textareaEl.focus();
        textareaEl.setSelectionRange(offset, offset);
        // setSelectionRange alone doesn't guarantee the caret is scrolled
        // into view -- approximate it by line fraction, since a textarea has
        // no API for "scroll to this character offset" directly.
        const totalLines = textareaEl.value.split("\n").length || 1;
        const lineNumber = textareaEl.value.slice(0, offset).split("\n").length;
        textareaEl.scrollTop = ((lineNumber - 1) / totalLines) * textareaEl.scrollHeight;
      });
      return div(
        { class: "markdown-modal" },
        header({ class: "markdown-modal-header" }, span({}, "Chapter Markdown")),
        p({ class: "error", hidden: () => !markdownModalError.val }, markdownModalError),
        textareaEl,
        div(
          { class: "markdown-modal-footer" },
          button({ type: "button", onclick: accept }, "Accept"),
          button({ type: "button", class: "secondary", onclick: closeMarkdownModal }, "Cancel"),
        ),
      );
    },
  );
}

// Debounces pushing edits into the real backing document (see
// chapterEditor.js's "sync" handler) -- that's what flips the tab dirty and
// is what makes VS Code's own Ctrl+S and close-confirmation prompt work, so
// it needs to happen soon after an edit, but not on every keystroke (each
// sync re-serializes the whole doc to Markdown). SYNC_DEBOUNCE_MS resets on
// every transaction; SYNC_MAX_WAIT_MS bounds how long a continuous typing
// burst can go without ever flushing.
const SYNC_DEBOUNCE_MS = 400;
const SYNC_MAX_WAIT_MS = 1500;
let syncTimer = null;
let syncMaxWaitTimer = null;

/** Cancels any pending debounced sync without sending anything. */
function cancelPendingSync() {
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  if (syncMaxWaitTimer) {
    clearTimeout(syncMaxWaitTimer);
    syncMaxWaitTimer = null;
  }
}

/** Sends the current doc for the host to apply to the real document now, bypassing the debounce. */
function flushSync() {
  cancelPendingSync();
  vscode.postMessage({ type: "sync", doc: editor.getJSON() });
}

function scheduleSync() {
  if (syncTimer) {
    clearTimeout(syncTimer);
  }
  syncTimer = setTimeout(flushSync, SYNC_DEBOUNCE_MS);
  if (!syncMaxWaitTimer) {
    syncMaxWaitTimer = setTimeout(flushSync, SYNC_MAX_WAIT_MS);
  }
}

function doSave() {
  saveMessage.val = "";
  saveError.val = "";
  // Cancel rather than flush -- the "save" message below already carries a
  // fresh doc and the host's "save" handler syncs it itself, so sending a
  // separate "sync" here would just race that same host-side sync/save pair
  // with no benefit (worst case: a still-in-flight redundant "sync" edit
  // lands right after the save completes and re-dirties the tab with
  // content identical to what was just saved).
  cancelPendingSync();
  vscode.postMessage({ type: "save", doc: editor.getJSON() });
}

function doRefresh() {
  saveMessage.val = "";
  saveError.val = "";
  // See doSave's comment -- "refresh" carries its own doc too.
  cancelPendingSync();
  vscode.postMessage({ type: "refresh", doc: editor.getJSON() });
}

function App(initialDoc) {
  const toolbarEl = Toolbar();
  const editorMount = div({ class: "tiptap-editor" });

  editor = window.ChapterEditorCore.createEditor({
    element: editorMount,
    content: initialDoc,
    imagesBaseUri,
    customWords: dictionaryWords,
    onWordClick: (hit) => {
      pendingSpellHit = hit;
      activePopover.val = "spellcheck";
    },
  });
  editor.on("transaction", ({ transaction }) => {
    refreshToolbarState(toolbarEl);
    if (transaction.docChanged) {
      scheduleSync();
    }
  });
  editor.on("selectionUpdate", () => refreshToolbarState(toolbarEl));
  editor.on("blur", flushSync);

  return div(
    { class: "app" },
    header(
      { class: "top" },
      ChapterNameField(),
      div(
        { class: "top-actions" },
        button(
          { type: "button", class: "secondary", title: "Reload changes made to the .md file on disk", onclick: doRefresh },
          Icon("refresh-cw"),
          "Refresh",
        ),
        button(
          { type: "button", class: "secondary", title: "View and edit this chapter as raw Markdown", onclick: openMarkdownModal },
          Icon("code"),
          "Markdown",
        ),
        button({ type: "button", onclick: doSave }, Icon("file-down"), "Save"),
      ),
    ),
    p({ class: "save-message", hidden: () => !saveMessage.val }, saveMessage),
    p({ class: "error", hidden: () => !saveError.val }, saveError),
    section(
      { class: "card editor-card" },
      toolbarEl,
      SearchBar(),
      PopoverRow(),
      editorMount,
    ),
    MarkdownModal(),
  );
}

let mounted = false;

function mountApp(doc) {
  if (mounted) {
    return;
  }
  mounted = true;
  van.add(document.body, App(doc));
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      openSearch();
    }
  });
}

window.addEventListener("message", (event) => {
  const message = event.data;
  switch (message.type) {
    case "init":
      baseName.val = message.baseName;
      bookLinkChoices = message.bookLinkChoices || [];
      figureChoicesByChapter = message.figureChoicesByChapter || {};
      imageChoices = message.imageChoices || [];
      imagesBaseUri = message.imagesBaseUri || "";
      dictionaryWords = message.dictionaryWords || [];
      mountApp(message.doc);
      break;
    case "dictionaryUpdated":
      dictionaryWords = message.words || [];
      break;
    case "imageAdded":
      imageChoices = [...imageChoices, message.fileName];
      if (activePopover.val === "image" && activeImageUploadHandler) {
        activeImageUploadHandler(message.fileName);
      }
      break;
    case "saved":
      saveMessage.val = message.text;
      break;
    case "saveError":
      saveError.val = message.text;
      break;
    case "refreshResult":
      if (message.status === "reload") {
        editor.commands.setContent(message.doc);
      }
      if (message.status === "error" || message.status === "conflict") {
        saveError.val = message.text;
      } else {
        saveMessage.val = message.text;
      }
      break;
    case "markdownText":
      markdownModalText.val = message.text;
      pendingMarkdownOffset = message.offset || 0;
      markdownModalError.val = "";
      markdownModalOpen.val = true;
      break;
    case "markdownApplied":
      editor.commands.setContent(message.doc);
      markdownModalOpen.val = false;
      break;
    case "markdownError":
      markdownModalError.val = message.text;
      break;
    case "externalUpdate":
      editor.commands.setContent(message.doc);
      break;
    case "flushRequest":
      flushSync();
      break;
    case "renamed":
      saveError.val = "";
      baseName.val = message.baseName;
      break;
    case "renameError":
      saveError.val = message.text;
      baseName.val = message.baseName;
      break;
    default:
      break;
  }
});

vscode.postMessage({ type: "ready" });
