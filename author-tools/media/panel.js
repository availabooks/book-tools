import van from "./van.js";
import { Icon } from "./icons.js";

const vscode = acquireVsCodeApi();
const { button, div, h2, header, input, label, option, p, pre, section, select, span, strong } = van.tags;

/** @typedef {"choose" | "download" | "preview" | "publish"} WizardStep */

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
    id: "preview",
    label: "Publish locally",
    hint: "Generate HTML to preview selected chapters",
    icon: "eye",
    tone: "preview",
  },
  {
    id: "publish",
    label: "Publish to blog",
    hint: "Push chapters or assignments live — confirm when asked",
    icon: "upload",
    tone: "publish",
  },
  {
    id: "editAssessment",
    label: "Edit Assignment",
    hint: "Open a structured editor for an assignment file",
    icon: "package",
    tone: "assessment",
  },
  {
    id: "openTocLiveServer",
    label: "View Table of Contents",
    hint: "Open the local table of contents with Live Server",
    icon: "list",
    tone: "preview",
  },
  {
    id: "download",
    label: "Admin Tools",
    hint: "Tools authors seldom use",
    icon: "download",
    tone: "download",
  },
];

/** @type {Record<string, TaskMode[]>} */
const TASK_MODES = {
  download: [
    {
      id: "downloadTemplate",
      label: "Refresh template from chapter 1",
      hint: "Downloads chapter 1 and re-stamps its template chrome onto every local chapter page",
      icon: "download",
      runLabel: "Refresh template",
      chapters: "none",
    },
  ],
  preview: [
    {
      id: "previewSelected",
      label: "Preview selected chapters",
      hint: "Build a local preview",
      icon: "eye",
      runLabel: "Preview chapters",
      chapters: "many",
    },
  ],
  publish: [
    {
      id: "publishSelected",
      label: "Publish selected chapters",
      hint: "Skips any that already match the blog",
      icon: "file-up",
      runLabel: "Publish chapters",
      chapters: "many",
      group: "Chapters",
    },
    {
      id: "publishAssessment",
      label: "Publish selected assignments",
      hint: "Encrypts each file; skips any that already match the blog",
      icon: "file-up",
      runLabel: "Publish assignments",
      assessments: "many",
      group: "Assignments",
    },
  ],
};

const DEFAULT_MODE = {
  download: "downloadTemplate",
  preview: "previewSelected",
  publish: "publishSelected",
};

const error = van.state("");
const books = van.state(/** @type {{ path: string, label: string }[]} */ ([]));
const selectedBookPath = van.state(/** @type {string | undefined} */ (undefined));
const chapters = van.state(/** @type {string[]} */ ([]));
const checkedChapters = van.state(new Set());
const assessments = van.state(/** @type {string[]} */ ([]));
const checkedAssessments = van.state(new Set());
const info = van.state("");
const running = van.state(false);
const statusText = van.state("Idle");
const logText = van.state("");
const step = van.state(/** @type {WizardStep} */ ("choose"));
const taskMode = van.state("");
const refreshing = van.state(false);
let refreshSpinTimer;

/**
 * Keeps Pico's color scheme in sync with the VS Code theme.
 */
function syncTheme() {
  const light = document.body.classList.contains("vscode-light");
  document.documentElement.dataset.theme = light ? "light" : "dark";
}

/**
 * Mode definition for the current wizard step.
 */
function currentSpec() {
  const modes = TASK_MODES[step.val];
  if (!modes) {
    return undefined;
  }
  return modes.find((mode) => mode.id === taskMode.val) || modes[0];
}

/**
 * Whether the current mode has a valid chapter selection.
 * @param {TaskMode} [spec] - Mode to check; defaults to the current one.
 */
