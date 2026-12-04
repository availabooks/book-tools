import van from "./van.js";
import { Icon } from "./icons.js";

const vscode = acquireVsCodeApi();
const { button, details, div, header, input, label, p, progress, span, strong, summary } = van.tags;

// Matches git.js's MANUSCRIPT_BRANCH constant — the webview can't import the
// Node module, so this string is duplicated here.
const MANUSCRIPT_TARGET = "manuscript";

const TASKS = [
  {
    id: "planGenerate",
    label: "Plan and Generate",
    hint: "Plan the book with an AI assistant, guided by the book's AGENTS.md",
  },
  {
    id: "editChapters",
    label: "Edit",
    hint: "Edit the book's info, chapters, or assignments",
  },
  {
    id: "versionControl",
    label: "Version Control",
    hint: "Save your draft, share it with co-authors, or discard it",
  },
  {
    id: "preview",
    label: "Preview",
    hint: "Build a preview of the manuscript or a draft, open it locally, or stage it online",
  },
  {
    id: "publish",
    label: "Publish",
    hint: "Publish the shared manuscript to availabooks.com",
  },
  {
    id: "manageAudio",
    label: "Manage Audio",
    hint: "Freeze the narration in its stable form, or unfreeze it to edit clips",
  },
  {
    id: "manageBookAccess",
    label: "Manage Access",
    hint: "Add or remove who can publish this book",
  },
  {
    id: "aiPrompts",
    label: "AI Prompts",
    hint: "Copy a ready-made prompt to paste into an AI coding session for this book",
  },
  {
    id: "adminTools",
    label: "Admin Tools",
    hint: "Superusers only: create a new Availabook on GitHub, or give an author GitHub access",
    icon: "book-cog",
  },
];

const error = van.state("");
const initCandidate = van.state("");
const books = van.state(/** @type {{ path: string, label: string }[]} */ ([]));
const selectedBookPath = van.state(/** @type {string | undefined} */ (undefined));
const chapters = van.state(/** @type {string[]} */ ([]));
const assessments = van.state(/** @type {{ fileName: string, title: string }[]} */ ([]));
const images = van.state(/** @type {string[]} */ ([]));
// AI Prompts: read from ai-prompts/*.txt by the extension, not book-scoped —
// see aiPrompts.js. Each file's first line is the label, the rest is the
// text copied to the clipboard.
const aiPrompts = van.state(/** @type {{ id: string, label: string, prompt: string }[]} */ ([]));
const versions = van.state(/** @type {string[]} */ ([]));
const gitBacked = van.state(false);
const info = van.state("");
const signedInEmail = van.state(/** @type {string | null} */ (null));
// Admin Tools: shown only when /api/auth/me says the signed-in user is a
// superuser. githubUser is undefined until checked (on opening the card),
// "" when gh is signed out; bookRepo is the selected book's "owner/repo".
const superuser = van.state(false);
const githubUser = van.state(/** @type {string | undefined} */ (undefined));
const bookRepo = van.state(/** @type {string | undefined} */ (undefined));
const running = van.state(false);
const expandedTasks = van.state(new Set());
const expandedEditSections = van.state(new Set());

// "Preview and Publish" state: which branch/version to build or open.
const previewTarget = van.state(MANUSCRIPT_TARGET);
const previewVersion = van.state(/** @type {string | undefined} */ (undefined));
const ownDraft = van.state(/** @type {{ branch: string, displayName: string } | null} */ (null));
const otherDrafts = van.state(/** @type {{ branch: string, displayName: string }[]} */ ([]));

// "Manage Access" state: the fetched owner list, refreshed on open (see
// toggleTask) and again after every grant/revoke.
const bookOwners = van.state(/** @type {{ id: string, label: string }[]} */ ([]));
const bookAccessError = van.state("");
// The selected book's audio: whether it's enabled, and where it's served
// from ("pages" = frozen, "r2" = editable; null while checking or unknown).
const audioState = van.state(
  /** @type {{ bookPath?: string, audioEnabled: boolean, host: "r2" | "pages" | null, error: string }} */ ({
    audioEnabled: false,
    host: null,
    error: "",
  }),
);
// Re-recording progress from Manage Chapter Audio (see the "audioProgress"
// message), or null before the first run.
const audioProgress = van.state(
  /** @type {{ active: boolean, percent?: number, message: string, error?: boolean } | null} */ (null),
);

let lastSelectedBookPath;

/**
 * Keeps Pico's color scheme in sync with the VS Code theme.
 */
function syncTheme() {
  const light = document.body.classList.contains("vscode-light");
  document.documentElement.dataset.theme = light ? "light" : "dark";
}

/**
 * Opens or closes a task's details. Opening "Preview and Publish" also asks
 * the extension to refresh the branch list.
 * @param {string} taskId - Task to toggle.
 */
