import van from "./van.js";
import { Icon } from "./icons.js";

const vscode = acquireVsCodeApi();
const { button, div, h2, header, label, p, section } = van.tags;

const error = van.state("");
const info = van.state("");
const running = van.state(false);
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
 * Reloads the resolved tools/system-files/ path, spinning the refresh icon
 * briefly as feedback.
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
 * Sends a request to deploy tools/system-files/ to Cloudflare Pages.
 */
function runDeploySystem() {
  vscode.postMessage({ type: "deploySystem" });
}

/**
 * Sends a request to copy tools/system-files/dev/ over stable/.
 */
function runPromoteToStable() {
  vscode.postMessage({ type: "promoteToStable" });
}

/**
 * Sends a request to start the app/ Worker's local dev server.
 */
function runStartAppServer() {
  vscode.postMessage({ type: "startAppServer" });
}

/**
 * Sends a request to publish the app/ Worker to production.
 */
function runPublishApp() {
  vscode.postMessage({ type: "publishApp" });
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
 * Full tools panel: one screen, since there's only one task.
 */
function App() {
  return div(
    { class: "app" },
    header(
      { class: "top" },
      label({ class: "book-label" }, Icon("code"), "tools/system-files/ in", info),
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
        ghostButton(
          "Build Blogger Tools",
          () => runBuild("blogger"),
          { icon: "package", disabled: () => running.val },
        ),
      ),
    ),
    section(
      { class: "card" },
      h2("Promote"),
      p(
        { class: "choice-hint" },
        "Copies tools/system-files/dev/ over stable/ — the explicit " +
          "\"ship verified dev changes to everyone else\" step. Review the " +
          "resulting diff in tools/ before deploying stable.",
      ),
      div(
        { class: "top-actions" },
        ghostButton(
          "Promote dev to Stable",
          runPromoteToStable,
          { icon: "file-up", disabled: () => running.val },
        ),
      ),
    ),
    section(
      { class: "card" },
      h2("Deploy to Cloudflare"),
      p(
        { class: "choice-hint" },
        "Uploads tools/system-files/ (dev/ and stable/, as they currently " +
          "sit on disk) — only the files that changed since the last " +
          "deploy. Most books load stable/ — test changes against dev/ " +
          "first, then Promote before deploying stable.",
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
      { class: "card" },
      h2("App"),
      p(
        { class: "choice-hint" },
        "The app/ Worker (sign-in, courses, roster) at app.availabooks.com.",
      ),
      div(
        { class: "top-actions" },
        ghostButton(
          "Start Local Server",
          runStartAppServer,
          { icon: "terminal" },
        ),
        ghostButton(
          "Publish App",
          runPublishApp,
          { icon: "upload", disabled: () => running.val },
        ),
      ),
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
    case "status":
      running.val = Boolean(message.running);
      break;
    default:
      break;
  }
});

vscode.postMessage({ type: "ready" });
