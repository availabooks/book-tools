import van from "./van.js";
import { Icon } from "./icons.js";

const vscode = acquireVsCodeApi();
const { button, div, h2, header, input, label, p, pre, section, span } = van.tags;

const error = van.state("");
const apiFiles = van.state(/** @type {string[]} */ ([]));
const checkedApiFiles = van.state(new Set());
const version = van.state("dev");
const obfuscate = van.state(false);
const info = van.state("");
const running = van.state(false);
const statusText = van.state("Idle");
const logText = van.state("");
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
 * Secondary outline button, optionally with an icon.
 * @param {string} text - Button label.
 * @param {() => void} onclick - Click handler.
 * @param {{ title?: string, disabled?: () => boolean, icon?: string, class?: string | (() => string) }} [opts]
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
 * Reloads the api file list, spinning the refresh icon briefly as feedback.
 */
function refresh() {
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
 * Whether every listed file is currently selected.
 */
function allFilesSelected() {
  return apiFiles.val.length > 0 && checkedApiFiles.val.size === apiFiles.val.length;
}

/**
 * One control that selects every file or clears the selection.
 */
function FileSelectToggle() {
  return () => {
    const allOn = allFilesSelected();
    return ghostButton(
      allOn ? "None" : "All",
      () => {
        checkedApiFiles.val = allFilesSelected() ? new Set() : new Set(apiFiles.val);
      },
      {
        icon: allOn ? "square" : "check-square",
        title: allOn ? "Deselect all files" : "Select all files",
        disabled: () => apiFiles.val.length === 0,
      },
    );
  };
}

/**
 * Checkbox for one api file.
 * @param {string} item - Filename inside tools/api/.
 */
function fileInput(item) {
  return input({
    type: "checkbox",
    value: item,
    checked: () => checkedApiFiles.val.has(item),
    onchange: (event) => {
      const next = new Set(checkedApiFiles.val);
      if (event.target.checked) {
        next.add(item);
      } else {
        next.delete(item);
      }
      checkedApiFiles.val = next;
    },
  });
}

/**
 * Checklist of api files, in the order the user checked them.
 */
function FilePicker() {
  return () => div(
    { class: "chapter-picker" },
    div(
      { class: "card-head" },
      h2("Choose file(s)"),
      FileSelectToggle(),
    ),
    div(
      { class: "checklist" },
      apiFiles.val.length === 0
        ? p({ class: "choice-hint" }, "No files found in tools/api/.")
        : apiFiles.val.map((item) => label(fileInput(item), item)),
    ),
  );
}

/**
 * Sends the current selection and asks the extension to publish.
 */
function runPublish() {
  vscode.postMessage({
    type: "run",
    fileNames: [...checkedApiFiles.val],
    version: version.val,
    obfuscate: obfuscate.val,
  });
}

/**
 * Sends a request to package one of the two extensions into a .vsix.
 * @param {'developer'|'author'} target
 */
function runBuild(target) {
  vscode.postMessage({ type: "build", target });
}

/**
 * Applies a state snapshot from the extension.
 * @param {{ error?: string, apiFiles: string[], info: string, running?: boolean }} state
 */
function applyState(state) {
  error.val = state.error || "";
  apiFiles.val = state.apiFiles || [];
  info.val = state.info || "";
  pruneChecked(checkedApiFiles, apiFiles.val);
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
 * Whether the run button should be enabled.
 */
function canRun() {
  return checkedApiFiles.val.size > 0 && version.val.trim().length > 0;
}

/**
 * Full tools panel: one screen, since there's only one task.
 */
function App() {
  const logEl = pre({ class: "log" }, logText);
  const versionInput = input({
    type: "text",
    value: version.val,
    placeholder: "dev",
    oninput: (event) => {
      version.val = event.target.value;
    },
  });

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
      label({ class: "book-label" }, Icon("code"), "tools/api/ in", info),
      div(
        { class: "top-actions" },
        ghostButton("", refresh, {
          title: "Refresh file list",
          icon: "refresh-cw",
          class: () => (refreshing.val ? "spinning" : ""),
        }),
      ),
    ),
    p(
      { class: "error", hidden: () => !error.val },
      error,
    ),
    section(
      { class: "card live task-card" },
      p(
        { class: "warn" },
        Icon("alert-triangle"),
        "This posts live to the availabooks-system blog — a confirmation dialog appears when creating a brand-new post.",
      ),
      label(
        { class: "inline" },
        "Version",
        versionInput,
      ),
      label(
        { class: "inline" },
        input({
          type: "checkbox",
          checked: () => obfuscate.val,
          onchange: (event) => {
            obfuscate.val = event.target.checked;
          },
        }),
        "Obfuscate before publishing",
      ),
      FilePicker(),
      button(
        {
          type: "button",
          disabled: () => running.val || !canRun(),
          onclick: runPublish,
        },
        Icon("upload"),
        "Publish selected file(s)",
      ),
    ),
    section(
      { class: "card" },
      h2("Build"),
      p({ class: "choice-hint" }, "Runs npm install and npx vsce package in the extension's folder."),
      div(
        { class: "top-actions" },
        ghostButton(
          "Build Developer Tools",
          () => runBuild("developer"),
          { icon: "package", disabled: () => running.val },
        ),
        ghostButton(
          "Build Author Tools",
          () => runBuild("author"),
          { icon: "package", disabled: () => running.val },
        ),
      ),
    ),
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