function canRun(spec) {
  const mode = spec || currentSpec();
  if (!mode) {
    return false;
  }
  if (mode.chapters === "one") {
    return checkedChapters.val.size === 1;
  }
  if (mode.chapters === "many") {
    return checkedChapters.val.size > 0;
  }
  if (mode.assessments === "one") {
    return checkedAssessments.val.size === 1;
  }
  if (mode.assessments === "many") {
    return checkedAssessments.val.size > 0;
  }
  return true;
}

/**
 * Switches the sub-mode and trims chapter selection to one item when required.
 * @param {string} id - Action id for the selected mode.
 */
function setTaskMode(id) {
  taskMode.val = id;
  const spec = currentSpec();
  if (spec && spec.chapters === "one" && checkedChapters.val.size > 1) {
    const [first] = checkedChapters.val;
    checkedChapters.val = new Set([first]);
  }
}

/**
 * Tasks that aren't a wizard step at all — clicking them just asks the
 * extension to do something directly (open an editor tab, launch Live
 * Server, ...) — keyed by task id, valued by the message type to send.
 */
const LAUNCHER_TASKS = {
  editAssessment: "editAssessment",
  openTocLiveServer: "openTocLiveServer",
};

/**
 * Opens a wizard task, with a default sub-mode for chapter tools. Launcher
 * tasks (see LAUNCHER_TASKS) stay on "choose" instead of navigating.
 * @param {WizardStep} id - Task to open.
 */