function toggleTask(taskId) {
  const next = new Set(expandedTasks.val);
  if (next.has(taskId)) {
    next.delete(taskId);
  } else {
    next.add(taskId);
    if (taskId === "preview") {
      vscode.postMessage({ type: "refreshPreviewTargets" });
    }
    if (taskId === "manageAudio") {
      vscode.postMessage({ type: "refreshAudioHost" });
    }
    if (taskId === "manageBookAccess") {
      vscode.postMessage({ type: "refreshBookAccess" });
    }
    if (taskId === "adminTools") {
      vscode.postMessage({ type: "refreshGitHubStatus" });
    }
  }
  expandedTasks.val = next;
}

/**
 * Opens or closes one of the Edit task's "Book" / "Chapters" / "Assignments"
 * sub-sections.
 * @param {string} sectionId
 */
function toggleEditSection(sectionId) {
  const next = new Set(expandedEditSections.val);
  if (next.has(sectionId)) {
    next.delete(sectionId);
  } else {
    next.add(sectionId);
  }
  expandedEditSections.val = next;
}

/**
 * Secondary outline button, optionally with an icon.
 * @param {string} text - Button label.
 * @param {() => void} onclick - Click handler.
 * @param {{ title?: string, disabled?: () => boolean, icon?: string, class?: string | (() => string) }} [opts] - Optional title, disabled binding, icon, and extra class.
 */
function ghostButton(text, onclick, opts = {}) {
  const props = {
    type: "button",
    class: () => {
      const parts = [text ? "secondary" : "secondary icon-btn"];
      const extra = typeof opts.class === "function" ? opts.class() : opts.class;
      if (extra) {
        parts.push(extra);
      }
      return parts.join(" ");
    },
    onclick,
  };
  if (opts.title) {
    props.title = opts.title;
    props["aria-label"] = opts.title;
  }
  if (opts.disabled) {
    props.disabled = opts.disabled;
  }
  return button(props, opts.icon ? Icon(opts.icon) : undefined, text || undefined);
}

/**
 * Applies a state snapshot from the extension. Resets the preview-target/
 * version/draft-list selections when the selected book itself changes, so a
 * stale branch from a different book can never linger in the picker.
 * @param {{ error?: string, initCandidate?: string, books: { path: string, label: string }[], selectedBookPath?: string, chapters: string[], assessments?: { fileName: string, title: string }[], versions?: string[], gitBacked?: boolean, info: string, running?: boolean, signedInEmail?: string | null }} state
 */
function applyState(state) {
  error.val = state.error || "";
  initCandidate.val = state.initCandidate || "";
  books.val = state.books || [];
  selectedBookPath.val = state.selectedBookPath;
  chapters.val = state.chapters || [];
  assessments.val = state.assessments || [];
  images.val = state.images || [];
  aiPrompts.val = state.aiPrompts || [];
  versions.val = state.versions || [];
  gitBacked.val = Boolean(state.gitBacked);
  info.val = state.info || "";
  signedInEmail.val = state.signedInEmail || null;
  superuser.val = Boolean(state.superuser);
  githubUser.val = state.githubUser;
  bookRepo.val = state.bookRepo;
  if (typeof state.running === "boolean") {
    running.val = state.running;
  }

  if (state.selectedBookPath !== lastSelectedBookPath) {
    lastSelectedBookPath = state.selectedBookPath;
    previewTarget.val = MANUSCRIPT_TARGET;
    previewVersion.val = undefined;
    ownDraft.val = null;
    otherDrafts.val = [];
    audioState.val = { audioEnabled: false, host: null, error: "" };
    if (state.selectedBookPath) {
      vscode.postMessage({ type: "refreshAudioHost" });
    }
  }
  if (!versions.val.includes(previewVersion.val)) {
    previewVersion.val = versions.val[0];
  }
}

/**
 * Every selectable "Preview and Publish" branch: Manuscript, then "My Draft"
 * (once known), then every other co-author's draft.
 */
function previewTargetOptions() {
  const options = [{ branch: MANUSCRIPT_TARGET, label: "Manuscript" }];
  if (ownDraft.val) {
    options.push({ branch: ownDraft.val.branch, label: ownDraft.val.displayName });
  }
  for (const draft of otherDrafts.val) {
    options.push({ branch: draft.branch, label: draft.displayName });
  }
  return options;
}

/**
 * Applies a previewTargets snapshot from the extension (see
 * handleRefreshPreviewTargets in extension.js) — ignored if it's a late
 * response for a book the author has since switched away from.
 * @param {{ bookPath: string, gitBacked: boolean, ownDraft: { branch: string, displayName: string } | null, otherDrafts: { branch: string, displayName: string }[] }} message
 */
function applyPreviewTargets(message) {
  if (message.bookPath !== selectedBookPath.val) {
    return;
  }
  gitBacked.val = message.gitBacked;
  ownDraft.val = message.ownDraft;
  otherDrafts.val = message.otherDrafts || [];
  if (!previewTargetOptions().some((option) => option.branch === previewTarget.val)) {
    previewTarget.val = MANUSCRIPT_TARGET;
  }
}

