import van from "./van.js";
import { Icon } from "./icons.js";

const vscode = acquireVsCodeApi();
const { button, div, h2, header, label, p, pre, section, span } = van.tags;

const error = van.state("");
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
 * Sends a request to package one of the two extensions into a .vsix.
 * @param {'developer'|'author'} target
 */
function runBuild(target) {
  vscode.postMessage({ type: "build", target });
}

/**
 * Sends a request to build+deploy tools/api/ to Cloudflare Pages.
 */
function runDeploySystem() {
  vscode.postMessage({ type: "deploySystem" });
}

/**
 * Applies a state snapshot from the extension.
 * @param {{ error?: string, info: string, running?: boolean }} state
 */
function applyState(state) {
  error.val = state.error || "";
  info.val = state.info || "";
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
 * Full tools panel: one screen, since there's only one task.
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
      { class: "card" },
      h2("Build"),
      p({ class: "choice-hint" }, "Runs npm install and npx vsce package, then installs the .vsix."),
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
      { class: "card" },
      h2("Deploy to Cloudflare"),
      p(
        { class: "choice-hint" },
        "Rebuilds every file in tools/api/ into dev/ (plain) and stable/ " +
          "(obfuscated) and deploys both to the shared availabooks-system " +
          "Pages project.",
      ),
      div(
        { class: "top-actions" },
        ghostButton(
          "Deploy System Files",
          runDeploySystem,
          { icon: "upload", disabled: () => running.val },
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
