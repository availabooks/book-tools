const vscode = require("vscode");
const fs = require("fs");
const path = require("path");

const { findBooks, staticOutDirFor, listChapters, listAssessments, readConfig, versionNames } = require("./book");
const { openAssessmentEditor } = require("./assessmentEditor");
const { buildAndDeployPreview, deployPreview } = require("./staticDeploy");
const { buildStaticSite } = require("./staticSite");
const authClient = require("./authClient");

let outputChannel;
let selectedBookPath;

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
 * Whether filePath is a chapter or assessment file of the given book, and if
 * so, which item it is — used to preselect that item in the webview's
 * picker when it's the file currently open in the editor.
 * @param {string} bookDir - Absolute path to a book folder.
 * @param {string} filePath - Absolute path of the file to check.
 */
function activeItemInBook(bookDir, filePath) {
  if (path.dirname(filePath) === path.join(bookDir, "chapters")) {
    const match = /^(.+)\.md$/i.exec(path.basename(filePath));
    if (match) {
      return { kind: "chapter", id: match[1] };
    }
  }
  if (path.dirname(filePath) === path.join(bookDir, "assessments")) {
    return { kind: "assessment", id: path.basename(filePath) };
  }
  return undefined;
}

/**
 * Resolves which book folder a command should act on: the only one found,
 * a remembered prior choice, or a fresh QuickPick when there's more than one.
 */
async function resolveBook() {
  const books = findBooks(workspaceFolderPaths());
  if (books.length === 0) {
    vscode.window.showErrorMessage(
      "Open a book folder (containing config.json) to use Availabooks Author Tools.",
    );
    return undefined;
  }
  if (books.length === 1) {
    selectedBookPath = books[0].path;
    return selectedBookPath;
  }
  if (selectedBookPath && books.some((book) => book.path === selectedBookPath)) {
    return selectedBookPath;
  }
  const picked = await vscode.window.showQuickPick(
    books.map((book) => ({ label: book.label, description: book.path, bookPath: book.path })),
    { title: "Choose a book" },
  );
  if (!picked) {
    return undefined;
  }
  selectedBookPath = picked.bookPath;
  return selectedBookPath;
}

/**
 * Resolves the active book and its config, then runs callback(bookDir, config).
 * No-ops (with an error message already shown) if either is unavailable.
 * @param {(bookDir: string, config: object) => Promise<void>} callback
 */
