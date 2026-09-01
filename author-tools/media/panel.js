import van from "./van.js";
import { Icon } from "./icons.js";

const vscode = acquireVsCodeApi();
const { button, details, div, header, input, label, option, p, select, span, strong, summary } = van.tags;

// Matches git.js's MANUSCRIPT_BRANCH constant — the webview can't import the
// Node module, so this string is duplicated here.
const MANUSCRIPT_TARGET = "manuscript";

const TASKS = [
  {
    id: "editChapters",
    label: "Edit",
    hint: "Open a chapter file for editing, or add a new chapter",
    icon: "book-open",
    tone: "edit",
  },
  {
    id: "versionControl",
    label: "Version Control",
    hint: "Save your draft, share it with co-authors, or discard it",
    icon: "refresh-cw",
    tone: "version",
  },
  {
    id: "preview",
    label: "Preview and Publish",
    hint: "Build and preview the manuscript or a draft; publish the manuscript",
    icon: "eye",
    tone: "preview",
  },
  {
    id: "editAssessment",
    label: "Edit Assignment",
    hint: "Open a structured editor for an assignment file",
    icon: "package",
    tone: "assessment",
  },
  {
    id: "manageBookAccess",
    label: "Manage Book Access",
    hint: "Add or remove who can publish this book",
    icon: "package",
    tone: "download",
  },
];

/**
 * Tasks that aren't a wizard at all — clicking them just asks the extension
 * to do something directly (open an editor tab, ...) — keyed by task id,
 * valued by the message type to send.
 */
const LAUNCHER_TASKS = {
  editAssessment: "editAssessment",
  manageBookAccess: "manageBookAccess",
};

const error = van.state("");
const books = van.state(/** @type {{ path: string, label: string }[]} */ ([]));
const selectedBookPath = van.state(/** @type {string | undefined} */ (undefined));
const chapters = van.state(/** @type {string[]} */ ([]));
const versions = van.state(/** @type {string[]} */ ([]));
const gitBacked = van.state(false);
const info = van.state("");
const signedInEmail = van.state(/** @type {string | null} */ (null));
const running = van.state(false);
const expandedTasks = van.state(new Set());

// "Preview and Publish" state: which branch/version to build or open.
const previewTarget = van.state(MANUSCRIPT_TARGET);
const previewVersion = van.state(/** @type {string | undefined} */ (undefined));
const ownDraft = van.state(/** @type {{ branch: string, displayName: string } | null} */ (null));
const otherDrafts = van.state(/** @type {{ branch: string, displayName: string }[]} */ ([]));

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
  }
  expandedTasks.val = next;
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
 * @param {{ error?: string, books: { path: string, label: string }[], selectedBookPath?: string, chapters: string[], versions?: string[], gitBacked?: boolean, info: string, running?: boolean, signedInEmail?: string | null }} state
 */
