import van from "./van.js";
import { Icon } from "./icons.js";

const vscode = acquireVsCodeApi();
const { button, div, header, input, option, p, section, select, span } = van.tags;

const CALLOUT_CLASSES = ["learning", "objectives", "term", "note", "tip", "caution", "review"];

const baseName = van.state("");
const saveMessage = van.state("");
const saveError = van.state("");
const activePopover = van.state(null); // null | "link" | "bookLink" | "image" | "callout"

let editor = null;
let bookLinkChoices = [];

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
      case "callout":
        return CalloutPopover();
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

function ImagePopover() {
  const srcInput = input({ type: "text", placeholder: "Image URL" });
  const altInput = input({ type: "text", placeholder: "Alt text" });
  const confirm = () => {
    const src = srcInput.value.trim();
    if (src) {
      editor.chain().focus().setImage({ src, alt: altInput.value.trim() || null }).run();
    }
    closePopover();
  };
  queueMicrotask(() => srcInput.focus());
  return div(
    { class: "popover-row" },
    span({ class: "popover-label" }, "Image"),
    srcInput,
    altInput,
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
  );
  return el;
}

function doSave() {
  saveMessage.val = "";
  saveError.val = "";
  vscode.postMessage({ type: "save", doc: editor.getJSON() });
}

function App(initialDoc) {
  const toolbarEl = Toolbar();
  const editorMount = div({ class: "tiptap-editor" });

  editor = window.ChapterEditorCore.createEditor({
    element: editorMount,
    content: initialDoc,
  });
  editor.on("transaction", () => refreshToolbarState(toolbarEl));
  editor.on("selectionUpdate", () => refreshToolbarState(toolbarEl));

  return div(
    { class: "app" },
    header(
      { class: "top" },
      ChapterNameField(),
      div({ class: "top-actions" }, button({ type: "button", onclick: doSave }, Icon("file-down"), "Save")),
    ),
    p({ class: "save-message", hidden: () => !saveMessage.val }, saveMessage),
    p({ class: "error", hidden: () => !saveError.val }, saveError),
    section(
      { class: "card editor-card" },
      toolbarEl,
      PopoverRow(),
      editorMount,
    ),
  );
}

let mounted = false;

function mountApp(doc) {
  if (mounted) {
    return;
  }
  mounted = true;
  van.add(document.body, App(doc));
}

window.addEventListener("message", (event) => {
  const message = event.data;
  switch (message.type) {
    case "init":
      baseName.val = message.baseName;
      bookLinkChoices = message.bookLinkChoices || [];
      mountApp(message.doc);
      break;
    case "saved":
      saveMessage.val = message.text;
      break;
    case "saveError":
      saveError.val = message.text;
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