/**
 * Applies a bookAccess snapshot from the extension (see
 * handleRefreshBookAccess/handleAddBookOwner/handleRemoveBookOwner in
 * extension.js) — ignored if it's a late response for a book the author has
 * since switched away from.
 * @param {{ bookPath: string, owners: { id: string, label: string }[], error?: string }} message
 */
function applyBookAccess(message) {
  if (message.bookPath !== selectedBookPath.val) {
    return;
  }
  bookOwners.val = message.owners || [];
  bookAccessError.val = message.error || "";
}

/**
 * Sign-in status line: "Signed in as <email>" + Sign out, or a Sign in button.
 */
function AccountRow() {
  return () =>
    div(
      { class: "account-row" },
      signedInEmail.val
        ? span({ class: "choice-hint" }, `Signed in as ${signedInEmail.val}`)
        : span({ class: "choice-hint" }, "Not signed in (needs an AvailaBooks account)"),
      signedInEmail.val
        ? ghostButton("Sign out", () => vscode.postMessage({ type: "signOut" }))
        : ghostButton("Sign in", () => vscode.postMessage({ type: "signIn" })),
    );
}

/**
 * Current book's label, or a placeholder when none is selected yet.
 */
function currentBookLabel() {
  const current = books.val.find((book) => book.path === selectedBookPath.val);
  return current ? current.label : "Choose a book…";
}

/**
 * Book picker button, rebuilt when the book list or selection changes.
 * Clicking it asks the extension to show a native QuickPick (see
 * handlePickBook in extension.js) rather than opening an in-webview
 * dropdown, so it looks and behaves exactly like VS Code's own pickers
 * (e.g. the Git extension's branch/checkout list).
 */
function BookSelect() {
  return () => button(
    {
      type: "button",
      class: "book-picker",
      onclick: () => vscode.postMessage({ type: "pickBook" }),
    },
    Icon("book-open"),
    span({ class: "book-picker-label" }, currentBookLabel()),
    Icon("chevron-down", "book-picker-chevron"),
  );
}

/**
 * Shared collapsible <details> shell for every non-launcher task: a plain
 * chevron + bold label summary row (the hint becomes its hover tooltip
 * rather than a visible subtitle) plus an arbitrary body.
 * @param {{ id: string, label: string, hint: string, icon?: string }} task
 * @param {*} body - A van.tags child (a node, or a reactive `() => node` function).
 */
function TaskDetails(task, body) {
  return details(
    {
      class: "task",
      open: () => expandedTasks.val.has(task.id),
    },
    summary(
      {
        class: "task-summary",
        title: task.hint,
        onclick: (event) => {
          event.preventDefault();
          toggleTask(task.id);
        },
      },
      Icon("chevron-right", "task-chevron"),
      task.icon ? Icon(task.icon) : null,
      strong(task.label),
    ),
    body,
  );
}

// Index (into chapters.val) of the chapter row currently being dragged by its
// grip handle, or -1 when no drag is in progress.
let draggedChapterIndex = -1;

/**
 * Moves the chapter at index `from` to index `to` in the sidebar list —
 * updated locally right away so the list responds instantly, then saved by
 * the extension as this author's own display order (see
 * handleReorderChapters in extension.js). Never renames anything.
 * @param {number} from
 * @param {number} to
 * @param {boolean} [refocus] - Put keyboard focus back on the moved row's grip.
 */
function moveChapter(from, to, refocus) {
  const list = chapters.val.slice();
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) {
    return;
  }
  const [moved] = list.splice(from, 1);
  list.splice(to, 0, moved);
  chapters.val = list;
  vscode.postMessage({ type: "reorderChapters", order: list });
  if (refocus) {
    // After van's own (setTimeout-batched) re-render of the list.
    setTimeout(() => {
      const handle = document.querySelectorAll(".chapter-list .drag-handle")[to];
      if (handle) {
        handle.focus();
      }
    });
  }
}

/**
 * Clears every drag-over insertion marker in the chapter list.
 */
function clearDropMarkers() {
  for (const row of document.querySelectorAll(".chapter-list .chapter-row")) {
    row.classList.remove("drop-before", "drop-after");
  }
}

/**
 * One row in the Edit task's chapter file list — the file name opens that
 * chapter's visual (WYSIWYG) editor, since that's the common case; the
 * book icon opens the raw .md text instead, for when an author needs to
 * work directly in Markdown (that's also where renaming a chapter file now
 * happens, via the visual editor's own filename field). Shows the chapter's
 * own file name (its base from listChapters), not a config.json-declared
 * title: a chapter's title can differ per version, but this list only ever
 * acts on the one underlying file name.
 *
 * The leading grip handle reorders the list (drag it, or focus it and press
 * ArrowUp/ArrowDown), and the muted number after it is just the row's
 * position in that author-chosen order — deliberately styled unlike a
 * chapter number, since it isn't one.
 * @param {string} base - A chapter file base, from the chapters state.
 * @param {number} index - The row's position in the chapters state.
 */