async function withBookAndConfig(callback) {
  const bookDir = await resolveBook();
  if (!bookDir) {
    return;
  }
  const config = readConfig(bookDir);
  if (!config) {
    vscode.window.showErrorMessage(`Could not read config.json in ${bookDir}.`);
    return;
  }
  await callback(bookDir, config);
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
 * QuickPick over a book's chapters.
 * @param {string} bookDir
 * @param {{ canPickMany: boolean }} options
 */
async function pickChapters(bookDir, { canPickMany }) {
  const chapters = listChapters(bookDir);
  if (chapters.length === 0) {
    vscode.window.showWarningMessage("No chapter .md files found in this book.");
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    chapters.map((chapter) => ({ label: chapter })),
    { canPickMany, title: canPickMany ? "Select chapters" : "Select a chapter" },
  );
  if (!picked) {
    return undefined;
  }
  return canPickMany ? picked.map((item) => item.label) : picked.label;
}

/**
 * QuickPick offering every existing assessment file plus a "new" entry.
 * @param {string} bookDir
 * @returns {Promise<{ action: "cancel" } | { action: "new" } | { action: "open", fileName: string }>}
 */
async function pickOrCreateAssessmentFile(bookDir) {
  const NEW_ITEM = { label: "$(add) New Assignment…" };
  const items = [NEW_ITEM, ...listAssessments(bookDir).map((file) => ({ label: file }))];
  const picked = await vscode.window.showQuickPick(items, { title: "Edit Assignment" });
  if (!picked) {
    return { action: "cancel" };
  }
  if (picked === NEW_ITEM) {
    return { action: "new" };
  }
  return { action: "open", fileName: picked.label };
}

/**
 * Opens a book's built toc.html (see staticOutDirFor) and starts the "Live
 * Server" extension (ritwickdey.liveserver) on it — Live Server serves from
 * the workspace root, so the built site's relative links (chapters, template
 * chrome, book.js) behave the same as they would live.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} [version] - When the book publishes more than one version,
 *   which one to preview (its own dist/<book>/<version>/toc.html). Omit for a
 *   book with zero or one version, whose site is built flat into dist/<book>.
 */
async function openTocWithLiveServer(bookDir, version) {
  const versionDir = version ? path.join(staticOutDirFor(bookDir), version) : staticOutDirFor(bookDir);
  const tocPath = path.join(versionDir, "toc.html");
  if (!fs.existsSync(tocPath)) {
    vscode.window.showWarningMessage(
      `No built preview found at ${tocPath}. Run "Build Local Preview" first.`,
    );
    return;
  }
  if (!vscode.extensions.getExtension("ritwickdey.liveserver")) {
    vscode.window.showErrorMessage(
      'The "Live Server" extension (ritwickdey.liveserver) isn\'t installed. Install it from the Extensions view, then try again.',
    );
    return;
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(tocPath));
  await vscode.window.showTextDocument(doc, { preview: false });
  await vscode.commands.executeCommand("extension.liveServer.goOnline");
}

/**
 * Resolves the book's app-catalog slug from config.json's appSlug, matching
 * staticDeploy.js's own validation so a clear error shows before any network
 * call rather than a confusing 404/403 from the API.
 * @param {object} config - Parsed config.json.
 */
function appSlugFor(config) {
  if (!config.appSlug) {
    throw new Error(
      "config.json is missing 'appSlug' — add the book's Availabooks app-catalog slug (e.g. \"appSlug\": \"js\") first.",
    );
  }
  return config.appSlug;
}

/**
 * Interactive loop for adding/removing a book's publish-access owners.
 * @param {string} bookDir
 * @param {object} config
 */
async function manageBookAccess(bookDir, config) {
  const slug = appSlugFor(config);

  for (;;) {
    outputChannel.show(true);
    log(`$ fetch book access for '${slug}'`);
    const { owners } = await authClient.getBookAccess(slug, log);
    const ownerLabels = owners.map((owner) => owner.label);
    log(`Current owners: ${ownerLabels.length ? ownerLabels.join(", ") : "(none)"}`);

    const ADD = { label: "$(add) Add co-author by email…" };
    const REMOVE = { label: "$(remove) Remove a co-author…" };
    const items = [ADD];
    if (owners.length > 0) {
      items.push(REMOVE);
    }
    const picked = await vscode.window.showQuickPick(items, {
      title: `Manage publish access for '${slug}'`,
      placeHolder: ownerLabels.length ? `Owners: ${ownerLabels.join(", ")}` : "No owners yet",
    });
    if (!picked) {
      return;
    }

    if (picked === ADD) {
      const email = await vscode.window.showInputBox({
        prompt: `Grant publish access to '${slug}' by email`,
        placeHolder: "coauthor@example.com",
        ignoreFocusOut: true,
        validateInput: (value) => (value && value.includes("@") ? null : "Enter a valid email address"),
      });
      if (!email) {
        continue;
      }
      await runWithProgress(`Granting access to ${email}…`, async () => {
        await authClient.addBookOwner(slug, email, log);
        log(`Granted ${email} publish access to '${slug}'.`);
      });
      continue;
    }

    const ownerPick = await vscode.window.showQuickPick(
      owners.map((owner) => ({ label: owner.label, description: owner.id, ownerId: owner.id })),
      { title: "Remove which co-author?" },
    );
    if (!ownerPick) {
      continue;
    }
    await runWithProgress(`Removing ${ownerPick.label}…`, async () => {
      await authClient.removeBookOwner(slug, ownerPick.ownerId, log);
      log(`Removed ${ownerPick.label}'s publish access to '${slug}'.`);
    });
  }
}

/**
 * Actions the webview wizard can run, keyed by the id it sends in a "run"
 * message. Each reuses the same functions the Command Palette commands call.
 */
const WEBVIEW_ACTIONS = {
  deployStaticPreview: {
    description: "Deploying dist/ to Cloudflare Pages",
    run: (bookDir, config, _selection, runLog) => deployPreview(bookDir, config, runLog),
  },
  previewSelected: {
    require: "chapters",
    description: (selection) => `Building chapters ${selection.chapters.join(", ")} into dist/`,
    run: async (bookDir, config, selection, runLog) => {
      const outDir = staticOutDirFor(bookDir);
      await buildStaticSite(bookDir, config, outDir, runLog, selection.chapters);
      runLog(`\nBuilt into ${outDir}`);
    },
  },
};

/**
 * Owns book discovery and webview messaging for the "Availabooks" panel.
 */
class AuthorToolsController {
  /**
   * @param {vscode.ExtensionContext} context
   */
  constructor(context) {
    this.context = context;
    this.webviews = new Set();
    this.webviewListeners = new Map();
    this.selectedBookPath = undefined;
    this.chapterWatcher = undefined;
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
    this.syncActiveEditor();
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
   * Rebuilds the book list and chapter data for the webview.
   */
  snapshot() {
    const books = findBooks(workspaceFolderPaths());
    if (books.length === 0) {
      return {
        error: "Open a book folder (containing config.json) to use Availabooks Author Tools.",
        books: [],
        selectedBookPath: undefined,
        chapters: [],
        assessments: [],
        versions: [],
        info: "",
        running: this.running,
        signedInEmail: authClient.signedInEmail(),
      };
    }

    if (!this.selectedBookPath || !books.some((book) => book.path === this.selectedBookPath)) {
      this.selectedBookPath = books[0].path;
      this.watchBook(this.selectedBookPath);
    }

    const bookDir = this.selectedBookPath;
    const config = readConfig(bookDir);
    const info = config ? "" : "(could not read config.json)";

    return {
      error: undefined,
      books,
      selectedBookPath: bookDir,
      chapters: config ? listChapters(bookDir) : [],
      assessments: config ? listAssessments(bookDir) : [],
      versions: config ? versionNames(config) : [],
      info,
      running: this.running,
      signedInEmail: authClient.signedInEmail(),
    };
  }

  /**
   * Pushes the current snapshot to all webviews.
   */
  pushState() {
    this.broadcast({ type: "state", ...this.snapshot() });
  }

  /**
   * Watches the selected book folder for numbered chapter files.
   * @param {string | undefined} bookDir
   */
  watchBook(bookDir) {
    if (this.chapterWatcher) {
      this.chapterWatcher.dispose();
      this.chapterWatcher = undefined;
    }
    if (!bookDir) {
      return;
    }
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(path.join(bookDir, "chapters"), "*.md"),
    );
    const refresh = () => this.pushState();
    watcher.onDidCreate(refresh);
    watcher.onDidDelete(refresh);
    this.chapterWatcher = watcher;
    this.context.subscriptions.push(watcher);
  }

  /**
   * Checks the active editor against every known book's chapters and
   * assessments; if it's one of them, switches to that book (if needed) and
   * tells the webview to preselect that item. No-ops if the active file
   * isn't a chapter or assessment file of any open book.
   */
  syncActiveEditor() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      return;
    }
    const filePath = editor.document.uri.fsPath;
    const books = findBooks(workspaceFolderPaths());
    for (const book of books) {
      const item = activeItemInBook(book.path, filePath);
      if (!item) {
        continue;
      }
      if (this.selectedBookPath !== book.path) {
        this.selectedBookPath = book.path;
        this.watchBook(book.path);
        this.pushState();
      }
      this.broadcast({ type: "selectItem", kind: item.kind, id: item.id });
      return;
    }
  }

  /**
   * Handles a message from the webview.
   * @param {{ type: string, bookPath?: string, action?: string, chapters?: string[], assessments?: string[] }} message
   */
  handleMessage(message) {
    switch (message.type) {
      case "ready":
        this.pushState();
        break;
      case "selectBook":
        this.selectedBookPath = message.bookPath;
        this.watchBook(this.selectedBookPath);
        this.pushState();
        break;
      case "run":
        this.runAction(message.action, {
          chapters: message.chapters || [],
          assessments: message.assessments || [],
        });
        break;
      case "editAssessment":
        this.handleEditAssessment();
        break;
      case "openChapterFile":
        this.handleOpenChapterFile(message.fileName);
        break;
      case "addChapter":
        this.handleAddChapter();
        break;
      case "openTocLiveServer":
        this.handleOpenTocLiveServer(message.version);
        break;
      case "signIn":
        this.handleSignIn();
        break;
      case "signOut":
        this.handleSignOut();
        break;
      case "manageBookAccess":
        this.handleManageBookAccess();
        break;
      default:
        break;
    }
  }

  /**
   * Signs in via authClient and refreshes every webview's status.
   */
  async handleSignIn() {
    try {
      await authClient.signIn((text) => this.log(text));
      this.pushState();
    } catch (error) {
      vscode.window.showErrorMessage(String(error.message || error));
    }
  }

  /**
   * Clears the stored session and refreshes every webview's status.
   */
  async handleSignOut() {
    await authClient.signOut();
    this.pushState();
  }

  /**
   * Opens the add/remove co-author flow for the selected book.
   */
  async handleManageBookAccess() {
    const bookDir = this.selectedBookPath;
    if (!bookDir) {
      vscode.window.showWarningMessage("Choose a book folder first.");
      return;
    }
    const config = readConfig(bookDir);
    if (!config) {
      vscode.window.showErrorMessage(`Could not read config.json in ${bookDir}.`);
      return;
    }
    try {
      await manageBookAccess(bookDir, config);
    } catch (error) {
      vscode.window.showErrorMessage(String(error.message || error));
    }
  }

  /**
   * Opens the active book's built (dist/) table of contents with Live Server.
   * @param {string} [version] - Which version to preview, when the book
   *   publishes more than one — see openTocWithLiveServer.
   */
  handleOpenTocLiveServer(version) {
    const bookDir = this.selectedBookPath;
    if (!bookDir) {
      vscode.window.showWarningMessage("Choose a book folder first.");
      return;
    }
    openTocWithLiveServer(bookDir, version);
  }

  /**
   * Resolves the active book, then opens the assignment editor for a picked
   * (or brand-new) assessment file.
   */
  async handleEditAssessment() {
    const bookDir = this.selectedBookPath;
    if (!bookDir) {
      vscode.window.showWarningMessage("Choose a book folder first.");
      return;
    }
    const config = readConfig(bookDir);
    if (!config) {
      vscode.window.showErrorMessage(`Could not read config.json in ${bookDir}.`);
      return;
    }
    const choice = await pickOrCreateAssessmentFile(bookDir);
    if (choice.action === "cancel") {
      return;
    }
    openAssessmentEditor(
      this.context,
      bookDir,
      config,
      choice.action === "open" ? choice.fileName : undefined,
    );
  }

  /**
   * Opens one of the active book's chapter markdown files for editing.
   * @param {string} fileName - Chapter file name, e.g. "01-welcome.md".
   */
  async handleOpenChapterFile(fileName) {
    const bookDir = this.selectedBookPath;
    if (!bookDir) {
      vscode.window.showWarningMessage("Choose a book folder first.");
      return;
    }
    const filePath = path.join(bookDir, "chapters", fileName);
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
      await vscode.window.showTextDocument(doc, { preview: false });
    } catch (error) {
      vscode.window.showErrorMessage(`Could not open ${filePath}: ${error.message || error}`);
    }
  }

  /**
   * Prompts for a new chapter file name, creates it (with a placeholder
   * heading) in the active book's chapters/ folder, and opens it for editing.
   */
  async handleAddChapter() {
    const bookDir = this.selectedBookPath;
    if (!bookDir) {
      vscode.window.showWarningMessage("Choose a book folder first.");
      return;
    }
    const existing = new Set(listChapters(bookDir));
    const name = await vscode.window.showInputBox({
      title: "New chapter file name",
      prompt: "File name for the new chapter, without the .md extension",
      placeHolder: "e.g. 10-new-topic",
      ignoreFocusOut: true,
      validateInput: (value) => {
        const trimmed = (value || "").trim();
        if (!trimmed) {
          return "Enter a file name.";
        }
        if (!/^[a-zA-Z0-9._-]+$/.test(trimmed)) {
          return "Use only letters, numbers, dots, hyphens, and underscores.";
        }
        if (existing.has(trimmed)) {
          return "A chapter with that name already exists.";
        }
        return null;
      },
    });
    if (!name) {
      return;
    }
    const chaptersDir = path.join(bookDir, "chapters");
    const filePath = path.join(chaptersDir, `${name.trim()}.md`);
    fs.mkdirSync(chaptersDir, { recursive: true });
    fs.writeFileSync(filePath, "# New Chapter\n\n", "utf8");
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
    await vscode.window.showTextDocument(doc, { preview: false });
  }

  /**
   * Validates selection and runs the matching webview action.
   * @param {string} actionName
   * @param {{ chapters: string[], assessments: string[] }} selection
   */
  runAction(actionName, selection) {
    const action = WEBVIEW_ACTIONS[actionName];
    if (!action) {
      vscode.window.showErrorMessage(`Unknown action: ${actionName}`);
      return;
    }
    if (this.running) {
      vscode.window.showWarningMessage("Another tool is already running. Wait for it to finish.");
      return;
    }
    const bookDir = this.selectedBookPath;
    if (!bookDir) {
      vscode.window.showWarningMessage("Choose a book folder first.");
      return;
    }
    const config = readConfig(bookDir);
    if (!config) {
      vscode.window.showErrorMessage(`Could not read config.json in ${bookDir}.`);
      return;
    }
    if (action.require === "one-chapter" && selection.chapters.length !== 1) {
      vscode.window.showWarningMessage("Select exactly one chapter.");
      return;
    }
    if (action.require === "chapters" && selection.chapters.length === 0) {
      vscode.window.showWarningMessage("Select one or more chapters.");
      return;
    }
    if (action.require === "assessments" && selection.assessments.length === 0) {
      vscode.window.showWarningMessage("Select one or more assessment files.");
      return;
    }

    const description = typeof action.description === "function" ? action.description(selection) : action.description;
    this.log(`$ ${description}\n`);
    this.setStatus(description, true);

    Promise.resolve()
      .then(() => action.run(bookDir, config, selection, (text) => this.log(text)))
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
  <title>Availabooks Author Tools</title>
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
 * @param {AuthorToolsController} controller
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
 * Sidebar webview for the Availabooks activity bar.
 */
class AuthorToolsViewProvider {
  /**
   * @param {vscode.ExtensionContext} context
   * @param {AuthorToolsController} controller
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
  outputChannel = vscode.window.createOutputChannel("Availabooks Author Tools");
  context.subscriptions.push(outputChannel);
  authClient.init(context);

  const controller = new AuthorToolsController(context);
  const provider = new AuthorToolsViewProvider(context, controller);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("authorTools.menu", provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.onDidChangeActiveTextEditor(() => controller.syncActiveEditor()),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("authorTools.deployStaticPreview", () =>
      withBookAndConfig((bookDir, config) =>
        runWithProgress("Building & deploying static preview…", async () => {
          log(`$ deploy static preview (in ${bookDir})\n`);
          await buildAndDeployPreview(bookDir, config, log);
          log("\nDone.");
        }),
      ),
    ),

    vscode.commands.registerCommand("authorTools.previewSelected", () =>
      withBookAndConfig(async (bookDir, config) => {
        const chapters = await pickChapters(bookDir, { canPickMany: true });
        if (!chapters || chapters.length === 0) {
          return;
        }
        await runWithProgress(`Building chapters ${chapters.join(", ")}…`, async () => {
          log(`$ build ${chapters.join(" ")} (in ${bookDir})\n`);
          const outDir = staticOutDirFor(bookDir);
          await buildStaticSite(bookDir, config, outDir, log, chapters);
          log(`\nBuilt into ${outDir}`);
        });
      }),
    ),

    vscode.commands.registerCommand("authorTools.editAssessment", () =>
      withBookAndConfig(async (bookDir, config) => {
        const choice = await pickOrCreateAssessmentFile(bookDir);
        if (choice.action === "cancel") {
          return;
        }
        openAssessmentEditor(
          context,
          bookDir,
          config,
          choice.action === "open" ? choice.fileName : undefined,
        );
      }),
    ),

    vscode.commands.registerCommand("authorTools.openTocWithLiveServer", () =>
      withBookAndConfig(async (bookDir, config) => {
        const names = versionNames(config);
        if (names.length <= 1) {
          return openTocWithLiveServer(bookDir);
        }
        const picked = await vscode.window.showQuickPick(names, { title: "Preview which version?" });
        if (!picked) {
          return;
        }
        return openTocWithLiveServer(bookDir, picked);
      }),
    ),

    vscode.commands.registerCommand("authorTools.signIn", async () => {
      try {
        const email = await authClient.signIn(log);
        vscode.window.showInformationMessage(`Signed in as ${email}.`);
      } catch (error) {
        vscode.window.showErrorMessage(String(error.message || error));
      }
    }),

    vscode.commands.registerCommand("authorTools.signOut", async () => {
      await authClient.signOut();
      vscode.window.showInformationMessage("Signed out of Availabooks.");
    }),

    vscode.commands.registerCommand("authorTools.manageBookAccess", () =>
      withBookAndConfig((bookDir, config) => manageBookAccess(bookDir, config)),
    ),
  );
}

/**
 * Disposes extension resources. VS Code already tears down subscriptions.
 */
function deactivate() {}

module.exports = { activate, deactivate };