function applyState(state) {
  error.val = state.error || "";
  books.val = state.books || [];
  selectedBookPath.val = state.selectedBookPath;
  chapters.val = state.chapters || [];
  versions.val = state.versions || [];
  gitBacked.val = Boolean(state.gitBacked);
  info.val = state.info || "";
  signedInEmail.val = state.signedInEmail || null;
  if (typeof state.running === "boolean") {
    running.val = state.running;
  }

  if (state.selectedBookPath !== lastSelectedBookPath) {
    lastSelectedBookPath = state.selectedBookPath;
    previewTarget.val = MANUSCRIPT_TARGET;
    previewVersion.val = undefined;
    ownDraft.val = null;
    otherDrafts.val = [];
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
 * Sign-in status line: "Signed in as <email>" + Sign out, or a Sign in button.
 */
function AccountRow() {
  return () =>
    div(
      { class: "account-row" },
      signedInEmail.val
        ? span({ class: "choice-hint" }, `Signed in as ${signedInEmail.val}`)
        : span({ class: "choice-hint" }, "Not signed in"),
      signedInEmail.val
        ? ghostButton("Sign out", () => vscode.postMessage({ type: "signOut" }))
        : ghostButton("Sign in", () => vscode.postMessage({ type: "signIn" })),
    );
}

/**
 * Book dropdown rebuilt when the book list or selection changes.
 */
function BookSelect() {
  return () => select(
    {
      onchange: (event) => {
        vscode.postMessage({ type: "selectBook", bookPath: event.target.value });
      },
    },
    ...books.val.map((book) =>
      option({
        value: book.path,
        selected: book.path === selectedBookPath.val,
      }, book.label),
    ),
  );
}

/**
 * Shared collapsible <details> shell for every non-launcher task: a summary
 * row (icon, label, hint, chevron) plus an arbitrary body.
 * @param {{ id: string, label: string, hint: string, icon: string, tone: string }} task
 * @param {*} body - A van.tags child (a node, or a reactive `() => node` function).
 */
function TaskDetails(task, body) {
  return details(
    {
      class: `task tone-${task.tone}`,
      open: () => expandedTasks.val.has(task.id),
    },
    summary(
      {
        class: "task-summary",
        onclick: (event) => {
          event.preventDefault();
          toggleTask(task.id);
        },
      },
      span({ class: "choice-icon" }, Icon(task.icon)),
      span(
        { class: "choice-copy" },
        strong(task.label),
        span({ class: "choice-hint" }, task.hint),
      ),
      Icon("chevron-right", "choice-chevron"),
    ),
    body,
  );
}

/**
 * One row in the Edit task's chapter file list — clicking it asks the
 * extension to open that chapter's markdown file for editing.
 * @param {string} base - Chapter file base (without ".md"), from the chapters state.
 */
function ChapterFileRow(base) {
  const fileName = `${base}.md`;
  return button(
    {
      type: "button",
      class: "file-row",
      onclick: () => vscode.postMessage({ type: "openChapterFile", fileName }),
    },
    fileName,
  );
}

/**
 * Row at the top of the Edit task's chapter list that opens the book info
 * editor (title, authors, versions, ...) — a structured editor for
 * config.json, in the main editor area rather than expanding in place.
 * Styled just like a chapter file row (see ChapterFileRow) so it reads as
 * part of the same list.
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
 * The Edit task's body: a "Book Info" row, every chapter markdown file
 * (clickable to open, see ChapterFileRow), and an "Add Chapter" button that
 * creates a new one.
 */
function EditChaptersBody() {
  return () =>
    div(
      { class: "task-body" },
      div(
        { class: "checklist chapter-list" },
        BookInfoRow(),
        chapters.val.length === 0
          ? p({ class: "choice-hint" }, "No chapter files in this book.")
          : chapters.val.map((base) => ChapterFileRow(base)),
      ),
      button(
        {
          type: "button",
          onclick: () => vscode.postMessage({ type: "addChapter" }),
        },
        Icon("plus"),
        "Add Chapter",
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
 * The "Preview and Publish" task's body: a branch picker + "Build Preview",
 * an optional version picker + "Open Preview", and — only when the branch
 * picker is on "Manuscript" — a "Publish Manuscript to Web" button.
 */
function PreviewPublishBody() {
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
        onclick: () => vscode.postMessage({ type: "openPreview", target: previewTarget.val, version: previewVersion.val }),
      },
      Icon("list"),
      "Open Preview",
    ),
    () => (previewTarget.val === MANUSCRIPT_TARGET
      ? button(
          {
            type: "button",
            disabled: () => running.val,
            onclick: () => vscode.postMessage({ type: "publishManuscript" }),
          },
          Icon("upload"),
          "Publish Manuscript to Web",
        )
      : div({ hidden: true })),
  );
}

/**
 * A launcher task rendered as a plain row: clicking it asks the extension to
 * do something directly, with nothing to expand.
 * @param {{ id: string, label: string, hint: string, icon: string, tone: string }} task
 */
function LauncherRow(task) {
  return button(
    {
      type: "button",
      class: `choice tone-${task.tone}`,
      onclick: () => vscode.postMessage({ type: LAUNCHER_TASKS[task.id] }),
    },
    span({ class: "choice-icon" }, Icon(task.icon)),
    span(
      { class: "choice-copy" },
      strong(task.label),
      span({ class: "choice-hint" }, task.hint),
    ),
    Icon("chevron-right", "choice-chevron"),
  );
}

/**
 * Full task list: wizard tasks expand in place, launcher tasks act
 * immediately. "Version Control" self-hides for a book with no git repo.
 */
function TaskList() {
  return div(
    { class: "tasks" },
    ...TASKS.map((task) => {
      if (task.id === "editChapters") {
        return TaskDetails(task, EditChaptersBody());
      }
      if (task.id === "versionControl") {
        return () => (gitBacked.val ? TaskDetails(task, VersionControlBody()) : div({ hidden: true }));
      }
      if (task.id === "preview") {
        return TaskDetails(task, PreviewPublishBody());
      }
      return LAUNCHER_TASKS[task.id] ? LauncherRow(task) : undefined;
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
    case "status":
      running.val = Boolean(message.running);
      break;
    default:
      break;
  }
});

vscode.postMessage({ type: "ready" });