function ChapterFileRow(base, index) {
  const fileName = `${base}.md`;
  const row = div(
    {
      class: "chapter-row",
      ondragover: (event) => {
        if (draggedChapterIndex < 0) {
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const rect = row.getBoundingClientRect();
        const after = event.clientY > rect.top + rect.height / 2;
        clearDropMarkers();
        row.classList.add(after ? "drop-after" : "drop-before");
      },
      ondragleave: () => row.classList.remove("drop-before", "drop-after"),
      ondrop: (event) => {
        if (draggedChapterIndex < 0) {
          return;
        }
        event.preventDefault();
        const after = row.classList.contains("drop-after");
        clearDropMarkers();
        let to = after ? index + 1 : index;
        if (draggedChapterIndex < to) {
          to -= 1;
        }
        moveChapter(draggedChapterIndex, to);
        draggedChapterIndex = -1;
      },
    },
    button(
      {
        type: "button",
        class: "drag-handle",
        draggable: "true",
        title: "Drag (or press ↑/↓) to reorder",
        "aria-label": `Reorder ${fileName}`,
        ondragstart: (event) => {
          draggedChapterIndex = index;
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", fileName);
          event.dataTransfer.setDragImage(row, 0, row.offsetHeight / 2);
          row.classList.add("dragging");
        },
        ondragend: () => {
          draggedChapterIndex = -1;
          row.classList.remove("dragging");
          clearDropMarkers();
        },
        onkeydown: (event) => {
          if (event.key === "ArrowUp") {
            event.preventDefault();
            moveChapter(index, index - 1, true);
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            moveChapter(index, index + 1, true);
          }
        },
      },
      Icon("grip-vertical"),
    ),
    span({ class: "seq-num", "aria-hidden": "true" }, String(index + 1)),
    button(
      {
        type: "button",
        class: "file-row",
        onclick: () => vscode.postMessage({ type: "editChapterVisual", fileName }),
      },
      fileName,
    ),
    button(
      {
        type: "button",
        class: "secondary icon-btn-sm",
        title: "Edit raw Markdown",
        onclick: () => vscode.postMessage({ type: "openChapterFile", fileName }),
      },
      Icon("book-open"),
    ),
  );
  return row;
}

/**
 * One row in the "AI Prompts" task: clicking it copies that prompt's text to
 * the clipboard (webview-side only — no round trip to the extension needed).
 * The button briefly swaps its icon to a checkmark so the click has visible
 * feedback.
 * @param {{ id: string, label: string, prompt: string }} entry
 */
function AiPromptRow(entry) {
  const copied = van.state(false);
  const copy = () => {
    navigator.clipboard.writeText(entry.prompt).then(() => {
      copied.val = true;
      setTimeout(() => { copied.val = false; }, 1500);
    });
  };
  return div(
    { class: "chapter-row" },
    button(
      {
        type: "button",
        class: "file-row",
        title: entry.prompt,
        onclick: copy,
      },
      entry.label,
    ),
    button(
      {
        type: "button",
        class: "secondary icon-btn-sm",
        title: "Copy prompt to clipboard",
        onclick: copy,
      },
      () => (copied.val ? Icon("check-square") : Icon("copy")),
    ),
  );
}

/**
 * The "AI Prompts" task's body: one row per *.txt file in ai-prompts/,
 * read fresh by the extension on every state push (see aiPrompts.js).
 */
function AiPromptsBody() {
  return div(
    { class: "task-body" },
    () => div(
      { class: "checklist" },
      aiPrompts.val.length === 0
        ? p({ class: "choice-hint" }, "No prompt files in tools/author/vscode/ai-prompts/.")
        : aiPrompts.val.map((entry) => AiPromptRow(entry)),
    ),
  );
}

/**
 * Row in the Edit task's "Book" sub-section (AGENTS.md lives under "Plan and
 * Generate") that opens the book info editor
 * (title, authors, versions, ...) — a structured editor for config.json, in
 * the main editor area rather than expanding in place. Styled just like a
 * chapter/assignment file row so it reads as part of the same kind of list.
 */
function BookInfoRow() {
  return button(
    {
      type: "button",
      class: "file-row",
      onclick: () => vscode.postMessage({ type: "editBookInfo" }),
    },
    "Book Info",
  );
}

/**
 * Row under Book Info that opens the book's notes.txt: the author's private
 * notes about the book (e.g. which narration voice was used). The build never
 * reads it, so nothing in it reaches the published book.
 */
function BookNotesRow() {
  return button(
    {
      type: "button",
      class: "file-row",
      onclick: () => vscode.postMessage({ type: "editBookNotes" }),
    },
    "Notes",
  );
}

/**
 * Row in the "Plan and Generate" task that opens the book's AGENTS.md (its
 * book-wide instructions for AI assistants) as a plain Markdown file.
 */
function AgentInstructionsRow() {
  return button(
    {
      type: "button",
      class: "file-row",
      onclick: () => vscode.postMessage({ type: "editAgentInstructions" }),
    },
    "AGENTS.md",
  );
}

/**
 * The "Plan and Generate" task's body: how to start the planning interview
 * a new book's AGENTS.md opens with (see bookScaffold.js's
 * PLANNING_INTERVIEW), plus the row that opens AGENTS.md for editing.
 */
function PlanGenerateBody() {
  return div(
    { class: "task-body" },
    p(
      { class: "choice-hint" },
      "To plan this book, open your AI assistant and ask it to begin the interview defined in AGENTS.md. ",
      "It will ask you about the book, then create the chapter files from your answers.",
    ),
    p(
      { class: "choice-hint" },
      "AGENTS.md holds the book-wide instructions every AI assistant follows. Edit it to change the interview or add your own guidance.",
    ),
    div({ class: "checklist" }, AgentInstructionsRow()),
  );
}

/**
 * One row in the Edit task's assignment list — clicking it asks the
 * extension to open that assessment file in the assignment editor. Shows
 * the assignment's own title (see book.js's listAssessmentsWithTitles)
 * rather than its opaque id-based filename.
 * @param {{ fileName: string, title: string }} assessment
 */
function AssignmentFileRow(assessment) {
  return button(
    {
      type: "button",
      class: "file-row",
      onclick: () => vscode.postMessage({ type: "openAssignmentFile", fileName: assessment.fileName }),
    },
    assessment.title,
  );
}

/**
 * One row in the Edit task's "Images" list: clicking the file name asks the
 * extension to open that image with VS Code's built-in image preview; the
 * trash button deletes it (after a confirmation) from the book's images/
 * folder. Unlike chapters/assignments, an image has no editor of its own to
 * open for renaming/content changes — delete-and-re-add is the only path.
 * @param {string} fileName - An images/ file name, from the images state.
 */
function ImageFileRow(fileName) {
  return div(
    { class: "chapter-row" },
    button(
      {
        type: "button",
        class: "file-row",
        onclick: () => vscode.postMessage({ type: "openImageFile", fileName }),
      },
      fileName,
    ),
    button(
      {
        type: "button",
        class: "secondary icon-btn-sm",
        title: `Delete ${fileName}`,
        onclick: () => vscode.postMessage({ type: "deleteImage", fileName }),
      },
      Icon("trash-2"),
    ),
  );
}

/**
 * One collapsible sub-section inside the Edit task ("Book", "Chapters",
 * "Assignments") — a chevron + plain (unbolded, indented) label, styled as
 * a lighter-weight nested version of the top-level task rows. When onAdd is
 * given, a flush-right "+" button on the header row adds a new item without
 * toggling the section open/closed (its click is stopped from bubbling up
 * to the summary's own toggle handler).
 * @param {string} id
 * @param {string} label
 * @param {(() => void) | undefined} onAdd
 * @param {*} body - A van.tags child (a node, or a reactive `() => node` function).
 */
function EditSubSection(id, label, onAdd, body) {
  return details(
    {
      class: "sub-section",
      open: () => expandedEditSections.val.has(id),
    },
    summary(
      {
        class: "sub-section-summary",
        onclick: (event) => {
          event.preventDefault();
          toggleEditSection(id);
        },
      },
      Icon("chevron-right", "task-chevron sub-chevron"),
      span({ class: "sub-section-label" }, label),
      onAdd
        ? span(
            { class: "sub-add", onclick: (event) => event.stopPropagation() },
            button(
              {
                type: "button",
                class: "secondary icon-btn-sm",
                title: `Add a new ${label.toLowerCase().replace(/s$/, "")}`,
                onclick: onAdd,
              },
              Icon("plus"),
            ),
          )
        : undefined,
    ),
    div({ class: "sub-section-body" }, body),
  );
}

/**
 * The Edit task's body: four sub-sections — "Book" (the Book Info and Notes rows),
 * "Chapters" (every chapter markdown file, plus a "+" to add one),
 * "Assignments" (every assessment file by title, plus a "+" to add one), and
 * "Images" (every images/ file, plus a "+" to add one from disk).
 */
function EditChaptersBody() {
  return () =>
    div(
      { class: "task-body edit-body" },
      EditSubSection(
        "book",
        "Book",
        undefined,
        div({ class: "checklist" }, BookInfoRow(), BookNotesRow()),
      ),
      EditSubSection(
        "chapters",
        "Chapters",
        () => vscode.postMessage({ type: "addChapter" }),
        div(
          { class: "checklist chapter-list" },
          chapters.val.length === 0
            ? p({ class: "choice-hint" }, "No chapter files in this book.")
            : chapters.val.map((base, index) => ChapterFileRow(base, index)),
        ),
      ),
      EditSubSection(
        "assignments",
        "Assignments",
        () => vscode.postMessage({ type: "addAssignment" }),
        div(
          { class: "checklist" },
          assessments.val.length === 0
            ? p({ class: "choice-hint" }, "No assignments in this book.")
            : assessments.val.map((assessment) => AssignmentFileRow(assessment)),
        ),
      ),
      EditSubSection(
        "images",
        "Images",
        () => vscode.postMessage({ type: "addImage" }),
        div(
          { class: "checklist" },
          images.val.length === 0
            ? p({ class: "choice-hint" }, "No images in this book.")
            : images.val.map((fileName) => ImageFileRow(fileName)),
        ),
      ),
    );
}

/**
 * The "Version Control" task's body: three plain actions on the signed-in
 * author's own draft branch. Hidden entirely for a book with no git repo
 * (see TaskList).
 */
function VersionControlBody() {
  return div(
    { class: "task-body" },
    button(
      {
        type: "button",
        class: "secondary",
        disabled: () => running.val,
        onclick: () => vscode.postMessage({ type: "discardDraft" }),
      },
      Icon("trash-2"),
      "Discard my Current Draft",
    ),
    button(
      {
        type: "button",
        disabled: () => running.val,
        onclick: () => vscode.postMessage({ type: "saveDraftToCloud" }),
      },
      Icon("upload"),
      "Save my Draft to Cloud",
    ),
    button(
      {
        type: "button",
        disabled: () => running.val,
        onclick: () => vscode.postMessage({ type: "mergeDraftToManuscript" }),
      },
      Icon("refresh-cw"),
      "Merge my Draft to the Manuscript",
    ),
  );
}

/**
 * Radio group over previewTargetOptions() — self-hides for a book with no
 * git repo, since there's nothing to choose between.
 */
function PreviewTargetPicker() {
  return () => {
    if (!gitBacked.val) {
      return div({ hidden: true });
    }
    return div(
      { class: "mode-list" },
      ...previewTargetOptions().map((option) =>
        label(
          { class: "mode-option" },
          input({
            type: "radio",
            name: "preview-target",
            checked: () => previewTarget.val === option.branch,
            onchange: () => {
              previewTarget.val = option.branch;
            },
          }),
          span({ class: "choice-copy" }, strong(option.label)),
        ),
      ),
    );
  };
}

/**
 * Capitalized display label for a version name, e.g. "alpha" -> "Alpha".
 * @param {string} name
 */
function versionLabel(name) {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * Radio group over the book's declared versions — self-hides for a book
 * with zero or one version, since there's nothing to choose between.
 */
function PreviewVersionPicker() {
  return () => {
    if (versions.val.length <= 1) {
      return div({ hidden: true });
    }
    return div(
      { class: "mode-list" },
      ...versions.val.map((name) =>
        label(
          { class: "mode-option" },
          input({
            type: "radio",
            name: "preview-version",
            checked: () => previewVersion.val === name,
            onchange: () => {
              previewVersion.val = name;
            },
          }),
          span({ class: "choice-copy" }, strong(versionLabel(name))),
        ),
      ),
    );
  };
}

/**
 * The "Preview" task's body: a branch picker + "Build Preview", an optional
 * version picker + "Open Preview Locally", and "Stage Preview Online", which
 * builds the picked branch and uploads it to a *.pages.dev preview URL
 * without changing availabooks.com.
 */
function PreviewBody() {
  return div(
    { class: "task-body" },
    PreviewTargetPicker(),
    button(
      {
        type: "button",
        disabled: () => running.val,
        onclick: () => vscode.postMessage({ type: "buildPreview", target: previewTarget.val }),
      },
      Icon("eye"),
      "Build Preview",
    ),
    PreviewVersionPicker(),
    button(
      {
        type: "button",
        disabled: () => running.val,
        onclick: () => vscode.postMessage({
          type: "openPreview",
          target: previewTarget.val,
          version: versions.val.length > 1 ? previewVersion.val : undefined,
        }),
      },
      Icon("list"),
      "Open Preview Locally",
    ),
    button(
      {
        type: "button",
        disabled: () => running.val,
        onclick: () => vscode.postMessage({ type: "stagePreviewOnline", target: previewTarget.val }),
      },
      Icon("send"),
      "Stage Preview Online",
    ),
    p(
      { class: "choice-hint" },
      "Staging uploads a fresh build to a *.pages.dev link you can share. It doesn't change availabooks.com.",
    ),
  );
}

/**
 * Re-recording progress from Manage Chapter Audio, shown under its button: a bar and the
 * current chapter/paragraph plus Cancel while running, then the result.
 */
function AudioProgress() {
  const state = audioProgress.val;
  if (!state) {
    return div({ hidden: true });
  }
  return div(
    { class: "audio-progress" },
    state.active || state.percent !== undefined
      ? progress({ max: 100, value: Math.round(state.percent || 0) })
      : null,
    p({ class: state.error ? "error" : "choice-hint" }, state.message),
    state.active
      ? button(
        {
          type: "button",
          class: "secondary",
          onclick: () => vscode.postMessage({ type: "cancelChapterAudio" }),
        },
        Icon("x"),
        "Cancel",
      )
      : null,
  );
}

/**
 * The "Publish" task's body: "Publish Manuscript to Web", which merges the
 * author's draft into the shared manuscript and publishes the manuscript,
 * whatever the Preview task's branch picker is on.
 */
function PublishBody() {
  return div(
    { class: "task-body" },
    button(
      {
        type: "button",
        disabled: () => running.val,
        onclick: () => vscode.postMessage({ type: "publishManuscript" }),
      },
      Icon("upload"),
      "Publish Manuscript to Web",
    ),
    p(
      { class: "choice-hint" },
      "Builds the latest shared manuscript and makes it live at availabooks.com.",
    ),
  );
}

/**
 * The "Manage Audio" task's body. Frozen audio (served from the book's Pages
 * site) is the stable form; unfrozen audio (served from R2) is the editable
 * form, and only then can Manage Chapter Audio change clips.
 */
function ManageAudioBody() {
  const audioBusy = () => running.val || Boolean(audioProgress.val && audioProgress.val.active);
  const frozen = () => audioState.val.host === "pages";
  const known = () => audioState.val.host !== null;
  return div(
    { class: "task-body" },
    () => {
      const state = audioState.val;
      if (state.error) {
        return p({ class: "error" }, state.error);
      }
      if (state.bookPath && !state.audioEnabled) {
        return p({ class: "choice-hint" }, "This book doesn't have audio enabled. Turn it on in Edit ▸ Book Info.");
      }
      if (state.host === null) {
        return p({ class: "choice-hint" }, "Checking whether this book's audio is frozen…");
      }
      return p(
        { class: "choice-hint" },
        strong(frozen() ? "Audio is frozen." : "Audio is unfrozen."),
        frozen()
          ? " Readers get it in its stable form, served from the book's own Pages site."
          : " Readers get it in its editable form, served from R2.",
      );
    },
    () =>
      button(
        {
          type: "button",
          disabled: () => audioBusy() || !known() || !audioState.val.audioEnabled,
          onclick: () => vscode.postMessage({ type: frozen() ? "unfreezeAudio" : "freezeAudio" }),
        },
        Icon(frozen() ? "lock-open" : "lock"),
        frozen() ? "Unfreeze Audio" : "Freeze Audio",
      ),
    () =>
      p(
        { class: "choice-hint" },
        frozen()
          ? "Unfreezing puts the audio back in its editable form, served from R2, so clips can be re-recorded with Manage Chapter Audio. It publishes the book."
          : "Freezing makes the audio available in its stable form, served from the book's own Pages site, which costs nothing to play. Clips can't be edited while frozen. It publishes the book.",
      ),
    button(
      {
        type: "button",
        class: "secondary",
        disabled: () => audioBusy() || !known() || frozen(),
        onclick: () => vscode.postMessage({ type: "manageChapterAudio" }),
      },
      Icon("list"),
      "Manage Chapter Audio",
    ),
    AudioProgress,
    p(
      { class: "choice-hint" },
      () => (frozen()
        ? "Unfreeze the audio to play, delete or re-record a chapter's clips."
        : "Lists a chapter's clips so you can play them, and delete or re-record the ones you pick."),
    ),
  );
}

/**
 * One row in the "Manage Access" task's owner list: their display label
 * plus a remove button.
 * @param {{ id: string, label: string }} owner
 */
function OwnerRow(owner) {
  return div(
    { class: "owner-row" },
    span({ class: "owner-label" }, owner.label),
    button(
      {
        type: "button",
        class: "secondary icon-btn-sm",
        title: `Remove ${owner.label}`,
        disabled: () => running.val,
        onclick: () => vscode.postMessage({ type: "removeBookOwner", ownerId: owner.id, label: owner.label }),
      },
      Icon("trash-2"),
    ),
  );
}

/**
 * The "Manage Access" task's body: the current owner list (each removable)
 * plus a full-width email field and "Grant Access" button, stacked, to add
 * a new co-author. Data arrives via the "bookAccess" message, requested
 * when this task is opened (see toggleTask) and refreshed again after every
 * grant/revoke.
 */
function ManageAccessBody() {
  const emailInput = input({ type: "email", placeholder: "coauthor@example.com" });

  function submitAdd() {
    const email = emailInput.value.trim();
    if (!email) {
      return;
    }
    vscode.postMessage({ type: "addBookOwner", email });
    emailInput.value = "";
  }

  return div(
    { class: "task-body" },
    p({ class: "error", hidden: () => !bookAccessError.val }, bookAccessError),
    () => (bookOwners.val.length === 0
      ? div({ class: "checklist" }, p({ class: "choice-hint" }, "No co-authors have publish access yet."))
      : div({ class: "checklist" }, ...bookOwners.val.map((owner) => OwnerRow(owner)))),
    div(
      { class: "add-owner-row" },
      emailInput,
      button(
        { type: "button", disabled: () => running.val, onclick: submitAdd },
        Icon("plus"),
        "Grant Access",
      ),
    ),
  );
}

/**
 * GitHub sign-in line for the Admin Tools card: which account gh uses, or a
 * warning when it's signed out (every admin action needs it).
 */
function GitHubStatus() {
  return () => {
    if (githubUser.val === undefined) {
      return p({ class: "choice-hint" }, "Checking GitHub sign-in…");
    }
    if (!githubUser.val) {
      return p({ class: "choice-hint" }, Icon("alert-triangle"), " The GitHub CLI isn't signed in — run gh auth login in a terminal.");
    }
    return p({ class: "choice-hint" }, "GitHub: signed in as ", strong(githubUser.val));
  };
}

/**
 * The "Admin Tools" task's body (superusers only): New Availabook, then
 * GitHub actions for the selected book — invite an author by GitHub
 * username, or open the repo.
 */
function AdminToolsBody() {
  const usernameInput = input({ type: "text", placeholder: "GitHub username" });

  function submitInvite() {
    const username = usernameInput.value.trim();
    if (!username) {
      return;
    }
    vscode.postMessage({ type: "adminInviteGitHub", username });
    usernameInput.value = "";
  }

  return div(
    { class: "task-body" },
    GitHubStatus(),
    button(
      {
        type: "button",
        disabled: () => running.val || !githubUser.val,
        onclick: () => vscode.postMessage({ type: "adminNewBook" }),
      },
      Icon("plus"),
      "New Availabook…",
    ),
    p(
      { class: "choice-hint" },
      "Creates github.com/availabooks/<slug> and pushes a stub — the title plus a Chapter 1 that says \"Coming soon.\"",
    ),
    () => (bookRepo.val
      ? div(
        { class: "admin-repo" },
        p({ class: "choice-hint" }, "This book on GitHub: ", strong(bookRepo.val)),
        div(
          { class: "add-owner-row" },
          usernameInput,
          button(
            { type: "button", disabled: () => running.val || !githubUser.val, onclick: submitInvite },
            Icon("user-plus"),
            "Invite to Repo",
          ),
        ),
        ghostButton("Open on GitHub", () => vscode.postMessage({ type: "adminOpenOnGitHub" }), { icon: "external-link" }),
      )
      : p({ class: "choice-hint" }, "The selected book isn't a clone of a GitHub repo.")),
  );
}

/**
 * Full task list: every task expands in place. "Version Control" self-hides
 * for a book with no git repo, and "Admin Tools" for anyone but a superuser.
 */
function TaskList() {
  return div(
    { class: "tasks" },
    ...TASKS.map((task) => {
      if (task.id === "planGenerate") {
        return TaskDetails(task, PlanGenerateBody());
      }
      if (task.id === "editChapters") {
        return TaskDetails(task, EditChaptersBody());
      }
      if (task.id === "versionControl") {
        return () => (gitBacked.val ? TaskDetails(task, VersionControlBody()) : div({ hidden: true }));
      }
      if (task.id === "preview") {
        return TaskDetails(task, PreviewBody());
      }
      if (task.id === "publish") {
        return TaskDetails(task, PublishBody());
      }
      if (task.id === "manageAudio") {
        return TaskDetails(task, ManageAudioBody());
      }
      if (task.id === "aiPrompts") {
        return TaskDetails(task, AiPromptsBody());
      }
      if (task.id === "adminTools") {
        return () => (superuser.val ? TaskDetails(task, AdminToolsBody()) : div({ hidden: true }));
      }
      return TaskDetails(task, ManageAccessBody());
    }),
  );
}

/**
 * Full tools panel.
 */
function App() {
  return div(
    { class: "app" },
    header(
      { class: "top" },
      BookSelect(),
      p({ class: "info", hidden: () => !info.val }, info),
    ),
    AccountRow(),
    p(
      {
        class: "error",
        hidden: () => !error.val,
      },
      error,
    ),
    button(
      {
        type: "button",
        hidden: () => !initCandidate.val,
        disabled: () => running.val,
        onclick: () => vscode.postMessage({ type: "initializeBook" }),
      },
      Icon("plus"),
      "Initialize New Book",
    ),
    TaskList(),
  );
}

syncTheme();
new MutationObserver(syncTheme).observe(document.body, {
  attributes: true,
  attributeFilter: ["class"],
});

document.querySelectorAll("link[data-app-css]").forEach((link) => {
  link.media = "all";
});

let appMounted = false;

/**
 * Replaces the boot spinner with the tools UI after the first snapshot arrives.
 */
function mountApp() {
  if (appMounted) {
    return;
  }
  appMounted = true;
  const boot = document.getElementById("boot-loading");
  if (boot) {
    boot.remove();
  }
  van.add(document.body, App());
  vscode.postMessage({ type: "rendered" });
}

window.addEventListener("message", (event) => {
  const message = event.data;
  switch (message.type) {
    case "state":
      applyState(message);
      mountApp();
      break;
    case "previewTargets":
      applyPreviewTargets(message);
      break;
    case "bookAccess":
      applyBookAccess(message);
      break;
    case "audioProgress":
      audioProgress.val = message.progress || null;
      break;
    case "audioHost":
      if (message.bookPath === selectedBookPath.val) {
        audioState.val = {
          bookPath: message.bookPath,
          audioEnabled: Boolean(message.audioEnabled),
          host: message.host || null,
          error: message.error || "",
        };
      }
      break;
    case "status":
      running.val = Boolean(message.running);
      break;
    default:
      break;
  }
});

vscode.postMessage({ type: "ready" });