function chooseTask(id) {
  if (LAUNCHER_TASKS[id]) {
    vscode.postMessage({ type: LAUNCHER_TASKS[id] });
    return;
  }
  step.val = id;
  taskMode.val = DEFAULT_MODE[id] || "";
  if (!running.val) {
    logText.val = "";
    statusText.val = "Idle";
  }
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
 * Reloads books and chapters, spinning the refresh icon briefly as feedback.
 */
function refreshBooks() {
  vscode.postMessage({ type: "refresh" });
  refreshing.val = false;
  requestAnimationFrame(() => {
    refreshing.val = true;
    clearTimeout(refreshSpinTimer);
    refreshSpinTimer = setTimeout(() => {
      refreshing.val = false;
    }, 700);
  });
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
 * @param {{ error?: string, books: { path: string, label: string }[], selectedBookPath?: string, chapters: string[], assessments: string[], info: string, running?: boolean }} state
 */
function applyState(state) {
  error.val = state.error || "";
  books.val = state.books || [];
  selectedBookPath.val = state.selectedBookPath;
  chapters.val = state.chapters || [];
  assessments.val = state.assessments || [];
  info.val = state.info || "";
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
 * Returns to the task picker, clearing output once the current run finishes.
 */
function goBack() {
  step.val = "choose";
  taskMode.val = "";
  if (!running.val) {
    logText.val = "";
    statusText.val = "Idle";
  }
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
 * Back button plus the current task title.
 * @param {string} title - Task heading.
 * @param {string} icon - Title icon name.
 */
function StepBar(title, icon) {
  return div(
    { class: "step-bar" },
    ghostButton("", goBack, { icon: "arrow-left", title: "Back" }),
    h2(Icon(icon), title),
  );
}

/**
 * One radio option for a sub-mode.
 * @param {TaskMode} mode
 */
function ModeOption(mode) {
  return label(
    { class: "mode-option" },
    input({
      type: "radio",
      name: "task-mode",
      checked: () => taskMode.val === mode.id,
      onchange: () => setTaskMode(mode.id),
    }),
    span(
      { class: "choice-copy" },
      strong(mode.label),
      span({ class: "choice-hint" }, mode.hint),
    ),
  );
}

/**
 * Sub-mode radios for a task (download / preview / publish), grouped under a
 * label (e.g. "Chapters" / "Assignments") when the modes declare one.
 * @param {TaskMode[]} modes - Modes for the current task.
 */
function ModePicker(modes) {
  if (modes.length < 2) {
    return undefined;
  }
  if (!modes.some((mode) => mode.group)) {
    return div({ class: "mode-list" }, ...modes.map((mode) => ModeOption(mode)));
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
        div({ class: "mode-list" }, ...group.modes.map((mode) => ModeOption(mode))),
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
 * Chapter list as radios (exactly one) or checkboxes (one or more).
 */
function ChapterPicker() {
  return () => {
    const spec = currentSpec();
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
        { class: "checklist" },
        chapters.val.length === 0
          ? p({ class: "choice-hint" }, "No numbered chapter files in this book.")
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
 * Assessment file checklist for the current mode.
 */
function AssessmentPicker() {
  return () => {
    const spec = currentSpec();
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
 * Run control for the selected sub-mode.
 */
function ModeRunButton() {
  return () => {
    const spec = currentSpec();
    if (!spec) {
      return div({ hidden: true });
    }
    return runButton(spec.id, spec.runLabel, spec.icon, () => canRun(spec));
  };
}

/**
 * First wizard step: pick a task.
 */
function ChooseStep() {
  return section(
    { class: "card choose" },
    h2({ class: "choose-title" }, "What do you want to do?"),
    div(
      { class: "choice-list" },
      ...TASKS.map((task, index) =>
        button({
          type: "button",
          class: `choice tone-${task.tone}`,
          onclick: () => chooseTask(/** @type {WizardStep} */ (task.id)),
        },
        span({ class: "choice-icon" }, Icon(task.icon)),
        span(
          { class: "choice-copy" },
          strong(`${index + 1}. ${task.label}`),
          span({ class: "choice-hint" }, task.hint),
        ),
        Icon("chevron-right", "choice-chevron"),
        ),
      ),
    ),
  );
}

/**
 * Download, preview, or publish step: mode, an item picker when needed, one
 * run button. Each picker self-hides when the current mode doesn't need it,
 * so a step can list more than one (e.g. publish needs both a chapter picker
 * and an assignment picker, depending on which mode is selected).
 * @param {string} title - Task heading.
 * @param {string} icon - Title icon name.
 * @param {boolean} live - Whether to mark the actions as posting live.
 * @param {TaskMode[]} modes - Sub-modes for this task.
 * @param {(() => Node)[]} pickers - Item pickers available to this task's modes.
 */
function TaskStep(title, icon, live, modes, pickers) {
  return div(
    { class: "step" },
    StepBar(title, icon),
    section(
      { class: live ? "card live task-card" : "card task-card" },
      live
        ? p(
            { class: "warn" },
            Icon("alert-triangle"),
            "These post live to the blog — a confirmation dialog appears before anything is published.",
          )
        : undefined,
      ModePicker(modes),
      ...pickers.map((picker) => picker()),
      ModeRunButton(),
    ),
  );
}

/**
 * Wizard body for the current step.
 */
function StepView() {
  return () => {
    switch (step.val) {
      case "choose":
        return ChooseStep();
      case "download":
        return TaskStep("Admin Tools", "download", false, TASK_MODES.download, [ChapterPicker]);
      case "preview":
        return TaskStep("Preview locally", "eye", false, TASK_MODES.preview, [ChapterPicker]);
      case "publish":
        return TaskStep("Publish to blog", "upload", true, TASK_MODES.publish, [ChapterPicker, AssessmentPicker]);
      default: {
        const _exhaustive = step.val;
        return p({ class: "error" }, `Unknown step: ${_exhaustive}`);
      }
    }
  };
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
      label({ class: "book-label" }, Icon("book-open"), "Book", BookSelect()),
      div(
        { class: "top-actions" },
        ghostButton("", refreshBooks, {
          title: "Refresh books and chapters",
          icon: "refresh-cw",
          class: () => (refreshing.val ? "spinning" : ""),
        }),
      ),
      p({ class: "info" }, info),
    ),
    p(
      {
        class: "error",
        hidden: () => !error.val,
      },
      error,
    ),
    StepView(),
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
    default:
      break;
  }
});

vscode.postMessage({ type: "ready" });
