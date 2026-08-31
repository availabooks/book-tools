import van from "./van.js";
import { Icon } from "./icons.js";

const vscode = acquireVsCodeApi();
const { button, details, div, h2, header, input, label, option, p, pre, section, select, span, strong, summary } = van.tags;

/** @typedef {"none" | "one" | "many"} ItemNeed */

/**
 * @typedef {{
 *   id: string,
 *   label: string,
 *   hint: string,
 *   icon: string,
 *   runLabel: string,
 *   chapters?: ItemNeed,
 *   assessments?: ItemNeed,
 *   group?: string,
 * }} TaskMode
 */

const TASKS = [
  {
    id: "editChapters",
    label: "Edit",
    hint: "Open a chapter file for editing, or add a new chapter",
    icon: "book-open",
    tone: "edit",
  },
  {
    id: "preview",
    label: "Publish",
    hint: "Build selected chapters into dist/<book> as a static site",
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

/** @type {Record<string, TaskMode[]>} */
const TASK_MODES = {
  preview: [
    {
      id: "previewSelected",
      label: "Preview selected chapters",
      hint: "Converts markdown to HTML via pandoc and writes it into dist/<book>",
      icon: "eye",
      runLabel: "Build Local Preview",
      chapters: "many",
    },
  ],
};

/**
 * Extra action buttons rendered below a wizard task's main mode-run button —
 * for actions that belong to the task but don't share its chapter/assessment
 * picker: a "launcher" posts a message straight to the extension (no run-action
 * plumbing), a "run" goes through the normal run-action flow but never needs a
 * selection. The preview task's own "View Local Preview" launcher(s) are
 * computed dynamically (see previewLaunchers) since a book with more than one
 * published version needs one per version instead.
 * @type {Record<string, { kind: "launcher" | "run", id: string, label: string, icon: string, version?: string }[]>}
 */
const TASK_EXTRA_BUTTONS = {
  preview: [
    { kind: "run", id: "deployStaticPreview", label: "Deploy preview to production", icon: "upload" },
  ],
};

/**
 * Capitalized display label for a version name, e.g. "alpha" -> "Alpha".
 * @param {string} name
 */
function versionLabel(name) {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * "View Local Preview" launcher(s) for the preview task: one per declared
 * version, each opening that version's own dist/<book>/<version>/toc.html,
 * when the active book publishes more than one version; a single generic
 * launcher otherwise (dist/<book>/toc.html).
 */
function previewLaunchers() {
  if (versions.val.length > 1) {
    return versions.val.map((name) => ({
      kind: "launcher",
      id: "openTocLiveServer",
      version: name,
      label: `Preview ${versionLabel(name)}`,
      icon: "list",
    }));
  }
  return [{ kind: "launcher", id: "openTocLiveServer", label: "View Local Preview", icon: "list" }];
}

/**
 * Every extra action button for a wizard task, in display order.
 * @param {string} taskId - Task the buttons belong to.
 */
function extraButtonsFor(taskId) {
  const extras = TASK_EXTRA_BUTTONS[taskId] || [];
  return taskId === "preview" ? [...previewLaunchers(), ...extras] : extras;
}

/** Item pickers each wizard task needs, in display order. */
const TASK_PICKERS = {
  preview: ["chapters"],
};

const DEFAULT_MODE = {
  preview: "previewSelected",
};

/**
 * Tasks that aren't a wizard at all — clicking them just asks the extension
 * to do something directly (open an editor tab, launch Live Server, ...) —
 * keyed by task id, valued by the message type to send.
 */
const LAUNCHER_TASKS = {
  editAssessment: "editAssessment",
  manageBookAccess: "manageBookAccess",
};

const error = van.state("");
const books = van.state(/** @type {{ path: string, label: string }[]} */ ([]));
const selectedBookPath = van.state(/** @type {string | undefined} */ (undefined));
const chapters = van.state(/** @type {string[]} */ ([]));
const checkedChapters = van.state(new Set());
const assessments = van.state(/** @type {string[]} */ ([]));
const checkedAssessments = van.state(new Set());
const versions = van.state(/** @type {string[]} */ ([]));
const info = van.state("");
const signedInEmail = van.state(/** @type {string | null} */ (null));
const running = van.state(false);
const statusText = van.state("Idle");
const logText = van.state("");
const expandedTasks = van.state(new Set());

/** Currently selected sub-mode id for each wizard task, keyed by task id. */
const taskModeState = Object.fromEntries(
  Object.keys(TASK_MODES).map((id) => [id, van.state(DEFAULT_MODE[id])]),
);

/**
 * Keeps Pico's color scheme in sync with the VS Code theme.
 */
function syncTheme() {
  const light = document.body.classList.contains("vscode-light");
  document.documentElement.dataset.theme = light ? "light" : "dark";
}

/**
 * Mode definition currently selected for a wizard task.
 * @param {string} taskId - Task id, e.g. 'publish'.
 */
function specFor(taskId) {
  const modes = TASK_MODES[taskId];
  if (!modes) {
    return undefined;
  }
  return modes.find((mode) => mode.id === taskModeState[taskId].val) || modes[0];
}

/**
 * Whether a mode has a valid item selection to run.
 * @param {TaskMode} [spec] - Mode to check.
 */
function canRun(spec) {
  if (!spec) {
    return false;
  }
  if (spec.chapters === "one") {
    return checkedChapters.val.size === 1;
  }
  if (spec.chapters === "many") {
    return checkedChapters.val.size > 0;
  }
  if (spec.assessments === "one") {
    return checkedAssessments.val.size === 1;
  }
  if (spec.assessments === "many") {
    return checkedAssessments.val.size > 0;
  }
  return true;
}

/**
 * Switches a task's sub-mode and trims chapter selection to one item when required.
 * @param {string} taskId - Task the mode belongs to.
 * @param {string} id - Action id for the selected mode.
 */
function setTaskMode(taskId, id) {
  taskModeState[taskId].val = id;
  const spec = specFor(taskId);
  if (spec && spec.chapters === "one" && checkedChapters.val.size > 1) {
    const [first] = checkedChapters.val;
    checkedChapters.val = new Set([first]);
  }
}

/**
 * Opens or closes a wizard task's details, clearing stale output the first
 * time it's opened (so old output doesn't linger when switching tools).
 * @param {string} taskId - Task to toggle.
 */
function toggleTask(taskId) {
  const next = new Set(expandedTasks.val);
  if (next.has(taskId)) {
    next.delete(taskId);
  } else {
    next.add(taskId);
    if (!running.val) {
      logText.val = "";
      statusText.val = "Idle";
    }
  }
  expandedTasks.val = next;
}

/**
 * Drops checked values that are no longer in the item list.
 * @param {{ val: Set<string> }} checked - Checked-value state to prune.
 * @param {string[]} items - Values that are still valid.
 */
function pruneChecked(checked, items) {
  const allowed = new Set(items);
  const next = new Set([...checked.val].filter((value) => allowed.has(value)));
  if (next.size !== checked.val.size) {
    checked.val = next;
  }
}

/**
 * Tool action button, disabled while a script is running or the selection is invalid.
 * @param {string} action - Action name sent to the extension.
 * @param {string} text - Button label.
 * @param {string} icon - Icon name.
 * @param {() => boolean} [isReady] - Extra enablement check.
 */
function runButton(action, text, icon, isReady) {
  return button({
    type: "button",
    disabled: () => running.val || (isReady ? !isReady() : false),
    onclick: () => runAction(action),
  }, Icon(icon), text);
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
 * Collects the current UI selection and asks the extension to run an action.
 * @param {string} action - Action name sent to the extension.
 */
function runAction(action) {
  vscode.postMessage({
    type: "run",
    action,
    chapters: [...checkedChapters.val],
    assessments: [...checkedAssessments.val],
  });
}

/**
 * Applies a state snapshot from the extension.
 * @param {{ error?: string, books: { path: string, label: string }[], selectedBookPath?: string, chapters: string[], assessments: string[], versions?: string[], info: string, running?: boolean, signedInEmail?: string | null }} state
 */
function applyState(state) {
  error.val = state.error || "";
  books.val = state.books || [];
  selectedBookPath.val = state.selectedBookPath;
  chapters.val = state.chapters || [];
  assessments.val = state.assessments || [];
  versions.val = state.versions || [];
  info.val = state.info || "";
  signedInEmail.val = state.signedInEmail || null;
  pruneChecked(checkedChapters, chapters.val);
  pruneChecked(checkedAssessments, assessments.val);
  if (typeof state.running === "boolean") {
    running.val = state.running;
  }
}

/**
 * Appends text to the output pane, optionally replacing it first.
 * @param {string} text - Chunk to add.
 * @param {boolean} [clear] - When true, replace the log instead of appending.
 */
function appendLog(text, clear) {
  logText.val = clear ? text : logText.val + text;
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
 * One radio option for a task's sub-mode.
 * @param {TaskMode} mode
 * @param {string} taskId - Task the mode belongs to.
 */
function ModeOption(mode, taskId) {
  return label(
    { class: "mode-option" },
    input({
      type: "radio",
      name: `task-mode-${taskId}`,
      checked: () => taskModeState[taskId].val === mode.id,
      onchange: () => setTaskMode(taskId, mode.id),
    }),
    span(
      { class: "choice-copy" },
      strong(mode.label),
      span({ class: "choice-hint" }, mode.hint),
    ),
  );
}

/**
 * Sub-mode radios for a task, grouped under a label (e.g. "Chapters" /
 * "Assignments") when the modes declare one.
 * @param {TaskMode[]} modes - Modes for the task.
 * @param {string} taskId - Task the modes belong to.
 */
function ModePicker(modes, taskId) {
  if (modes.length < 2) {
    return undefined;
  }
  if (!modes.some((mode) => mode.group)) {
    return div({ class: "mode-list" }, ...modes.map((mode) => ModeOption(mode, taskId)));
  }

  const groups = [];
  const byName = new Map();
  for (const mode of modes) {
    const name = mode.group || "";
    if (!byName.has(name)) {
      const bucket = { name, modes: [] };
      byName.set(name, bucket);
      groups.push(bucket);
    }
    byName.get(name).modes.push(mode);
  }

  return div(
    { class: "mode-groups" },
    ...groups.map((group) =>
      div(
        { class: "mode-group" },
        group.name ? div({ class: "mode-group-label" }, group.name) : undefined,
        div({ class: "mode-list" }, ...group.modes.map((mode) => ModeOption(mode, taskId))),
      ),
    ),
  );
}

/**
 * Radio or checkbox for one chapter.
 * @param {string} item - Chapter id.
 * @param {boolean} single - When true, only one chapter can be selected.
 */
function chapterInput(item, single) {
  const props = {
    type: single ? "radio" : "checkbox",
    value: item,
    checked: () => checkedChapters.val.has(item),
    onchange: (event) => {
      if (single) {
        checkedChapters.val = new Set([item]);
        return;
      }
      const next = new Set(checkedChapters.val);
      if (event.target.checked) {
        next.add(item);
      } else {
        next.delete(item);
      }
      checkedChapters.val = next;
    },
  };
  if (single) {
    props.name = "chapter";
  }
  return input(props);
}

/**
 * Whether every listed chapter is currently selected.
 */
function allChaptersSelected() {
  return chapters.val.length > 0 && checkedChapters.val.size === chapters.val.length;
}

/**
 * One control that selects every chapter or clears the selection.
 */
function ChapterSelectToggle() {
  return () => {
    const allOn = allChaptersSelected();
    return ghostButton(
      allOn ? "None" : "All",
      () => {
        checkedChapters.val = allChaptersSelected()
          ? new Set()
          : new Set(chapters.val);
      },
      {
        icon: allOn ? "square" : "check-square",
        title: allOn ? "Deselect all chapters" : "Select all chapters",
        disabled: () => chapters.val.length === 0,
      },
    );
  };
}

/**
 * Chapter list as radios (exactly one) or checkboxes (one or more), for the
 * given task's currently selected mode. Self-hides when that mode doesn't
 * need a chapter selection.
 * @param {string} taskId - Task this picker belongs to.
 */
function ChapterPicker(taskId) {
  return () => {
    const spec = specFor(taskId);
    if (!spec || !spec.chapters || spec.chapters === "none") {
      return div({ hidden: true });
    }
    const single = spec.chapters === "one";
    return div(
      { class: "chapter-picker" },
      div(
        { class: "card-head" },
        h2(single ? "Choose a chapter" : "Choose chapters"),
        single ? undefined : ChapterSelectToggle(),
      ),
      div(
        { class: "checklist chapter-list" },
        chapters.val.length === 0
          ? p({ class: "choice-hint" }, "No chapter files in this book.")
          : chapters.val.map((item) => label(chapterInput(item, single), item)),
      ),
    );
  };
}

/**
 * Checkbox for one assessment file.
 * @param {string} item - Assessment filename.
 */
function assessmentInput(item) {
  return input({
    type: "checkbox",
    value: item,
    checked: () => checkedAssessments.val.has(item),
    onchange: (event) => {
      const next = new Set(checkedAssessments.val);
      if (event.target.checked) {
        next.add(item);
      } else {
        next.delete(item);
      }
      checkedAssessments.val = next;
    },
  });
}

/**
 * Whether every listed assessment file is currently selected.
 */
function allAssessmentsSelected() {
  return assessments.val.length > 0 && checkedAssessments.val.size === assessments.val.length;
}

/**
 * One control that selects every assessment file or clears the selection.
 */
function AssessmentSelectToggle() {
  return () => {
    const allOn = allAssessmentsSelected();
    return ghostButton(
      allOn ? "None" : "All",
      () => {
        checkedAssessments.val = allAssessmentsSelected()
          ? new Set()
          : new Set(assessments.val);
      },
      {
        icon: allOn ? "square" : "check-square",
        title: allOn ? "Deselect all assessment files" : "Select all assessment files",
        disabled: () => assessments.val.length === 0,
      },
    );
  };
}

/**
 * Assessment file checklist for the given task's currently selected mode.
 * @param {string} taskId - Task this picker belongs to.
 */
function AssessmentPicker(taskId) {
  return () => {
    const spec = specFor(taskId);
    if (!spec || !spec.assessments || spec.assessments === "none") {
      return div({ hidden: true });
    }
    return div(
      { class: "chapter-picker" },
      div(
        { class: "card-head" },
        h2("Choose assessment file(s)"),
        AssessmentSelectToggle(),
      ),
      div(
        { class: "checklist" },
        assessments.val.length === 0
          ? p({ class: "choice-hint" }, "No files in this book's assessments/ folder.")
          : assessments.val.map((item) => label(assessmentInput(item), item)),
      ),
    );
  };
}

/**
 * Run control for a task's currently selected sub-mode.
 * @param {string} taskId - Task this button belongs to.
 */
function ModeRunButton(taskId) {
  return () => {
    const spec = specFor(taskId);
    if (!spec) {
      return div({ hidden: true });
    }
    return runButton(spec.id, spec.runLabel, spec.icon, () => canRun(spec));
  };
}

/**
 * One picker component for a named item kind.
 * @param {"chapters" | "assessments"} name
 * @param {string} taskId - Task this picker belongs to.
 */
function pickerFor(name, taskId) {
  return name === "chapters" ? ChapterPicker(taskId) : AssessmentPicker(taskId);
}

/**
 * One of a wizard task's extra action buttons (see TASK_EXTRA_BUTTONS): a
 * launcher posts a message straight to the extension, a run goes through the
 * normal run-action flow — neither needs the task's chapter/assessment picker.
 * @param {{ kind: "launcher" | "run", id: string, label: string, icon: string, version?: string }} extra
 */
function ExtraButton(extra) {
  if (extra.kind === "launcher") {
    return button(
      {
        type: "button",
        disabled: () => running.val,
        onclick: () => vscode.postMessage(
          extra.version ? { type: extra.id, version: extra.version } : { type: extra.id },
        ),
      },
      Icon(extra.icon),
      extra.label,
    );
  }
  return runButton(extra.id, extra.label, extra.icon);
}

/**
 * A wizard task rendered as a collapsible <details>: the summary is always
 * visible (icon, label, hint); expanding it reveals the mode picker, item
 * picker(s), and run button in place — no page navigation.
 * @param {{ id: string, label: string, hint: string, icon: string, tone: string, live?: boolean }} task
 */
function WizardTaskDetails(task) {
  const modes = TASK_MODES[task.id] || [];
  const pickers = TASK_PICKERS[task.id] || [];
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
    div(
      { class: "task-body" },
      task.live
        ? p(
            { class: "warn" },
            Icon("alert-triangle"),
            "These post live to the blog — a confirmation dialog appears before anything is published.",
          )
        : undefined,
      ModePicker(modes, task.id),
      ...pickers.map((name) => pickerFor(name, task.id)),
      ModeRunButton(task.id),
      () => div({ class: "extra-buttons" }, ...extraButtonsFor(task.id).map(ExtraButton)),
    ),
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
 * The Edit task's body: every chapter markdown file (clickable to open, see
 * ChapterFileRow) plus an "Add Chapter" button that creates a new one.
 */
function EditChaptersBody() {
  return () =>
    div(
      { class: "task-body" },
      div(
        { class: "checklist chapter-list" },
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
 * The "Edit" task rendered as a collapsible <details>, listing chapter
 * markdown files (see EditChaptersBody) instead of the mode/picker/run-button
 * layout other wizard tasks use.
 * @param {{ id: string, label: string, hint: string, icon: string, tone: string }} task
 */
function EditChaptersDetails(task) {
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
    EditChaptersBody(),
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
 * Full task list: wizard tasks expand in place, launcher tasks act immediately.
 */
function TaskList() {
  return div(
    { class: "tasks" },
    ...TASKS.map((task) => {
      if (task.id === "editChapters") {
        return EditChaptersDetails(task);
      }
      return LAUNCHER_TASKS[task.id] ? LauncherRow(task) : WizardTaskDetails(task);
    }),
  );
}

/**
 * Full tools panel.
 */
function App() {
  const logEl = pre({ class: "log" }, logText);

  van.derive(() => {
    logText.val;
    queueMicrotask(() => {
      logEl.scrollTop = logEl.scrollHeight;
    });
  });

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
    section(
      {
        class: "log-card",
        hidden: () => !running.val && !logText.val,
      },
      div(
        { class: "card-head" },
        h2(Icon("terminal"), "Output"),
        span({
          class: () => (running.val ? "status running" : "status"),
        }, statusText),
      ),
      logEl,
    ),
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
    case "log":
      appendLog(message.text, message.clear);
      break;
    case "status":
      statusText.val = message.text;
      running.val = Boolean(message.running);
      break;
    case "selectItem":
      if (message.kind === "chapter") {
        checkedChapters.val = new Set([message.id]);
      } else if (message.kind === "assessment") {
        checkedAssessments.val = new Set([message.id]);
      }
      break;
    default:
      break;
  }
});

vscode.postMessage({ type: "ready" });
