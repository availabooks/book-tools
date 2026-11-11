const vscode = require("vscode");
const path = require("path");

const { findRepoRoot } = require("./repo");
const { buildExtensionVsix, extensionId } = require("./build");
const { deploySystemFiles } = require("./systemDeploy");
const { deployConversationsSite } = require("./conversationsDeploy");
const { promoteDevToStable } = require("./systemFilesPromote");
const { startAppServer, publishApp } = require("./appTools");
const {
  SLUG_PATTERN,
  listAuthorizedBooks,
  authorizeBook,
  revokeBook,
  refreshCatalogDetails,
  discoverBookCandidates,
} = require("./bookAllowlist");
const sharedOutput = require("./outputChannel");

/**
 * Appends a line to the shared output channel.
 * @param {string} text
 */
function log(text) {
  sharedOutput.log(text);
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
      "Open the Availabooks monorepo (containing tools/system-files/) to use Availabooks Developer Tools.",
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
  sharedOutput.show();
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, async () => {
    try {
      await task();
    } catch (error) {
      log(`\nError: ${error.message || error}`);
      vscode.window.showErrorMessage(String(error.message || error));
    } finally {
      log(`Done. Tool ended execution at ${new Date().toLocaleString()}.`);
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
  try {
    await vscode.commands.executeCommand("workbench.extensions.installExtension", vscode.Uri.file(vsixPath));
  } catch (error) {
    const message = String(error.message || error);
    if (!/restart|reload/i.test(message)) {
      throw error;
    }
    runLog(`VS Code needs a reload before it can install this build: ${message}`);
    runLog(`After reloading, run "Extensions: Install from VSIX…" on ${vsixPath}, or run the build again.`);
    const RELOAD = "Reload Window";
    vscode.window
      .showWarningMessage(
        `VS Code needs a reload before installing. Afterwards, install ${path.basename(vsixPath)} with "Extensions: Install from VSIX…" or rebuild.`,
        RELOAD,
      )
      .then((choice) => {
        if (choice === RELOAD) {
          vscode.commands.executeCommand("workbench.action.reloadWindow");
        }
      });
    return;
  }
  runLog("Installed. Reload the window if the extension was already active.");
}

/**
 * Uninstalls an extension by ID so the next install starts clean. Skips
 * quietly when it isn't installed (e.g. the first build on a machine).
 * @param {string} id - "publisher.name"
 * @param {(text: string) => void} runLog
 */
async function uninstallExtension(id, runLog) {
  runLog(`Uninstalling ${id}`);
  try {
    await vscode.commands.executeCommand("workbench.extensions.uninstallExtension", id);
  } catch (error) {
    if (!/not installed|not found/i.test(String(error.message || error))) {
      throw error;
    }
    runLog(`${id} is not installed, skipping.`);
  }
}

/**
 * Installs a freshly built .vsix. Author and Blogger Tools are uninstalled
 * first; Developer Tools is installed over itself, since uninstalling the
 * running extension would cut off this flow.
 * @param {string} repoRoot
 * @param {'developer'|'author'|'blogger'} target
 * @param {string} vsixPath
 * @param {(text: string) => void} runLog
 */
async function reinstallBuiltExtension(repoRoot, target, vsixPath, runLog) {
  if (target !== "developer") {
    await uninstallExtension(extensionId(repoRoot, target), runLog);
  }
  await installVsix(vsixPath, runLog);
}

/**
 * Shared flow behind all "Build .vsix" Command Palette commands.
 * @param {'developer'|'author'|'blogger'} target
 */
async function runBuildCommand(target) {
  await withRepoRoot(async (repoRoot) => {
    await runWithProgress(`Building ${target} extension…`, async () => {
      const vsixPath = await buildExtensionVsix(repoRoot, target, log);
      await reinstallBuiltExtension(repoRoot, target, vsixPath, log);
    });
  });
}

/**
 * Command Palette flow for deploying tools/system-files/ to Cloudflare
 * Pages: every deploy publishes both dev/ and stable/ as they currently sit
 * on disk (a Pages deploy is always a full snapshot of the directory).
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
 * Command Palette flow for building and deploying the conversation practice
 * site (conversations/) to its Cloudflare Pages project.
 */
async function runDeployConversationsCommand() {
  await withRepoRoot(async (repoRoot) => {
    await runWithProgress("Deploying the conversations site…", async () => {
      log(`$ deploy conversations site (in ${repoRoot})\n`);
      await deployConversationsSite(repoRoot, log);
      log("\nDone.");
    });
  });
}

/**
 * Command Palette flow for starting the app/ Worker's local dev server in a
 * dedicated terminal. Opening a terminal is immediate — unlike the other
 * commands, there's no finite task to await or log progress for.
 */
async function runStartAppServerCommand() {
  await withRepoRoot(async (repoRoot) => {
    startAppServer(repoRoot);
  });
}

/**
 * Command Palette flow for publishing the app/ Worker (`npm run deploy`)
 * straight to production at app.availabooks.com.
 */
async function runPublishAppCommand() {
  await withRepoRoot(async (repoRoot) => {
    await runWithProgress("Publishing app…", async () => {
      log(`$ publish app (in ${repoRoot})\n`);
      await publishApp(repoRoot, log);
      log("\nDone.");
    });
  });
}

/**
 * Prompts for a brand-new slug/title pair not already on the allowlist —
 * either picked from a book folder found under books/ (see
 * bookAllowlist.js's discoverBookCandidates) or typed in by hand.
 * @param {string} repoRoot
 * @param {{ slug: string }[]} alreadyAuthorized
 */
async function pickBookToAuthorize(repoRoot, alreadyAuthorized) {
  const authorizedSlugs = new Set(alreadyAuthorized.map((book) => book.slug));
  const candidates = discoverBookCandidates(repoRoot).filter((candidate) => !authorizedSlugs.has(candidate.slug));
  const MANUAL = "Enter a slug manually…";
  const picked = await vscode.window.showQuickPick(
    [...candidates.map((candidate) => ({ label: candidate.title, description: candidate.slug, candidate })), { label: MANUAL }],
    { title: "Authorize which book?" },
  );
  if (!picked) {
    return undefined;
  }
  if (picked.candidate) {
    return picked.candidate;
  }

  const slug = await vscode.window.showInputBox({
    title: "Book slug",
    prompt: "Matches config.json's appSlug — becomes availabooks.com/<slug>/",
    placeHolder: "e.g. interpretation",
    ignoreFocusOut: true,
    validateInput: (value) => (SLUG_PATTERN.test(value.trim()) ? undefined : "Use only lowercase letters, digits, and hyphens (not leading/trailing)."),
  });
  if (!slug) {
    return undefined;
  }
  const title = await vscode.window.showInputBox({
    title: "Book title",
    prompt: "Shown on the availabooks.com landing page",
    placeHolder: "e.g. Interpreting the American Founding",
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() ? undefined : "Required."),
  });
  if (!title) {
    return undefined;
  }
  return { slug: slug.trim(), title: title.trim() };
}

/**
 * Command Palette flow for managing which book slugs the router (see
 * router/src/worker.js) proxies to production — a QuickPick loop, same
 * shape as the author extension's "Manage publish access" flow: pick "Authorize a
 * book…" to add one, "Refresh catalog details" to re-copy every authorized
 * book's landing-page details from its config.json, or pick an existing
 * entry to revoke it.
 */
async function runManageBookAllowlistCommand() {
  await withRepoRoot(async (repoRoot) => {
    const AUTHORIZE = "$(plus) Authorize a book…";
    const REFRESH = "$(sync) Refresh catalog details from config.json";
    for (;;) {
      let books;
      try {
        books = await listAuthorizedBooks(log);
      } catch (error) {
        vscode.window.showErrorMessage(`Could not read the Cloudflare book allowlist: ${error.message || error}`);
        return;
      }

      const items = [
        { label: AUTHORIZE },
        ...(books.length ? [{ label: REFRESH }] : []),
        ...books.map((book) => ({ label: book.title, description: `availabooks.com/${book.slug}/`, slug: book.slug })),
      ];
      const picked = await vscode.window.showQuickPick(items, {
        title: "Manage Book Access (Cloudflare Router)",
        placeHolder: books.length ? `Authorized: ${books.map((book) => book.slug).join(", ")}` : "No books authorized yet",
      });
      if (!picked) {
        return;
      }

      if (picked.label === AUTHORIZE) {
        const chosen = await pickBookToAuthorize(repoRoot, books);
        if (!chosen) {
          continue;
        }
        await runWithProgress(`Authorizing '${chosen.slug}' on Cloudflare…`, async () => {
          log(`$ authorize book slug '${chosen.slug}'\n`);
          await authorizeBook(chosen, log);
          log(`\nAuthorized. Live at https://availabooks.com/${chosen.slug}/ within about a minute.`);
        });
        continue;
      }

      if (picked.label === REFRESH) {
        await runWithProgress("Refreshing catalog details…", async () => {
          log("$ refresh catalog details\n");
          const refreshed = await refreshCatalogDetails(repoRoot, log);
          log(`\nRefreshed ${refreshed.length ? refreshed.join(", ") : "nothing — no authorized book has a folder under books/"}. The landing page picks this up within about a minute.`);
        });
        continue;
      }

      const confirm = await vscode.window.showWarningMessage(
        `Revoke '${picked.slug}' — availabooks.com/${picked.slug}/ will start returning 404 within about a minute. Continue?`,
        { modal: true },
        "Revoke",
      );
      if (confirm !== "Revoke") {
        continue;
      }
      await runWithProgress(`Revoking '${picked.slug}'…`, async () => {
        log(`$ revoke book slug '${picked.slug}'\n`);
        await revokeBook(picked.slug, log);
        log(`\nRevoked '${picked.slug}'.`);
      });
    }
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
   * Appends a line to the shared "Availabooks Developer Tools" output
   * channel — the same bottom-panel destination command-palette actions log
   * to (see runWithProgress) — so sidebar-triggered actions show their
   * progress there too. The sidebar itself has no log pane of its own.
   * @param {string} text
   */
  log(text) {
    sharedOutput.log(text);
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
   * Runs task exclusively (guarded by this.running), logging start/finish
   * and routing any thrown error to both the shared output channel and an
   * error toast. Shared by every webview-triggered action.
   * @param {string} description
   * @param {() => Promise<void>} task
   */
  runExclusive(description, task) {
    if (this.running) {
      vscode.window.showWarningMessage("Another task is already running. Wait for it to finish.");
      return;
    }
    sharedOutput.show();
    this.log(`$ ${description}\n`);
    this.setStatus(description, true);
    Promise.resolve()
      .then(task)
      .catch((error) => {
        this.log(`\nError: ${error.message || error}`);
        vscode.window.showErrorMessage(String(error.message || error));
      })
      .finally(() => {
        this.log(`Done. Tool ended execution at ${new Date().toLocaleString()}.`);
        this.setStatus("Idle", false);
      });
  }

  /**
   * Rebuilds the webview's snapshot: the resolved tools/system-files/ path, or an error.
   */
  snapshot() {
    const repoRoot = findRepoRoot(workspaceFolderPaths());
    if (!repoRoot) {
      return {
        error: "Open the Availabooks monorepo (containing tools/system-files/) to use Availabooks Developer Tools.",
        info: "",
        running: this.running,
      };
    }
    return {
      error: undefined,
      info: path.join(repoRoot, "tools", "system-files"),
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
      case "promoteToStable":
        this.runPromoteToStable();
        break;
      case "startAppServer":
        this.runStartAppServer();
        break;
      case "publishApp":
        this.runPublishApp();
        break;
      default:
        break;
    }
  }

  /**
   * Packages the developer-tools, author/vscode, or blogger-tools extension into a .vsix.
   * @param {'developer'|'author'|'blogger'} target
   */
  runBuild(target) {
    const repoRoot = findRepoRoot(workspaceFolderPaths());
    if (!repoRoot) {
      vscode.window.showErrorMessage(
        "Open the Availabooks monorepo (containing tools/system-files/) to use Availabooks Developer Tools.",
      );
      return;
    }

    this.runExclusive(`Building ${target} extension`, async () => {
      const vsixPath = await buildExtensionVsix(repoRoot, target, (text) => this.log(text));
      await reinstallBuiltExtension(repoRoot, target, vsixPath, (text) => this.log(text));
    });
  }

  /**
   * Deploys tools/system-files/ (dev/ and stable/, as they currently sit on
   * disk) to the shared Cloudflare Pages project.
   */
  runDeploySystemFiles() {
    const repoRoot = findRepoRoot(workspaceFolderPaths());
    if (!repoRoot) {
      vscode.window.showErrorMessage(
        "Open the Availabooks monorepo (containing tools/system-files/) to use Availabooks Developer Tools.",
      );
      return;
    }

    this.runExclusive("Deploying system files to Cloudflare Pages", () =>
      deploySystemFiles(repoRoot, (text) => this.log(text)));
  }

  /**
   * Copies tools/system-files/dev/ over tools/system-files/stable/ — the
   * explicit "ship verified dev changes to everyone else" action. Doesn't
   * deploy by itself; run "Deploy System Files" afterward to publish the
   * promoted files.
   */
  runPromoteToStable() {
    const repoRoot = findRepoRoot(workspaceFolderPaths());
    if (!repoRoot) {
      vscode.window.showErrorMessage(
        "Open the Availabooks monorepo (containing tools/system-files/) to use Availabooks Developer Tools.",
      );
      return;
    }

    this.runExclusive("Promoting dev to stable", async () => {
      const { fileCount } = promoteDevToStable(repoRoot, (text) => this.log(text));
      this.log(`\nPromoted ${fileCount} file(s) from dev/ to stable/. Review the diff in tools/, then deploy stable.`);
    });
  }

  /**
   * Opens (or reveals) a terminal running the app/ Worker's local dev
   * server. Doesn't go through runExclusive — opening a terminal is
   * immediate, not a task to guard/await.
   */
  runStartAppServer() {
    const repoRoot = findRepoRoot(workspaceFolderPaths());
    if (!repoRoot) {
      vscode.window.showErrorMessage(
        "Open the Availabooks monorepo (containing tools/system-files/) to use Availabooks Developer Tools.",
      );
      return;
    }

    startAppServer(repoRoot);
  }

  /**
   * Publishes the app/ Worker (`npm run deploy`) straight to production.
   */
  runPublishApp() {
    const repoRoot = findRepoRoot(workspaceFolderPaths());
    if (!repoRoot) {
      vscode.window.showErrorMessage(
        "Open the Availabooks monorepo (containing tools/system-files/) to use Availabooks Developer Tools.",
      );
      return;
    }

    this.runExclusive("Publishing app", () => publishApp(repoRoot, (text) => this.log(text)));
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
  sharedOutput.init(context);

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
    vscode.commands.registerCommand("developerTools.buildBloggerExtension", () => runBuildCommand("blogger")),
    vscode.commands.registerCommand("developerTools.deploySystemFiles", () => runDeploySystemFilesCommand()),
    vscode.commands.registerCommand("developerTools.deployConversations", () => runDeployConversationsCommand()),
    vscode.commands.registerCommand("developerTools.promoteToStable", () =>
      withRepoRoot(async (repoRoot) => {
        await runWithProgress("Promoting dev to stable…", async () => {
          log("$ promote system files dev -> stable\n");
          const { fileCount } = promoteDevToStable(repoRoot, log);
          log(`\nPromoted ${fileCount} file(s) from dev/ to stable/. Review the diff in tools/, then deploy stable.`);
        });
      })),
    vscode.commands.registerCommand("developerTools.startAppServer", () => runStartAppServerCommand()),
    vscode.commands.registerCommand("developerTools.publishApp", () => runPublishAppCommand()),
    vscode.commands.registerCommand("developerTools.manageBookAllowlist", () => runManageBookAllowlistCommand()),
  );
}

/**
 * Disposes extension resources. VS Code already tears down subscriptions.
 */
function deactivate() {}

module.exports = { activate, deactivate };
