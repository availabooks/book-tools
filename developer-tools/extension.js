const vscode = require("vscode");
const path = require("path");

const { findRepoRoot } = require("./repo");
const { buildExtensionVsix } = require("./build");
const { deploySystemFiles } = require("./systemDeploy");

let outputChannel;

/**
 * Appends a line to the shared output channel.
 * @param {string} text
 */
function log(text) {
  outputChannel.appendLine(text);
}

/**
 * Absolute paths of every open workspace folder.
 */
function workspaceFolderPaths() {
  const folders = vscode.workspace.workspaceFolders;
  return folders ? folders.map((folder) => folder.uri.fsPath) : [];
}

/**
 * Resolves the monorepo root, showing an error and no-opping if not found.
 * @param {(repoRoot: string) => Promise<void>} callback
 */
async function withRepoRoot(callback) {
  const repoRoot = findRepoRoot(workspaceFolderPaths());
  if (!repoRoot) {
    vscode.window.showErrorMessage(
      "Open the Availabooks monorepo (containing tools/api/) to use Availabooks Developer Tools.",
    );
    return;
  }
  await callback(repoRoot);
}

/**
 * Shows the output channel and runs task inside a progress notification,
 * reporting any thrown error to both the channel and an error toast.
 * @param {string} title
 * @param {() => Promise<void>} task
 */
function runWithProgress(title, task) {
  outputChannel.show(true);
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, async () => {
    try {
      await task();
    } catch (error) {
      log(`\nError: ${error.message || error}`);
      vscode.window.showErrorMessage(String(error.message || error));
    }
  });
}

/**
 * Installs a packaged .vsix via VS Code's own install command — works
 * whether this is running in VS Code or a fork like Cursor, with no
 * dependency on a `code`/`cursor` CLI being on PATH.
 * @param {string} vsixPath
 * @param {(text: string) => void} runLog
 */
async function installVsix(vsixPath, runLog) {
  runLog(`Installing ${vsixPath}`);
  await vscode.commands.executeCommand("workbench.extensions.installExtension", vscode.Uri.file(vsixPath));
  runLog("Installed. Reload the window if the extension was already active.");
}

/**
 * Shared flow behind both "Build .vsix" Command Palette commands.
 * @param {'developer'|'author'} target
 */
async function runBuildCommand(target) {
  await withRepoRoot(async (repoRoot) => {
    await runWithProgress(`Building ${target} extension…`, async () => {
      const vsixPath = await buildExtensionVsix(repoRoot, target, log);
      await installVsix(vsixPath, log);
    });
  });
}

/**
 * Command Palette flow for deploying tools/api/ to Cloudflare Pages.
 */
async function runDeploySystemFilesCommand() {
  await withRepoRoot(async (repoRoot) => {
    await runWithProgress("Deploying system files…", async () => {
      log(`$ deploy system files (in ${repoRoot})\n`);
      await deploySystemFiles(repoRoot, log);
      log("\nDone.");
    });
  });
}

/**
 * Owns repo-root discovery and webview messaging for the "Availabooks Dev" panel.
 */
class DeveloperToolsController {
  /**
   * @param {vscode.ExtensionContext} context
   */
  constructor(context) {
    this.context = context;
    this.webviews = new Set();
    this.webviewListeners = new Map();
    this.running = false;
  }

  /**
   * Attaches a webview so it receives state and can run tools.
   * @param {vscode.Webview} webview
   */
  attach(webview) {
    this.detach(webview);
    this.webviews.add(webview);
    const subscription = webview.onDidReceiveMessage((message) => this.handleMessage(message));
    this.webviewListeners.set(webview, subscription);
    this.pushState();
  }

  /**
   * Drops a disposed webview and its message listener.
   * @param {vscode.Webview} webview
   */
  detach(webview) {
    if (!webview) {
      return;
    }
    this.webviews.delete(webview);
    const subscription = this.webviewListeners.get(webview);
    if (subscription) {
      subscription.dispose();
      this.webviewListeners.delete(webview);
    }
  }

  /**
   * Sends a message to every live webview, dropping any that have been disposed.
   * @param {object} message
   */
  broadcast(message) {
    for (const webview of [...this.webviews]) {
      try {
        webview.postMessage(message);
      } catch {
        this.detach(webview);
      }
    }
  }

  /**
   * Appends a line to every attached webview's log pane.
   * @param {string} text
   */
  log(text) {
    this.broadcast({ type: "log", text: `${text}\n` });
  }

  /**
   * Updates the running flag and every webview's status line.
   * @param {string} text
   * @param {boolean} [running]
   */
  setStatus(text, running = false) {
    this.running = running;
    this.broadcast({ type: "status", text, running });
  }

  /**
   * Rebuilds the webview's snapshot: the resolved tools/api/ path, or an error.
   */
  snapshot() {
    const repoRoot = findRepoRoot(workspaceFolderPaths());
    if (!repoRoot) {
      return {
        error: "Open the Availabooks monorepo (containing tools/api/) to use Availabooks Developer Tools.",
        info: "",
        running: this.running,
      };
    }
    return {
      error: undefined,
      info: path.join(repoRoot, "tools", "api"),
      running: this.running,
    };
  }

  /**
   * Pushes the current snapshot to all webviews.
   */
  pushState() {
    this.broadcast({ type: "state", ...this.snapshot() });
  }

  /**
   * Handles a message from the webview.
   * @param {{ type: string, target?: string }} message
   */
  handleMessage(message) {
    switch (message.type) {
      case "ready":
      case "refresh":
        this.pushState();
        break;
      case "build":
        this.runBuild(message.target);
        break;
      case "deploySystem":
        this.runDeploySystemFiles();
        break;
      default:
        break;
    }
  }

  /**
   * Packages the developer-tools or author-tools extension into a .vsix.
   * @param {'developer'|'author'} target
   */
  runBuild(target) {
    if (this.running) {
      vscode.window.showWarningMessage("Another task is already running. Wait for it to finish.");
      return;
    }
    const repoRoot = findRepoRoot(workspaceFolderPaths());
    if (!repoRoot) {
      vscode.window.showErrorMessage(
        "Open the Availabooks monorepo (containing tools/api/) to use Availabooks Developer Tools.",
      );
      return;
    }

    const description = `Building ${target} extension`;
    this.log(`$ ${description}\n`);
    this.setStatus(description, true);

    buildExtensionVsix(repoRoot, target, (text) => this.log(text))
      .then((vsixPath) => installVsix(vsixPath, (text) => this.log(text)))
      .catch((error) => {
        this.log(`\nError: ${error.message || error}`);
        vscode.window.showErrorMessage(String(error.message || error));
      })
      .finally(() => {
        this.setStatus("Idle", false);
      });
  }

  /**
   * Builds tools/api/ and deploys it to the shared Cloudflare Pages project.
   */
  runDeploySystemFiles() {
    if (this.running) {
      vscode.window.showWarningMessage("Another task is already running. Wait for it to finish.");
      return;
    }
    const repoRoot = findRepoRoot(workspaceFolderPaths());
    if (!repoRoot) {
      vscode.window.showErrorMessage(
        "Open the Availabooks monorepo (containing tools/api/) to use Availabooks Developer Tools.",
      );
      return;
    }

    const description = "Deploying system files to Cloudflare Pages";
    this.log(`$ ${description}\n`);
    this.setStatus(description, true);

    deploySystemFiles(repoRoot, (text) => this.log(text))
      .catch((error) => {
        this.log(`\nError: ${error.message || error}`);
        vscode.window.showErrorMessage(String(error.message || error));
      })
      .finally(() => {
        this.setStatus("Idle", false);
      });
  }
}

/**
 * Builds the webview document shell. The UI itself is mounted by panel.js (VanJS).
 * @param {vscode.Webview} webview
 * @param {vscode.Uri} extensionUri
 */
function getHtml(webview, extensionUri) {
  const picoUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "pico.min.css"));
  const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "panel.css"));
  const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "panel.js"));
  const nonce = getNonce();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource};" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Availabooks Developer Tools</title>
  <style>
    html, body {
      height: 100%;
      margin: 0;
      background: var(--vscode-sideBar-background, transparent);
      color: var(--vscode-foreground);
    }
    #boot-loading {
      position: fixed;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      font-family: var(--vscode-font-family, sans-serif);
      font-size: var(--vscode-font-size, 13px);
      color: var(--vscode-descriptionForeground, var(--vscode-foreground));
    }
  </style>
</head>
<body>
  <div id="boot-loading" role="status" aria-live="polite">
    <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-dasharray="40 20">
        <animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.8s" repeatCount="indefinite" />
      </circle>
    </svg>
    <span>Loading…</span>
  </div>
  <link rel="stylesheet" href="${picoUri}" media="not all" data-app-css />
  <link rel="stylesheet" href="${cssUri}" media="not all" data-app-css />
  <script type="module" nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
}

/**
 * Random nonce for the webview Content-Security-Policy.
 */
function getNonce() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let text = "";
  for (let i = 0; i < 32; i += 1) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}

/**
 * Configures a webview and attaches it to the shared controller.
 * @param {vscode.Webview} webview
 * @param {vscode.ExtensionContext} context
 * @param {DeveloperToolsController} controller
 */
function setupWebview(webview, context, controller) {
  webview.options = {
    enableScripts: true,
    localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "media")],
  };
  webview.html = getHtml(webview, context.extensionUri);
  controller.attach(webview);
}

/**
 * Keeps the view's native progress visible until the webview UI has mounted.
 * @param {vscode.Webview} webview
 * @param {vscode.CancellationToken} token
 */
function waitForRendered(webview, token) {
  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      subscription.dispose();
      cancelSub.dispose();
      resolve();
    };
    const subscription = webview.onDidReceiveMessage((message) => {
      if (message && message.type === "rendered") {
        finish();
      }
    });
    const cancelSub = token.onCancellationRequested(finish);
    const timer = setTimeout(finish, 8000);
  });
}

/**
 * Sidebar webview for the Availabooks Dev activity bar.
 */
class DeveloperToolsViewProvider {
  /**
   * @param {vscode.ExtensionContext} context
   * @param {DeveloperToolsController} controller
   */
  constructor(context, controller) {
    this.context = context;
    this.controller = controller;
  }

  /**
   * @param {vscode.WebviewView} webviewView
   * @param {vscode.WebviewViewResolveContext} _context
   * @param {vscode.CancellationToken} token
   */
  resolveWebviewView(webviewView, _context, token) {
    const webview = webviewView.webview;
    setupWebview(webview, this.context, this.controller);
    webviewView.onDidDispose(() => {
      this.controller.detach(webview);
    });
    return waitForRendered(webview, token);
  }
}

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
  outputChannel = vscode.window.createOutputChannel("Availabooks Developer Tools");
  context.subscriptions.push(outputChannel);

  const controller = new DeveloperToolsController(context);
  const provider = new DeveloperToolsViewProvider(context, controller);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("developerTools.menu", provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("developerTools.buildDeveloperExtension", () => runBuildCommand("developer")),
    vscode.commands.registerCommand("developerTools.buildAuthorExtension", () => runBuildCommand("author")),
    vscode.commands.registerCommand("developerTools.deploySystemFiles", () => runDeploySystemFilesCommand()),
  );
}

/**
 * Disposes extension resources. VS Code already tears down subscriptions.
 */
function deactivate() {}

module.exports = { activate, deactivate };
