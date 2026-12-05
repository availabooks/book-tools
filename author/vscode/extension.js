const vscode = require("vscode");
const fs = require("fs");
const path = require("path");

const { findBooks, manuscriptOutDirFor, draftOutDirForBranch, listChapters, orderChapters, getChapterOrder, setChapterOrder, listAssessments, listAssessmentsWithTitles, listImages, addImageToBook, readConfig, versionNames } = require("availabooks-author-core/book");
const { listAiPrompts, PROMPTS_DIR } = require("./aiPrompts");
const { openAssessmentEditor } = require("./assessmentEditor");
const { ChapterEditorProvider, CHAPTER_EDITOR_VIEW_TYPE } = require("./chapterEditor");
const { openBookInfoEditor } = require("./bookInfoEditor");
const { openAudioManager, closeAudioManagers } = require("./audioManager");
const audioHost = require("availabooks-author-core/audioHost");
const { deployPreview, deployInterviews, stagePreview } = require("./staticDeploy");
const { shareBeforePublish } = require("./publishFlow");
const {
  PUBLIC_SITE_ORIGIN: NARRATION_SITE_ORIGIN,
  fetchSiteChapters,
  generateChapterAudio: runNarration,
} = require("availabooks-author-core/narration");
const { pickNarrationVoices } = require("./narrationVoices");
const { buildStaticSite } = require("availabooks-author-core/staticSite");
const { buildBranch } = require("availabooks-author-core/preview");
const {
  scaffoldBook,
  writeBookStub,
  slugFromTitle,
  SLUG_PATTERN,
  AVAILABOOKS_ORG,
  resolveCloneUrl,
  repoFolderNameFor,
  writeAgentInstructions,
} = require("availabooks-author-core/bookScaffold");
const { signedInGitHubUser, repoExists, createOrgRepo, inviteCollaborator, githubRepoFor } = require("availabooks-author-core/github");
const authClient = require("./authClient");
const sharedOutput = require("./outputChannel");
const {
  isGitRepo,
  cloneRepo,
  MANUSCRIPT_BRANCH,
  draftBranchNameFor,
  ensureOnOwnDraftBranch,
  initializeManuscriptBranch,
  initializeNewRepo,
  listRemoteDraftBranches,
  discardDraft,
  saveDraftToCloud,
  mergeDraftToManuscript,
} = require("availabooks-author-core/git");

let selectedBookPath;
let extensionContext;
/** Set in activate(): moves the sidebar to a book chosen from a command's book picker. */
let selectedBookListener;

// GitHub's own username rule: alphanumerics and single inner hyphens, at
// most 39 characters.
const GITHUB_USERNAME_PATTERN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;

// workspaceState (not globalState) since a remembered path is only valid for
// the workspace it was found in.
const SELECTED_BOOK_KEY = "authorTools.selectedBookPath";

/**
 * Remembers bookPath as the module-level (command-palette) selection and
 * persists it so it survives an extension/window reload.
 * @param {string | undefined} bookPath
 */
function rememberSelectedBookPath(bookPath) {
  selectedBookPath = bookPath;
  extensionContext.workspaceState.update(SELECTED_BOOK_KEY, bookPath);
}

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
 * The sole open workspace folder, when it's an already-cloned git repo that
 * isn't a book yet (no config.json) — the one case "Initialize New Book"
 * applies to. Undefined for anything else (no folder open, more than one
 * open, a non-git folder, or a folder that's already a book).
 */
function initCandidateFolder() {
  const folders = workspaceFolderPaths();
  if (folders.length !== 1) {
    return undefined;
  }
  const [folder] = folders;
  if (!isGitRepo(folder) || fs.existsSync(path.join(folder, "config.json"))) {
    return undefined;
  }
  return folder;
}

/**
 * Whether filePath is a chapter or assessment file of the given book — used
 * to auto-switch the panel's selected book to match the active editor.
 * @param {string} bookDir - Absolute path to a book folder.
 * @param {string} filePath - Absolute path of the file to check.
 */
function fileBelongsToBook(bookDir, filePath) {
  return path.dirname(filePath) === path.join(bookDir, "chapters")
    || path.dirname(filePath) === path.join(bookDir, "assessments");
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
    rememberSelectedBookPath(books[0].path);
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
  rememberSelectedBookPath(picked.bookPath);
  // Show the book chosen here in the sidebar too.
  selectedBookListener?.(picked.bookPath);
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
  await ensureOwnDraftReady(bookDir, log);
  await callback(bookDir, config);
}

/**
 * Shows the output channel and runs task inside a progress notification,
 * reporting any thrown error to both the channel and an error toast.
 * @param {string} title
 * @param {() => Promise<void>} task
 */
function runWithProgress(title, task) {
  sharedOutput.show();
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, async () => {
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
 * The open workspace folder whose "books" subfolder a new book goes into —
 * the only one, or whichever the user picks when several are open.
 * Undefined (after a warning, if no folder is open at all) when there's
 * nowhere to put it or the pick was cancelled.
 * @param {string} title - QuickPick title, e.g. "Add Book".
 */
async function pickBooksParentFolder(title) {
  const folders = workspaceFolderPaths();
  if (folders.length === 0) {
    vscode.window.showWarningMessage(
      "Open a folder first — the new book goes into its \"books\" subfolder.",
    );
    return undefined;
  }
  if (folders.length === 1) {
    return folders[0];
  }
  const picked = await vscode.window.showQuickPick(
    folders.map((folder) => ({ label: path.basename(folder), description: folder, folder })),
    { title, placeHolder: "Add to which open folder's \"books\" subfolder?" },
  );
  return picked ? picked.folder : undefined;
}

/**
 * Ensures a signed-in session with a known first/last name, prompting sign-in
 * (and fetching the account profile) if needed. Returns undefined — after
 * showing a warning — if the author declines sign-in or has no name on file.
 * @param {(text: string) => void} [progressLog]
 */
async function ensureSignedInWithName(progressLog) {
  if (!authClient.signedInEmail()) {
    try {
      await authClient.signIn(progressLog);
    } catch (error) {
      vscode.window.showWarningMessage(String(error.message || error));
      return undefined;
    }
  }
  let name = authClient.signedInName();
  if (!name || !name.firstName || !name.lastName) {
    name = await authClient.getProfile(progressLog);
  }
  if (!name || !name.firstName || !name.lastName) {
    vscode.window.showWarningMessage(
      "Your Availabooks profile has no name on file — add one at availabooks.org, then try again.",
    );
    return undefined;
  }
  return name;
}

/**
 * For a git-backed book: ensures the signed-in author is on her own draft
 * branch (prompting sign-in first if needed) — cheap and idempotent (a
 * no-op once already there), so it's safe to run on every interaction that
 * touches the working tree or git state, not just build/publish. Without
 * this, an author who switched to "manuscript" or another branch herself
 * (e.g. via VS Code's own Source Control view) would stay there until the
 * next build/publish action happened to notice — editing a chapter or
 * assessment file in the meantime would silently edit that other branch.
 *
 * Returns her `{ firstName, lastName }`; `undefined` for a book with no git
 * repo (nothing to do — proceed as before); `null` (after already warning)
 * if sign-in was required but declined — callers that need a signed-in
 * author for what they're about to do should treat that as an abort.
 * @param {string} bookDir
 * @param {(text: string) => void} progressLog
 */
async function ensureOwnDraftReady(bookDir, progressLog) {
  if (!isGitRepo(bookDir)) {
    return undefined;
  }
  const name = await ensureSignedInWithName(progressLog);
  if (!name) {
    return null;
  }
  try {
    await ensureOnOwnDraftBranch(bookDir, name.firstName, name.lastName, progressLog);
  } catch (error) {
    progressLog(`\nCould not switch to your draft branch: ${error.message || error}`);
  }
  return name;
}

/**
 * QuickPick over "Manuscript", the signed-in author's own draft, and every
 * co-author's draft (from listRemoteDraftBranches) — for the Command
 * Palette's build-preview/open-preview commands. For a book with no git repo,
 * skips sign-in and QuickPick entirely and returns MANUSCRIPT_BRANCH (the
 * sole, un-branched output), matching that book's unchanged behavior.
 * @param {string} bookDir
 * @param {(text: string) => void} progressLog
 * @returns {Promise<string | undefined>} A branch name, or undefined if cancelled.
 */
async function pickPreviewTarget(bookDir, progressLog) {
  if (!isGitRepo(bookDir)) {
    return MANUSCRIPT_BRANCH;
  }
  const name = await ensureSignedInWithName(progressLog);
  if (!name) {
    return undefined;
  }
  const ownBranch = draftBranchNameFor(name.firstName, name.lastName);
  const others = (await listRemoteDraftBranches(bookDir, progressLog)).filter((d) => d.branch !== ownBranch);
  const items = [
    { label: "Manuscript", branch: MANUSCRIPT_BRANCH },
    { label: "My Draft", branch: ownBranch },
    ...others.map((d) => ({ label: d.displayName, branch: d.branch })),
  ];
  const picked = await vscode.window.showQuickPick(items, { title: "Preview which branch?" });
  return picked ? picked.branch : undefined;
}

/**
 * Builds the whole book from `target` into the matching output folder and
 * returns that folder — see availabooks-author-core/preview's buildBranch.
 * @param {string} bookDir
 * @param {object} config
 * @param {string} target - MANUSCRIPT_BRANCH or a "draft-*" branch name.
 * @param {{firstName: string, lastName: string} | undefined} authorName - Signed-in author, required when bookDir is git-backed.
 * @param {(text: string) => void} runLog
 * @param {{standalone?: boolean}} [buildOptions] - Passed to buildStaticSite.
 */
async function buildPreviewFor(bookDir, config, target, authorName, runLog, buildOptions) {
  const { outDir } = await buildBranch(bookDir, config, target, authorName, runLog, buildOptions);
  return outDir;
}

/**
 * Stages `target` online as an unlisted preview: the book's GitHub
 * repository builds and deploys it from a stage-* branch (see
 * staticDeploy.stagePreview) — availabooks.org/<slug> is left alone.
 * @param {string} bookDir
 * @param {object} config
 * @param {string} target - MANUSCRIPT_BRANCH or a "draft-*" branch name.
 * @param {{firstName: string, lastName: string} | undefined} authorName - Signed-in author, required when bookDir is git-backed.
 * @param {(text: string) => void} runLog
 */
async function buildAndStagePreview(bookDir, config, target, authorName, runLog) {
  const branch = isGitRepo(bookDir) ? target : MANUSCRIPT_BRANCH;
  const stagedUrl = await stagePreview(bookDir, config, branch, runLog);
  rememberStagedPreview(bookDir, branch, stagedUrl);
  return stagedUrl;
}

// workspaceState key prefix for each book's staged preview URLs — see
// rememberStagedPreview.
const STAGED_PREVIEWS_KEY_PREFIX = "authorTools.stagedPreviews:";

/**
 * Records where `branch` was last staged for this book, so "Generate Chapter
 * Audio" can narrate the staged site before it's published.
 * @param {string} bookDir
 * @param {string} branch
 * @param {string} url - The preview's *.pages.dev URL.
 */
function rememberStagedPreview(bookDir, branch, url) {
  const key = `${STAGED_PREVIEWS_KEY_PREFIX}${bookDir}`;
  const previews = extensionContext.workspaceState.get(key, {});
  previews[branch] = { url, stagedAt: new Date().toISOString() };
  extensionContext.workspaceState.update(key, previews);
}

/**
 * This book's remembered staged previews, manuscript first.
 * @param {string} bookDir
 * @returns {{ branch: string, url: string, stagedAt: string }[]}
 */
function stagedPreviewsFor(bookDir) {
  const previews = extensionContext.workspaceState.get(`${STAGED_PREVIEWS_KEY_PREFIX}${bookDir}`, {});
  return Object.entries(previews)
    .map(([branch, preview]) => ({ branch, ...preview }))
    .sort((a, b) => (b.branch === MANUSCRIPT_BRANCH) - (a.branch === MANUSCRIPT_BRANCH) || b.stagedAt.localeCompare(a.stagedAt));
}

/**
 * The already-built index.html path for `target` (optionally scoped to one
 * "version", when the book declares more than one) — purely a path
 * computation, no git/network work, since building already left the right
 * content on disk.
 * @param {string} bookDir
 * @param {string} target - MANUSCRIPT_BRANCH or a "draft-*" branch name.
 * @param {string} [version]
 */
function previewTocPathFor(bookDir, target, version) {
  const outDir = (!isGitRepo(bookDir) || target === MANUSCRIPT_BRANCH)
    ? manuscriptOutDirFor(bookDir)
    : draftOutDirForBranch(bookDir, target);
  const versionDir = version ? path.join(outDir, version) : outDir;
  return path.join(versionDir, "index.html");
}

/**
 * QuickPick over a book's assessment files plus a "new" entry.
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
 * Opens a built index.html with the "Live Server" extension (ritwickdey.
 * liveserver) — configured (via this workspace's .vscode/settings.json,
 * "liveServer.settings.root": "/local") to serve from local/ rather than the
 * workspace root, so the built site's root-relative links (e.g. /dev/system.js,
 * via the dev/stable junctions that now live under local/) resolve the same
 * way they do in production.
 * @param {string} tocPath - Absolute path to a built index.html (see previewTocPathFor).
 */
async function openTocWithLiveServer(tocPath) {
  if (!fs.existsSync(tocPath)) {
    vscode.window.showWarningMessage(`No built preview found at ${tocPath}. Run "Build Preview" first.`);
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
 * Opens a book's AGENTS.md (its book-wide instructions for AI assistants)
 * in a normal text editor, first writing the starter AGENTS.md/CLAUDE.md
 * (bookScaffold.js's writeAgentInstructions) if the book predates them.
 * @param {string} bookDir
 * @param {object} config - Parsed config.json.
 */
async function openAgentInstructions(bookDir, config) {
  const filePath = path.join(bookDir, "AGENTS.md");
  try {
    writeAgentInstructions(bookDir, config.title || path.basename(bookDir));
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
    await vscode.window.showTextDocument(doc, { preview: false });
  } catch (error) {
    vscode.window.showErrorMessage(`Could not open ${filePath}: ${error.message || error}`);
  }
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
    sharedOutput.show();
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
    // Restores the book the sidebar was last showing, so it doesn't reset to
    // the first-found book on every window reload — validated against the
    // books actually found (see pushState) before ever being trusted.
    this.selectedBookPath = context.workspaceState.get(SELECTED_BOOK_KEY);
    this.chapterWatcher = undefined;
    this.assessmentWatcher = undefined;
    this.running = false;
    // Books whose signed-in-author draft branch has already been ensured
    // this session — avoids re-checking out / re-prompting sign-in on every
    // pushState (e.g. a chapter-folder file-watcher tick). Cleared on sign-out.
    this.gitReadyBooks = new Set();
    // GitHub login gh is signed in as, for the Admin Tools card: undefined
    // until first checked (when that card opens), "" when signed out.
    this.githubUser = undefined;
    // Latest re-recording progress, shown under Manage Chapter Audio's sidebar button
    // (see setAudioProgress), and the source the sidebar's Cancel trips
    // while a run is going.
    this.audioProgress = null;
    this.chapterAudioCancel = undefined;
    this.watchAiPrompts();
  }

  /**
   * Shows re-recording progress under Manage Chapter Audio's sidebar button, and
   * remembers it so a sidebar that's re-opened mid-run catches up.
   * @param {{ active: boolean, percent?: number, message: string, error?: boolean } | null} update
   */
  setAudioProgress(update) {
    this.audioProgress = update;
    this.broadcast({ type: "audioProgress", progress: update });
  }

  /**
   * Looks up whether the selected book's audio is frozen (served from its
   * Pages site) or editable (served from R2), for the Manage Audio card.
   * Sends host: null while checking or when the check fails.
   */
  async refreshAudioHost() {
    const bookDir = this.selectedBookPath;
    const config = bookDir && readConfig(bookDir);
    const send = (host, checkError) =>
      this.broadcast({
        type: "audioHost",
        bookPath: bookDir,
        audioEnabled: Boolean(config && config.audioEnabled),
        host,
        error: checkError || "",
      });
    if (!bookDir || !config) {
      send(null);
      return;
    }
    send(null);
    try {
      const { host } = await audioHost.fetchAudioHosting(audioHost.audioSlugFor(bookDir));
      if (bookDir === this.selectedBookPath) {
        this.audioHost = host;
        send(host);
      }
    } catch (error) {
      if (bookDir === this.selectedBookPath) {
        this.audioHost = undefined;
        send(null, `Couldn't check whether the audio is frozen: ${error.message || error}`);
      }
    }
  }

  /**
   * Watches ai-prompts/ (global, not scoped to the selected book — see
   * watchBook for that per-book counterpart) so adding, editing, or removing
   * a prompt file refreshes every open webview without switching books.
   */
  watchAiPrompts() {
    const refresh = () => this.pushState();
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(PROMPTS_DIR, "*.txt"),
    );
    watcher.onDidCreate(refresh);
    watcher.onDidChange(refresh);
    watcher.onDidDelete(refresh);
    this.context.subscriptions.push(watcher);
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
    if (this.audioProgress) {
      webview.postMessage({ type: "audioProgress", progress: this.audioProgress });
    }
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
   * Appends a line to the shared "Availabooks Author Tools" output channel —
   * the same bottom-panel destination command-palette actions log to (see
   * runWithProgress) — so sidebar-triggered actions show their progress
   * there too. The sidebar itself has no log pane of its own.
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
   * error toast. Shared by every webview-triggered action
   * (build/publish/version control).
   * @param {string} description
   * @param {() => Promise<void>} task
   */
  runExclusive(description, task) {
    if (this.running) {
      vscode.window.showWarningMessage("Another tool is already running. Wait for it to finish.");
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
   * Resolves the selected book's dir/config, showing a warning and returning
   * undefined if there isn't one — shared guard for every handler below.
   */
  requireBookAndConfig() {
    const bookDir = this.selectedBookPath;
    if (!bookDir) {
      vscode.window.showWarningMessage("Choose a book folder first.");
      return undefined;
    }
    const config = readConfig(bookDir);
    if (!config) {
      vscode.window.showErrorMessage(`Could not read config.json in ${bookDir}.`);
      return undefined;
    }
    return { bookDir, config };
  }

  /**
   * Data for the webview: the current book list/selection, its chapters/
   * assessments/versions, whether it's git-backed, and the global (not
   * book-scoped) AI Prompts list read fresh from ai-prompts/ every time.
   * @param {{ path: string, label: string }[]} books
   * @param {string | undefined} bookDir
   */
  snapshot(books, bookDir) {
    if (!bookDir) {
      return {
        error: books.length === 0
          ? "Open a book folder (containing config.json) to use Availabooks Author Tools."
          : undefined,
        initCandidate: books.length === 0 ? initCandidateFolder() : undefined,
        books,
        selectedBookPath: undefined,
        chapters: [],
        assessments: [],
        images: [],
        versions: [],
        gitBacked: false,
        info: "",
        running: this.running,
        signedInEmail: authClient.signedInEmail(),
        superuser: authClient.isSuperuser(),
        githubUser: this.githubUser,
        bookRepo: undefined,
        aiPrompts: listAiPrompts(),
      };
    }

    const config = readConfig(bookDir);
    const info = config ? "" : "(could not read config.json)";

    return {
      error: undefined,
      books,
      selectedBookPath: bookDir,
      chapters: config ? orderChapters(listChapters(bookDir), getChapterOrder(this.context, bookDir)) : [],
      assessments: config ? listAssessmentsWithTitles(bookDir) : [],
      images: config ? listImages(bookDir) : [],
      versions: config ? versionNames(config) : [],
      gitBacked: isGitRepo(bookDir),
      info,
      running: this.running,
      signedInEmail: authClient.signedInEmail(),
      superuser: authClient.isSuperuser(),
      githubUser: this.githubUser,
      bookRepo: githubRepoFor(bookDir),
      aiPrompts: listAiPrompts(),
    };
  }

  /**
   * Recomputes the current book selection (auto-defaulting to the first
   * known book), pushes a fresh snapshot to every webview, and — only when
   * the selection actually changed — kicks off (fire-and-forget) this book's
   * one-time-per-session git setup.
   */
  pushState() {
    const books = findBooks(workspaceFolderPaths());
    const bookDir = books.length > 0
      ? (books.some((book) => book.path === this.selectedBookPath) ? this.selectedBookPath : books[0].path)
      : undefined;
    const changed = bookDir !== this.selectedBookPath;
    this.setSelectedBookPath(bookDir);
    if (changed) {
      this.watchBook(bookDir);
    }
    this.broadcast({ type: "state", ...this.snapshot(books, bookDir) });
    // Drives the `when` clauses that hide the admin commands (package.json).
    vscode.commands.executeCommand("setContext", "availabooks.superuser", authClient.isSuperuser());
    if (changed && bookDir) {
      this.ensureGitSetup(bookDir);
    }
  }

  /**
   * Sets this.selectedBookPath and persists it to workspaceState so it's
   * restored (see constructor) the next time this workspace is opened.
   * @param {string | undefined} bookDir
   */
  setSelectedBookPath(bookDir) {
    this.selectedBookPath = bookDir;
    // Commands run from the palette or a sidebar button (withBookAndConfig)
    // read the module-level selection, so keep it in step with the sidebar.
    rememberSelectedBookPath(bookDir);
  }

  /**
   * Switches the selected book (a no-op if it's already selected) via the
   * same path pushState() uses, so watching and git setup stay consistent
   * regardless of which of the three places a selection can originate from
   * (the webview's book picker, active-editor sync, or auto-default).
   * @param {string | undefined} bookDir
   */
  selectBook(bookDir) {
    if (bookDir === this.selectedBookPath) {
      return;
    }
    this.setSelectedBookPath(bookDir);
    this.pushState();
  }

  /**
   * Shows a native QuickPick over every known book, plus an "Add Book…"
   * entry — the sidebar's book picker button asks for this instead of
   * opening an in-webview dropdown, so it looks and behaves exactly like
   * VS Code's own list pickers (e.g. the Git extension's branch/checkout
   * list) rather than a plain <select>. Never empty (even with zero books
   * known yet), since "Add Book…" is always offered.
   */
  async handlePickBook() {
    const books = findBooks(workspaceFolderPaths());
    const items = [
      ...books.map((book) => ({ label: book.label, description: book.path, bookPath: book.path })),
      { label: "$(plus) Add Book…", addBook: true },
    ];
    const picked = await vscode.window.showQuickPick(items, {
      title: "Choose a book",
      placeHolder: "Select a book to work on, or add a new one",
    });
    if (!picked) {
      return;
    }
    if (picked.addBook) {
      await this.handleAddBook();
      return;
    }
    this.selectBook(picked.bookPath);
  }

  /**
   * One-time (per book per session) sign-in + draft-branch setup for a
   * git-backed book. Fire-and-forget: logs progress/warnings to the webview
   * rather than throwing, since failing to set up git shouldn't block the
   * author from doing anything else (chapter editing, assessments, ...).
   * @param {string} bookDir
   */
  async ensureGitSetup(bookDir) {
    if (!isGitRepo(bookDir) || this.gitReadyBooks.has(bookDir)) {
      return;
    }
    const name = await ensureSignedInWithName((text) => this.log(text));
    if (!name) {
      return;
    }
    this.setStatus("Setting up your editing branch…", true);
    try {
      await ensureOnOwnDraftBranch(bookDir, name.firstName, name.lastName, (text) => this.log(text));
      this.gitReadyBooks.add(bookDir);
    } catch (error) {
      this.log(`\nCould not set up your editing branch: ${error.message || error}`);
    } finally {
      this.setStatus("Idle", false);
      this.pushState();
    }
  }

  /**
   * Watches the selected book folder for chapter and assessment files —
   * both lists (assessments by title, so a title edit needs a refresh too)
   * are otherwise only refreshed on the actions this extension itself
   * takes, missing changes from outside it (a merge, a discard, ...).
   * @param {string | undefined} bookDir
   */
  watchBook(bookDir) {
    if (this.chapterWatcher) {
      this.chapterWatcher.dispose();
      this.chapterWatcher = undefined;
    }
    if (this.assessmentWatcher) {
      this.assessmentWatcher.dispose();
      this.assessmentWatcher = undefined;
    }
    if (!bookDir) {
      return;
    }
    const refresh = () => this.pushState();

    const chapterWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(path.join(bookDir, "chapters"), "*.md"),
    );
    chapterWatcher.onDidCreate(refresh);
    chapterWatcher.onDidDelete(refresh);
    this.chapterWatcher = chapterWatcher;
    this.context.subscriptions.push(chapterWatcher);

    const assessmentWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(path.join(bookDir, "assessments"), "*.json"),
    );
    assessmentWatcher.onDidCreate(refresh);
    assessmentWatcher.onDidChange(refresh);
    assessmentWatcher.onDidDelete(refresh);
    this.assessmentWatcher = assessmentWatcher;
    this.context.subscriptions.push(assessmentWatcher);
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
      if (fileBelongsToBook(book.path, filePath)) {
        this.selectBook(book.path);
        return;
      }
    }
  }

  /**
   * Handles a message from the webview.
   * @param {{ type: string, [key: string]: any }} message
   */
  handleMessage(message) {
    switch (message.type) {
      case "ready":
        this.pushState();
        break;
      case "selectBook":
        this.selectBook(message.bookPath);
        break;
      case "pickBook":
        this.handlePickBook();
        break;
      case "editBookInfo":
        this.handleEditBookInfo();
        break;
      case "editAgentInstructions":
        this.handleEditAgentInstructions();
        break;
      case "editBookNotes":
        this.handleEditBookNotes();
        break;
      case "openChapterFile":
        this.handleOpenChapterFile(message.fileName);
        break;
      case "editChapterVisual":
        this.handleEditChapterVisual(message.fileName);
        break;
      case "addChapter":
        this.handleAddChapter();
        break;
      case "reorderChapters":
        this.handleReorderChapters(message.order);
        break;
      case "openAssignmentFile":
        this.handleOpenAssignmentFile(message.fileName);
        break;
      case "addAssignment":
        this.handleAddAssignment();
        break;
      case "addImage":
        this.handleAddImage();
        break;
      case "openImageFile":
        this.handleOpenImageFile(message.fileName);
        break;
      case "deleteImage":
        this.handleDeleteImage(message.fileName);
        break;
      case "refreshPreviewTargets":
        this.handleRefreshPreviewTargets();
        break;
      case "buildPreview":
        this.handleBuildPreview(message.target);
        break;
      case "openPreview":
        this.handleOpenPreview(message.target, message.version);
        break;
      case "stagePreviewOnline":
        this.handleStagePreviewOnline(message.target);
        break;
      case "publishManuscript":
        this.handlePublishManuscript();
        break;
      case "discardDraft":
        this.handleDiscardDraft();
        break;
      case "saveDraftToCloud":
        this.handleSaveDraftToCloud();
        break;
      case "mergeDraftToManuscript":
        this.handleMergeDraftToManuscript();
        break;
      case "signIn":
        this.handleSignIn();
        break;
      case "signOut":
        this.handleSignOut();
        break;
      case "refreshBookAccess":
        this.handleRefreshBookAccess();
        break;
      case "refreshGitHubStatus":
        this.handleRefreshGitHubStatus();
        break;
      case "adminNewBook":
        this.handleAdminNewBook();
        break;
      case "adminInviteGitHub":
        this.handleAdminInviteGitHub(message.username);
        break;
      case "adminOpenOnGitHub":
        this.handleAdminOpenOnGitHub();
        break;
      case "addBookOwner":
        this.handleAddBookOwner(message.email);
        break;
      case "removeBookOwner":
        this.handleRemoveBookOwner(message.ownerId, message.label);
        break;
      case "initializeBook":
        this.handleInitializeBook();
        break;
      case "freezeAudio":
        vscode.commands.executeCommand("authorTools.freezeAudio");
        break;
      case "unfreezeAudio":
        vscode.commands.executeCommand("authorTools.unfreezeAudio");
        break;
      case "refreshAudioHost":
        this.refreshAudioHost();
        break;
      case "manageChapterAudio":
        vscode.commands.executeCommand("authorTools.manageChapterAudio");
        break;
      case "cancelChapterAudio":
        if (this.chapterAudioCancel) {
          this.chapterAudioCancel.cancel();
        }
        break;
      default:
        break;
    }
  }

  /**
   * Signs in via authClient, switches the selected book (if git-backed) to
   * the signed-in author's own draft branch, and refreshes every webview's
   * status. The branch switch normally happens in ensureGitSetup, but that
   * only runs on a book-selection change — signing in via this button
   * doesn't cause one, so it's called directly here too. Also re-fetches
   * the "Preview and Publish" branch list: "My Draft" only ever appears
   * once signed in (its name comes from the account), so if that task was
   * already open before signing in, it would otherwise keep showing only
   * "Manuscript" until closed and reopened.
   */
  async handleSignIn() {
    try {
      await authClient.signIn((text) => this.log(text));
      if (this.selectedBookPath) {
        await this.ensureGitSetup(this.selectedBookPath);
      }
      this.pushState();
      this.handleRefreshPreviewTargets();
    } catch (error) {
      vscode.window.showErrorMessage(String(error.message || error));
    }
  }

  /**
   * Clears the stored session and refreshes every webview's status. Also
   * forgets which books already had their git setup done, since that was
   * tied to the account that just signed out.
   */
  async handleSignOut() {
    await authClient.signOut();
    this.gitReadyBooks.clear();
    this.pushState();
  }

  /**
   * Fetches the current book-access owner list and broadcasts it for the
   * "Manage Book Access" task — a network call, so this only runs when the
   * webview asks (opening that task), never as part of the routine
   * pushState cycle. Mirrors handleRefreshPreviewTargets.
   */
  async handleRefreshBookAccess() {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    const name = await ensureOwnDraftReady(ctx.bookDir, (text) => this.log(text));
    if (name === null) {
      return;
    }
    try {
      const slug = appSlugFor(ctx.config);
      const { owners } = await authClient.getBookAccess(slug, (text) => this.log(text));
      this.broadcast({ type: "bookAccess", bookPath: ctx.bookDir, owners });
    } catch (error) {
      this.broadcast({ type: "bookAccess", bookPath: ctx.bookDir, owners: [], error: String(error.message || error) });
    }
  }

  /**
   * Scaffolds a brand-new book into the sole open workspace folder — an
   * already-cloned, empty GitHub repo (an admin has created it and added
   * the author as a contributor) with no config.json yet. Prompts for a
   * title and slug, writes config.json + a first chapter (bookScaffold.js),
   * makes the book's first commit/push on both the author's draft branch
   * and "manuscript" (git.js's initializeManuscriptBranch), then registers
   * the book with the Availabooks catalog and grants the signed-in author
   * publish access (authClient.createBook).
   */
  async handleInitializeBook() {
    const folder = initCandidateFolder();
    if (!folder) {
      vscode.window.showWarningMessage(
        "Open the new book's freshly cloned, empty repo folder first.",
      );
      return;
    }
    const details = await this.promptNewBookDetails(folder);
    if (!details) {
      return;
    }
    this.runExclusive(`Initializing '${details.title}'`, () =>
      this.scaffoldAndRegisterBook(folder, details, (text) => this.log(text)),
    );
  }

  /**
   * Ensures sign-in, then prompts for a new book's title. The slug is
   * always the repo's own folder name (matching the GitHub repo name it
   * was cloned from) rather than something typed separately, so there's
   * exactly one name to keep straight for a book. Returns
   * `{ name, email, title, slug }`, or undefined if the folder name isn't a
   * valid slug, or sign-in/the title prompt was cancelled. Shared by
   * handleInitializeBook and handleAddBook's brand-new-repo path.
   * @param {string} folder - The book's folder — its basename is the slug.
   */
  async promptNewBookDetails(folder) {
    const bookSlug = path.basename(folder);
    if (!SLUG_PATTERN.test(bookSlug)) {
      vscode.window.showErrorMessage(
        `This repo's name ('${bookSlug}') isn't a valid book slug — use only lowercase letters, digits, and hyphens (not leading/trailing). Rename the GitHub repo and re-clone.`,
      );
      return undefined;
    }

    const name = await ensureSignedInWithName((text) => this.log(text));
    if (!name) {
      return undefined;
    }
    const email = authClient.signedInEmail();

    const title = await vscode.window.showInputBox({
      title: "Initialize New Book",
      prompt: "Book title",
      placeHolder: "e.g. Personal Productivity with Javascript",
      validateInput: (value) => (value.trim() ? undefined : "Title is required."),
    });
    if (!title) {
      return undefined;
    }

    return { name, email, title: title.trim(), slug: bookSlug };
  }

  /**
   * Scaffolds config.json + a first chapter into `folder` (must not already
   * be a book), makes the book's first commit/push, and registers it with
   * the Availabooks catalog. Takes no lock itself — callers must wrap this
   * in exactly one runExclusive (needed since handleAddBook composes this
   * inside its own larger exclusive task).
   * @param {string} folder
   * @param {{ name: { firstName: string, lastName: string }, email: string, title: string, slug: string }} details
   * @param {(text: string) => void} runLog
   */
  async scaffoldAndRegisterBook(folder, { name, email, title, slug: bookSlug }, runLog) {
    scaffoldBook(folder, {
      title,
      slug: bookSlug,
      authorName: `${name.firstName} ${name.lastName}`,
    });
    await initializeManuscriptBranch(folder, email, name.firstName, name.lastName, runLog);
    await authClient.createBook(bookSlug, title, email, runLog);
    this.log(`\nInitialized '${title}'.`);
    this.setSelectedBookPath(folder);
    this.pushState();
    vscode.window.showInformationMessage(
      `Initialized '${title}'. Use Edit Book Info to add co-authors, then Preview and Publish when ready.`,
    );
  }

  /**
   * Clones a book's repo into an open workspace folder's "books" subfolder
   * (creating it if needed) — the multi-book-workspace equivalent of
   * "Initialize New Book" opening a single freshly cloned repo directly.
   * Works whether the repo is an existing book someone already has access
   * to but hasn't cloned locally (picked up as-is, no prompts), or a
   * brand-new empty repo (scaffolded/registered exactly like Initialize
   * New Book). Safe to re-run with the same name if a previous attempt's
   * title/slug prompt was cancelled after the clone succeeded — it resumes
   * instead of erroring that the folder already exists.
   */
  async handleAddBook() {
    const parentFolder = await pickBooksParentFolder("Add Book");
    if (!parentFolder) {
      return;
    }

    const input = await vscode.window.showInputBox({
      title: "Add Book",
      prompt: "Repo name (assumed to be under the availabooks org), owner/repo, or full clone URL",
      placeHolder: "e.g. french",
      validateInput: (value) => (value.trim() ? undefined : "Required."),
    });
    if (!input) {
      return;
    }
    const trimmed = input.trim();
    const url = resolveCloneUrl(trimmed);
    const folderName = repoFolderNameFor(trimmed);
    if (!folderName || folderName.includes("..") || /[\\/]/.test(folderName)) {
      vscode.window.showErrorMessage(`Could not work out a folder name from '${input}'.`);
      return;
    }

    const booksRoot = path.join(parentFolder, "books");
    const bookDir = path.join(booksRoot, folderName);
    if (fs.existsSync(bookDir) && !isGitRepo(bookDir)) {
      vscode.window.showErrorMessage(
        `'${folderName}' already exists in ${booksRoot} and isn't a git repo — remove it first, or choose a different name.`,
      );
      return;
    }

    this.runExclusive(`Adding '${folderName}'`, async () => {
      const runLog = (text) => this.log(text);
      if (isGitRepo(bookDir)) {
        this.log(`\n${bookDir} is already cloned — resuming.`);
      } else {
        fs.mkdirSync(booksRoot, { recursive: true });
        await cloneRepo(booksRoot, url, folderName, runLog);
        this.log(`\nCloned into ${bookDir}.`);
      }

      if (fs.existsSync(path.join(bookDir, "config.json"))) {
        // config.json existing only means the local scaffold succeeded, not
        // that catalog registration did too (e.g. a prior attempt's git
        // steps all succeeded but the createBook call itself then failed)
        // — so opportunistically (re-)register rather than assuming it's
        // done. Only when already signed in, so simply adding/selecting a
        // book someone else authored never forces a sign-in prompt.
        // "slug_taken" back from an already-registered book (this one, or
        // any other author's) is expected and not an error.
        const config = readConfig(bookDir);
        const email = authClient.signedInEmail();
        if (config && config.appSlug && email) {
          try {
            await authClient.createBook(config.appSlug, config.title || folderName, email, runLog);
            this.log(`Registered '${config.appSlug}' with the Availabooks catalog.`);
          } catch (error) {
            if (String(error.message || error) !== "slug_taken") {
              throw error;
            }
          }
        }
        this.log("Added existing book.");
        this.setSelectedBookPath(bookDir);
        this.pushState();
        return;
      }

      this.log("\nThis is a brand-new, empty repo — enter its title in the prompt at the top of the window.");
      const details = await this.promptNewBookDetails(bookDir);
      if (!details) {
        this.log("Cloned, but not yet initialized — run \"Add Book\" again with the same name to resume.");
        return;
      }
      await this.scaffoldAndRegisterBook(bookDir, details, runLog);
    });
  }

  /**
   * Guard shared by every Admin Tools handler: true for a superuser, else a
   * warning. The card and commands are already hidden from everyone else,
   * so this only catches stale UI (e.g. right after signing out).
   */
  requireSuperuser() {
    if (authClient.isSuperuser()) {
      return true;
    }
    vscode.window.showWarningMessage("Admin Tools are only available to Availabooks superusers.");
    return false;
  }

  /**
   * Re-checks which GitHub account gh is signed in as and pushes it to the
   * Admin Tools card — a subprocess call, so it only runs when that card is
   * opened or after an admin action, never on every pushState.
   */
  async handleRefreshGitHubStatus() {
    this.githubUser = await signedInGitHubUser();
    this.pushState();
  }

  /**
   * Admin Tools' "New Availabook": prompts for the details, then creates
   * github.com/availabooks/<slug>, writes a stub (the title plus one
   * "Coming soon" chapter — bookScaffold.js's writeBookStub) into
   * <workspace>/books/<slug>/, pushes it as the only branch, "manuscript",
   * registers it in the catalog with the author as publish owner, invites
   * the author's GitHub account, and selects the new book.
   */
  async handleAdminNewBook() {
    if (!this.requireSuperuser()) {
      return;
    }
    if (this.running) {
      vscode.window.showWarningMessage("Another tool is already running. Wait for it to finish.");
      return;
    }
    this.githubUser = await signedInGitHubUser();
    this.pushState();
    if (!this.githubUser) {
      vscode.window.showErrorMessage("The GitHub CLI isn't signed in. Run `gh auth login` in a terminal, then try again.");
      return;
    }
    const parentFolder = await pickBooksParentFolder("New Availabook");
    if (!parentFolder) {
      return;
    }
    const booksRoot = path.join(parentFolder, "books");

    const title = await vscode.window.showInputBox({
      title: "New Availabook (1/6)",
      prompt: "Book title — shown on the stub's table of contents",
      placeHolder: "e.g. Personal Productivity with JavaScript",
      ignoreFocusOut: true,
      validateInput: (value) => (value.trim() ? undefined : "Title is required."),
    });
    if (!title) {
      return;
    }
    const slug = await vscode.window.showInputBox({
      title: "New Availabook (2/6)",
      prompt: `Slug — becomes github.com/${AVAILABOOKS_ORG}/<slug>, books/<slug>/, and availabooks.org/<slug>/`,
      value: slugFromTitle(title.trim()),
      ignoreFocusOut: true,
      validateInput: (value) => {
        if (!SLUG_PATTERN.test(value.trim())) {
          return "Use only lowercase letters, digits, and hyphens (not leading/trailing).";
        }
        return fs.existsSync(path.join(booksRoot, value.trim())) ? `books/${value.trim()}/ already exists.` : undefined;
      },
    });
    if (!slug) {
      return;
    }
    const ownName = authClient.signedInName();
    const authorsText = await vscode.window.showInputBox({
      title: "New Availabook (3/6)",
      prompt: "Author name(s) as shown in the book, comma-separated",
      value: ownName && ownName.firstName ? `${ownName.firstName} ${ownName.lastName || ""}`.trim() : "",
      ignoreFocusOut: true,
      validateInput: (value) => (value.split(",").some((name) => name.trim()) ? undefined : "At least one author is required."),
    });
    if (!authorsText) {
      return;
    }
    const ownerEmail = await vscode.window.showInputBox({
      title: "New Availabook (4/6)",
      prompt: "Author's Availabooks email — gets publish access to the book",
      value: authClient.signedInEmail() || "",
      ignoreFocusOut: true,
      validateInput: (value) => (/^\S+@\S+$/.test(value.trim()) ? undefined : "Enter an email address."),
    });
    if (!ownerEmail) {
      return;
    }
    const githubUsername = await vscode.window.showInputBox({
      title: "New Availabook (5/6)",
      prompt: "Author's GitHub username to invite with write access — leave blank to skip",
      placeHolder: "e.g. octocat",
      ignoreFocusOut: true,
      validateInput: (value) => (!value.trim() || GITHUB_USERNAME_PATTERN.test(value.trim().replace(/^@/, "")) ? undefined : "Enter a GitHub username, or leave blank."),
    });
    if (githubUsername === undefined) {
      return;
    }
    const visibility = await vscode.window.showQuickPick(
      [
        { label: "Private", description: "Recommended — most book repos are private", value: "private" },
        { label: "Public", value: "public" },
      ],
      { title: "New Availabook (6/6)", placeHolder: "GitHub repo visibility", ignoreFocusOut: true },
    );
    if (!visibility) {
      return;
    }

    const details = {
      title: title.trim(),
      slug: slug.trim(),
      authors: authorsText.split(",").map((name) => name.trim()).filter(Boolean),
    };
    const repo = `${AVAILABOOKS_ORG}/${details.slug}`;
    if (await repoExists(repo)) {
      vscode.window.showErrorMessage(`github.com/${repo} already exists — choose a different slug.`);
      return;
    }
    const confirm = await vscode.window.showInformationMessage(
      `Create ${visibility.value} repo github.com/${repo} and push a stub of "${details.title}" to it?`,
      { modal: true, detail: `The stub goes in ${path.join(booksRoot, details.slug)} with one chapter that says "Coming soon."` },
      "Create",
    );
    if (confirm !== "Create") {
      return;
    }

    const bookDir = path.join(booksRoot, details.slug);
    const adminEmail = authClient.signedInEmail();
    this.runExclusive(`Creating new Availabook '${details.slug}'`, async () => {
      const runLog = (text) => this.log(text);
      const remoteUrl = await createOrgRepo(details.slug, { description: details.title, visibility: visibility.value }, runLog);
      this.log(`Created https://github.com/${repo}.`);

      writeBookStub(bookDir, details);
      this.log(`Wrote the stub (config.json, chapters/01-coming-soon.md, AGENTS.md and CLAUDE.md) into ${bookDir}.`);
      await initializeNewRepo(bookDir, remoteUrl, adminEmail, runLog);
      this.log("Pushed it as 'manuscript'.");

      try {
        await authClient.createBook(details.slug, details.title, ownerEmail.trim(), runLog);
        this.log(`Registered '${details.slug}' in the catalog, owned by ${ownerEmail.trim()}.`);
      } catch (error) {
        if (String(error.message || error) !== "user_not_found" || ownerEmail.trim() === adminEmail) {
          throw error;
        }
        await authClient.createBook(details.slug, details.title, adminEmail, runLog);
        this.log(`${ownerEmail.trim()} has no Availabooks account yet, so you own '${details.slug}' for now — add them under Manage Access once they sign up.`);
      }

      const login = githubUsername.trim().replace(/^@/, "");
      if (login) {
        await inviteCollaborator(repo, login, runLog);
        this.log(`Invited ${login} to ${repo} (GitHub emails them).`);
      }

      this.log(`\n'${details.title}' is ready. Publish the stub from Preview and Publish, then use Developer Tools → Manage Book Access to list it on availabooks.org.`);
      this.setSelectedBookPath(bookDir);
      this.pushState();
      const OPEN = "Open on GitHub";
      vscode.window
        .showInformationMessage(`Created '${details.title}' at github.com/${repo}.`, OPEN)
        .then((choice) => {
          if (choice === OPEN) {
            vscode.env.openExternal(vscode.Uri.parse(`https://github.com/${repo}`));
          }
        });
    });
  }

  /**
   * Invites a GitHub user to the selected book's repo with write access.
   * @param {string} [username] - From the Admin Tools card; prompted for when omitted (Command Palette).
   */
  async handleAdminInviteGitHub(username) {
    if (!this.requireSuperuser()) {
      return;
    }
    const repo = this.selectedBookPath && githubRepoFor(this.selectedBookPath);
    if (!repo) {
      vscode.window.showWarningMessage("Choose a book that's a clone of a GitHub repo first.");
      return;
    }
    let login = (username || "").trim().replace(/^@/, "");
    if (!login) {
      const typed = await vscode.window.showInputBox({
        title: `Give Author GitHub Access — ${repo}`,
        prompt: "GitHub username to invite with write access",
        placeHolder: "e.g. octocat",
        ignoreFocusOut: true,
        validateInput: (value) => (GITHUB_USERNAME_PATTERN.test(value.trim().replace(/^@/, "")) ? undefined : "Enter a GitHub username."),
      });
      if (!typed) {
        return;
      }
      login = typed.trim().replace(/^@/, "");
    }
    if (!GITHUB_USERNAME_PATTERN.test(login)) {
      vscode.window.showErrorMessage(`'${login}' isn't a valid GitHub username.`);
      return;
    }
    this.runExclusive(`Inviting ${login} to ${repo}`, async () => {
      await inviteCollaborator(repo, login, (text) => this.log(text));
      this.log(`Invited ${login}. GitHub emails them; they have write access once they accept.`);
      vscode.window.showInformationMessage(`Invited ${login} to ${repo}.`);
    });
  }

  /**
   * Opens the selected book's GitHub repo in the browser.
   */
  handleAdminOpenOnGitHub() {
    if (!this.requireSuperuser()) {
      return;
    }
    const repo = this.selectedBookPath && githubRepoFor(this.selectedBookPath);
    if (!repo) {
      vscode.window.showWarningMessage("Choose a book that's a clone of a GitHub repo first.");
      return;
    }
    vscode.env.openExternal(vscode.Uri.parse(`https://github.com/${repo}`));
  }

  /**
   * Grants publish access by email, then refreshes the owner list.
   * @param {string} email
   */
  handleAddBookOwner(email) {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    this.runExclusive(`Granting access to ${email}`, async () => {
      const name = await ensureOwnDraftReady(ctx.bookDir, (text) => this.log(text));
      if (name === null) {
        return;
      }
      const slug = appSlugFor(ctx.config);
      const { owners } = await authClient.addBookOwner(slug, email, (text) => this.log(text));
      this.log(`Granted ${email} publish access to '${slug}'.`);
      this.broadcast({ type: "bookAccess", bookPath: ctx.bookDir, owners });
    });
  }

  /**
   * Revokes publish access, then refreshes the owner list.
   * @param {string} ownerId
   * @param {string} label - Display label, for the log line only.
   */
  handleRemoveBookOwner(ownerId, label) {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    this.runExclusive(`Removing ${label}`, async () => {
      const name = await ensureOwnDraftReady(ctx.bookDir, (text) => this.log(text));
      if (name === null) {
        return;
      }
      const slug = appSlugFor(ctx.config);
      const { owners } = await authClient.removeBookOwner(slug, ownerId, (text) => this.log(text));
      this.log(`Removed ${label}'s publish access to '${slug}'.`);
      this.broadcast({ type: "bookAccess", bookPath: ctx.bookDir, owners });
    });
  }

  /**
   * Fetches the current set of preview targets (manuscript + every draft
   * branch) for the "Preview and Publish" task and broadcasts them — a
   * network call (git fetch), so this only runs when the webview asks
   * (opening that task, or after a save/merge that could add a new branch),
   * never as part of the routine pushState cycle.
   */
  async handleRefreshPreviewTargets() {
    const bookDir = this.selectedBookPath;
    if (!bookDir) {
      return;
    }
    if (!isGitRepo(bookDir)) {
      this.broadcast({ type: "previewTargets", bookPath: bookDir, gitBacked: false, ownDraft: null, otherDrafts: [] });
      return;
    }
    const name = authClient.signedInName();
    try {
      const drafts = await listRemoteDraftBranches(bookDir, (text) => this.log(text));
      const ownBranch = name ? draftBranchNameFor(name.firstName, name.lastName) : undefined;
      const otherDrafts = drafts.filter((d) => d.branch !== ownBranch);
      this.broadcast({
        type: "previewTargets",
        bookPath: bookDir,
        gitBacked: true,
        ownDraft: ownBranch ? { branch: ownBranch, displayName: "My Draft" } : null,
        otherDrafts,
      });
    } catch (error) {
      this.log(`\nCould not refresh draft branches: ${error.message || error}`);
    }
  }

  /**
   * Builds a full preview of the requested target ("manuscript" or a
   * "draft-*" branch) into its matching output folder.
   * @param {string} target
   */
  handleBuildPreview(target) {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    this.runExclusive(`Building a preview of ${target === MANUSCRIPT_BRANCH ? "the manuscript" : target}`, async () => {
      const runLog = (text) => this.log(text);
      const authorName = await ensureOwnDraftReady(ctx.bookDir, runLog);
      if (authorName === null) {
        return;
      }
      await buildPreviewFor(ctx.bookDir, ctx.config, target, authorName, runLog);
    });
  }

  /**
   * Opens the already-built index.html for the requested target/version with
   * Live Server.
   * @param {string} target
   * @param {string} [version]
   */
  handleOpenPreview(target, version) {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    openTocWithLiveServer(previewTocPathFor(ctx.bookDir, target, version));
  }

  /**
   * Builds the requested target ("manuscript" or a "draft-*" branch) and
   * stages it online at a *.pages.dev preview URL, without changing
   * availabooks.org/<slug>.
   * @param {string} target
   */
  handleStagePreviewOnline(target) {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    this.runExclusive(`Staging a preview of ${target === MANUSCRIPT_BRANCH ? "the manuscript" : target} online`, async () => {
      const runLog = (text) => this.log(text);
      const authorName = await ensureOwnDraftReady(ctx.bookDir, runLog);
      if (authorName === null) {
        return;
      }
      await buildAndStagePreview(ctx.bookDir, ctx.config, target, authorName, runLog);
    });
  }

  /**
   * Merges the author's draft into the manuscript (asking how to settle any
   * conflict), then publishes the manuscript to production.
   */
  handlePublishManuscript() {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    this.runExclusive("Publishing the manuscript to production", async () => {
      const runLog = (text) => this.log(text);
      const authorName = await ensureOwnDraftReady(ctx.bookDir, runLog);
      if (authorName === null) {
        return;
      }
      await shareBeforePublish(ctx.bookDir, ctx.config, runLog);
      await deployPreview(ctx.bookDir, ctx.config, runLog);
    });
  }

  /**
   * Discards all uncommitted changes on the signed-in author's own draft
   * branch, after an explicit confirmation (this is destructive/unrecoverable).
   */
  handleDiscardDraft() {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    vscode.window
      .showWarningMessage(
        "Discard all uncommitted changes on your draft? This cannot be undone.",
        { modal: true },
        "Discard",
      )
      .then((choice) => {
        if (choice !== "Discard") {
          return;
        }
        this.runExclusive("Discarding your draft", async () => {
          const runLog = (text) => this.log(text);
          const name = await ensureOwnDraftReady(ctx.bookDir, runLog);
          if (!name) {
            return;
          }
          await discardDraft(ctx.bookDir, runLog);
          this.log("\nDiscarded.");
        });
      });
  }

  /**
   * Commits (if needed) and pushes the signed-in author's draft branch.
   */
  handleSaveDraftToCloud() {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    this.runExclusive("Saving your draft to the cloud", async () => {
      const runLog = (text) => this.log(text);
      const name = await ensureOwnDraftReady(ctx.bookDir, runLog);
      if (!name) {
        return;
      }
      const branch = draftBranchNameFor(name.firstName, name.lastName);
      const committed = await saveDraftToCloud(ctx.bookDir, authClient.signedInEmail(), branch, runLog);
      this.log(committed ? "\nSaved and pushed your draft." : "\nNothing new to save — your draft was already up to date on GitHub.");
      this.handleRefreshPreviewTargets();
    });
  }

  /**
   * Saves the author's draft, then merges it into the manuscript — sharing
   * it with co-authors. On a real conflict, asks the author (in plain
   * language, by chapter name) how to resolve it.
   */
  handleMergeDraftToManuscript() {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    this.runExclusive("Merging your draft into the manuscript", async () => {
      const runLog = (text) => this.log(text);
      const name = await ensureOwnDraftReady(ctx.bookDir, runLog);
      if (!name) {
        return;
      }
      const result = await mergeDraftToManuscript(
        ctx.bookDir,
        authClient.signedInEmail(),
        name.firstName,
        name.lastName,
        ctx.config,
        runLog,
      );
      if (!result.conflict) {
        this.log("\nMerged and pushed to the manuscript.");
        this.handleRefreshPreviewTargets();
        return;
      }

      const fileList = result.files.map((file) => file.label).join(", ");
      this.log(`\nConflicts in: ${fileList}`);
      const choice = await vscode.window.showWarningMessage(
        `Your draft conflicts with the manuscript in: ${fileList}. How should this be resolved?`,
        { modal: true },
        "Accept Text from Draft",
        "Accept Text from Manuscript",
        "Abandon the Merge",
      );
      const pick = choice === "Accept Text from Draft" ? "draft" : choice === "Accept Text from Manuscript" ? "manuscript" : "abort";
      const outcome = await result.resolve(pick);
      this.log(outcome.aborted ? "\nMerge abandoned — nothing changed." : "\nMerged (with your resolution) and pushed to the manuscript.");
      this.handleRefreshPreviewTargets();
    });
  }

  /**
   * Resolves the active book, then opens the assignment editor for a
   * brand-new assessment file — the Edit task's "Assignments" sub-section's
   * "+" button.
   */
  async handleAddAssignment() {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    const name = await ensureOwnDraftReady(ctx.bookDir, (text) => this.log(text));
    if (name === null) {
      return;
    }
    openAssessmentEditor(this.context, ctx.bookDir, ctx.config, undefined, () => this.pushState());
  }

  /**
   * Opens one of the active book's assessment files in the assignment
   * editor — the Edit task's "Assignments" sub-section's row click.
   * @param {string} fileName - Existing assessments/ filename.
   */
  async handleOpenAssignmentFile(fileName) {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    const name = await ensureOwnDraftReady(ctx.bookDir, (text) => this.log(text));
    if (name === null) {
      return;
    }
    openAssessmentEditor(this.context, ctx.bookDir, ctx.config, fileName, () => this.pushState());
  }

  /**
   * Prompts for an image file (native OS file picker) and copies it into the
   * active book's images/ folder -- the Edit task's "Images" sub-section's
   * "+" button. Mirrors handleAddAssignment's draft-branch check, but there's
   * no editor to open afterward: the image just becomes available to insert
   * from a chapter's "Insert Image" popover.
   */
  async handleAddImage() {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    const name = await ensureOwnDraftReady(ctx.bookDir, (text) => this.log(text));
    if (name === null) {
      return;
    }
    const uris = await vscode.window.showOpenDialog({
      title: "Add Image",
      canSelectMany: false,
      filters: { Images: ["png", "jpg", "jpeg", "gif", "webp", "svg"] },
    });
    if (!uris || uris.length === 0) {
      return;
    }
    sharedOutput.show();
    this.log(`\nAdding ${path.basename(uris[0].fsPath)}...`);
    const added = await addImageToBook(ctx.bookDir, uris[0].fsPath, (text) => this.log(text));
    this.log(`Added image ${added}.`);
    this.pushState();
  }

  /**
   * Opens one of the active book's images/ files with VS Code's built-in
   * image preview -- the Edit task's "Images" sub-section's row click.
   * @param {string} fileName - Existing images/ filename.
   */
  async handleOpenImageFile(fileName) {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    const filePath = path.join(ctx.bookDir, "images", fileName);
    try {
      await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(filePath));
    } catch (error) {
      vscode.window.showErrorMessage(`Could not open ${filePath}: ${error.message || error}`);
    }
  }

  /**
   * Deletes one of the active book's images/ files, after an explicit
   * confirmation (this doesn't check whether any chapter still references
   * it -- a deleted image just leaves a broken reference to fix up, same as
   * deleting a chapter file would).
   * @param {string} fileName - Existing images/ filename.
   */
  handleDeleteImage(fileName) {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    vscode.window
      .showWarningMessage(`Delete image "${fileName}"? This cannot be undone.`, { modal: true }, "Delete")
      .then((choice) => {
        if (choice !== "Delete") {
          return;
        }
        this.runExclusive(`Deleting ${fileName}`, async () => {
          const name = await ensureOwnDraftReady(ctx.bookDir, (text) => this.log(text));
          if (name === null) {
            return;
          }
          fs.unlinkSync(path.join(ctx.bookDir, "images", fileName));
          this.log(`\nDeleted ${fileName}.`);
          this.pushState();
        });
      });
  }

  /**
   * Resolves the active book, then opens the book info editor for its
   * config.json (title, authors, versions, ...).
   */
  async handleEditBookInfo() {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    const name = await ensureOwnDraftReady(ctx.bookDir, (text) => this.log(text));
    if (name === null) {
      return;
    }
    openBookInfoEditor(this.context, ctx.bookDir, () => this.pushState());
  }

  /**
   * Resolves the active book, then opens its AGENTS.md (book-wide
   * instructions for AI assistants) in a normal text editor.
   */
  async handleEditAgentInstructions() {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    const name = await ensureOwnDraftReady(ctx.bookDir, (text) => this.log(text));
    if (name === null) {
      return;
    }
    await openAgentInstructions(ctx.bookDir, ctx.config);
  }

  /**
   * Resolves the active book, then opens its notes.txt (the author's private
   * notes, such as the narration voice used) in a normal text editor,
   * creating it empty first if needed. Builds never read notes.txt.
   */
  async handleEditBookNotes() {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    const name = await ensureOwnDraftReady(ctx.bookDir, (text) => this.log(text));
    if (name === null) {
      return;
    }
    const filePath = path.join(ctx.bookDir, "notes.txt");
    try {
      if (!fs.existsSync(filePath)) {
        fs.writeFileSync(filePath, "");
      }
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
      await vscode.window.showTextDocument(doc, { preview: false });
    } catch (error) {
      vscode.window.showErrorMessage(`Could not open ${filePath}: ${error.message || error}`);
    }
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
    const name = await ensureOwnDraftReady(bookDir, (text) => this.log(text));
    if (name === null) {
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
   * Opens the WYSIWYG chapter editor for one of the active book's chapter
   * files. Mirrors handleOpenChapterFile's own draft-branch check -- edits
   * happen on the author's own draft, same as opening the raw file would.
   * @param {string} fileName - Chapter file name, e.g. "01-welcome.md".
   */
  async handleEditChapterVisual(fileName) {
    const ctx = this.requireBookAndConfig();
    if (!ctx) {
      return;
    }
    const name = await ensureOwnDraftReady(ctx.bookDir, (text) => this.log(text));
    if (name === null) {
      return;
    }
    const uri = vscode.Uri.file(path.join(ctx.bookDir, "chapters", fileName));
    await vscode.commands.executeCommand("vscode.openWith", uri, CHAPTER_EDITOR_VIEW_TYPE);
  }

  /**
   * Saves the author's own sidebar display order for the selected book's
   * chapter files (see book.js's orderChapters) -- no files are renamed and
   * config.json is untouched.
   * @param {string[]} order - Chapter bases, in the new display order.
   */
  async handleReorderChapters(order) {
    const bookDir = this.selectedBookPath;
    if (!bookDir || !Array.isArray(order)) {
      return;
    }
    await setChapterOrder(this.context, bookDir, order.filter((base) => typeof base === "string"));
    this.pushState();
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
    const authorName = await ensureOwnDraftReady(bookDir, (text) => this.log(text));
    if (authorName === null) {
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
 * Asks for the book's two narration voices and saves them to config.json's
 * "narration" block, so every chapter and co-author narrates alike.
 * Returns the updated narration settings, or undefined if cancelled.
 * @param {string} bookDir
 * @param {{ headingVoice?: string, bodyVoice?: string, rate?: string }} current
 */
async function chooseNarrationVoices(bookDir, current) {
  const picked = await pickNarrationVoices(current);
  if (!picked) {
    return undefined;
  }
  const narration = { ...picked, rate: current.rate || "+0%" };
  const configPath = path.join(bookDir, "config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.narration = narration;
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf8");
  log(`Saved narration voices to config.json: headings ${narration.headingVoice}, body ${narration.bodyVoice}.`);
  return narration;
}

/**
 * Turns on config.json's audioEnabled for a book that's missing it, then
 * offers to restage — the flag only takes effect when the site is rebuilt,
 * since that's when chapters get their audio ids and #audio-manifest.
 * @param {string} bookDir
 */
async function offerToEnableAudio(bookDir) {
  const ENABLE = "Enable Audio";
  const choice = await vscode.window.showErrorMessage(
    "This book doesn't have audio enabled. Enable it, then stage or publish the book again before generating audio.",
    ENABLE,
  );
  if (choice !== ENABLE) {
    return;
  }
  try {
    const configPath = path.join(bookDir, "config.json");
    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    config.audioEnabled = true;
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf8");
    log("Set \"audioEnabled\": true in config.json.");
  } catch (error) {
    vscode.window.showErrorMessage(`Could not update config.json: ${error.message || error}`);
    return;
  }
  const STAGE = "Stage Preview Online";
  const next = await vscode.window.showInformationMessage(
    "Audio is enabled. Stage the preview (or publish) again so its pages get audio ids, then record them with Manage Chapter Audio.",
    STAGE,
  );
  if (next === STAGE) {
    vscode.commands.executeCommand("authorTools.stagePreviewOnline");
  }
}

/**
 * Asks which deployed site to narrate: the published book, or one of its
 * remembered staged previews (see rememberStagedPreview) — skipped when
 * nothing has been staged. Then, for a book with several versions, which
 * version (each is deployed under its own subfolder; see buildStaticSite).
 * Returns the site's base URL (no trailing slash), or undefined if cancelled.
 * @param {string} bookDir
 * @param {object} config
 * @param {string} siteSlug - config.json's appSlug.
 */
async function pickNarrationSite(bookDir, config, siteSlug) {
  const publishedUrl = `${NARRATION_SITE_ORIGIN}/${siteSlug}`;
  const staged = stagedPreviewsFor(bookDir);
  let baseUrl = publishedUrl;
  if (staged.length > 0) {
    const choice = await vscode.window.showQuickPick(
      [
        { label: "$(globe) Published", description: publishedUrl.replace(/^https:\/\//, ""), url: publishedUrl },
        ...staged.map((preview) => ({
          label: `$(beaker) Staged ${preview.branch === MANUSCRIPT_BRANCH ? "manuscript" : preview.branch}`,
          description: preview.url.replace(/^https:\/\//, ""),
          detail: `Staged ${new Date(preview.stagedAt).toLocaleString()}${preview.branch === MANUSCRIPT_BRANCH ? "" : " · draft: may change before publishing"}`,
          url: preview.url,
        })),
      ],
      { title: "Narrate which site?" },
    );
    if (!choice) {
      return undefined;
    }
    baseUrl = choice.url;
  }

  const names = versionNames(config);
  if (names.length > 1) {
    const version = await vscode.window.showQuickPick(names, { title: "Narrate which version?" });
    if (!version) {
      return undefined;
    }
    baseUrl = `${baseUrl.replace(/\/$/, "")}/${version}`;
  }
  return baseUrl.replace(/\/$/, "");
}

/**
 * The opening both narration commands share: makes sure the book has audio
 * enabled, asks which deployed site to work on, and loads its chapter list.
 * Returns undefined, having already told the author why, when there's
 * nothing to work on.
 * @param {string} bookDir
 * @param {object} config - Parsed config.json.
 * @returns {Promise<{ baseUrl: string, isPublished: boolean, chapters: { href: string, label: string, title: string }[] } | undefined>}
 */
async function pickNarrationTarget(bookDir, config) {
  if (!config.audioEnabled) {
    await offerToEnableAudio(bookDir);
    return undefined;
  }
  let siteSlug;
  try {
    siteSlug = appSlugFor(config);
  } catch (error) {
    vscode.window.showErrorMessage(error.message);
    return undefined;
  }

  const baseUrl = await pickNarrationSite(bookDir, config, siteSlug);
  if (!baseUrl) {
    return undefined;
  }
  const isPublished = baseUrl.startsWith(NARRATION_SITE_ORIGIN);

  let chapters;
  try {
    chapters = await fetchSiteChapters(baseUrl);
  } catch (error) {
    vscode.window.showErrorMessage(
      `${error.message} ${isPublished ? "Has this book been published?" : "Stage the preview again (Preview ▸ Stage Preview Online)."}`,
    );
    return undefined;
  }
  return { baseUrl, isPublished, chapters };
}

/**
 * Runs one narration (see narration.js's generateChapterAudio) with progress
 * in a cancellable notification mirrored under the sidebar's Generate Chapter
 * Audio button, whose Cancel stops the run just like the notification's.
 * Only one run at a time: the sidebar has a single progress bar.
 * @param {AuthorToolsController} controller
 * @param {{
 *   baseUrl: string,
 *   isPublished: boolean,
 *   chapters: { href: string, label: string, title: string }[],
 *   mode: "missing" | "all",
 *   onlyIds?: Set<string>,
 *   narration: { headingVoice: string, bodyVoice: string, rate?: string },
 *   scope: string,
 *   voicesChanged?: boolean,
 * }} options - scope names the run in messages, e.g. "Chapter 3".
 */
async function runNarrationWithProgress(controller, { baseUrl, isPublished, chapters, mode, onlyIds, narration, scope, voicesChanged = false }) {
  if (controller.chapterAudioCancel) {
    vscode.window.showWarningMessage("Audio is already being generated. Wait for it to finish, or cancel it first.");
    return;
  }
  sharedOutput.show();
  const sidebarCancel = new vscode.CancellationTokenSource();
  controller.chapterAudioCancel = sidebarCancel;
  let percent = 0;
  controller.setAudioProgress({ active: true, percent, message: `Narrating ${scope}: starting…` });
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Narrating ${scope}`, cancellable: true },
    async (notificationProgress, notificationToken) => {
      const token = {
        get isCancellationRequested() {
          return notificationToken.isCancellationRequested || sidebarCancel.token.isCancellationRequested;
        },
      };
      let lastMessage = "starting…";
      const progress = {
        report(value) {
          notificationProgress.report(value);
          percent = Math.min(100, percent + (value.increment || 0));
          lastMessage = value.message || lastMessage;
          controller.setAudioProgress({ active: true, percent, message: `Narrating ${scope}: ${lastMessage}` });
        },
      };
      try {
        const what = onlyIds ? `${onlyIds.size} selected clip(s), re-recorded` : mode === "all" ? "every paragraph" : "missing clips only";
        log(`$ generate audio for ${scope} of ${baseUrl} (${what})`);
        log(`Voices — headings/callouts: ${narration.headingVoice}; body: ${narration.bodyVoice}; rate ${narration.rate || "+0%"}.`);
        if (voicesChanged && mode === "missing") {
          log("Note: existing clips keep their old voice — run again with \"Regenerate every paragraph\" to re-voice them.");
        }
        const summary = await runNarration(
          {
            baseUrl,
            chapters,
            mode,
            onlyIds,
            voices: { heading: narration.headingVoice, body: narration.bodyVoice },
            rate: narration.rate || "+0%",
          },
          log,
          progress,
          token,
        );
        if (!summary.cancelled && summary.noAudioIds.length === chapters.length) {
          // Every page predates audioEnabled, so there was nothing to narrate.
          const where = isPublished ? "The published site" : "This staged preview";
          const action = isPublished ? "Publish Manuscript to Web" : "Stage Preview Online";
          const message = `${where} was built before audio was enabled, so its chapters have no audio ids. ${action} again, then record them with Manage Chapter Audio.`;
          log(`\n${message}`);
          controller.setAudioProgress({ active: false, message, error: true });
          vscode.window.showErrorMessage(message, action).then((choice) => {
            if (choice !== action) {
              return;
            }
            if (isPublished) {
              controller.handlePublishManuscript();
            } else {
              vscode.commands.executeCommand("authorTools.stagePreviewOnline");
            }
          });
          return;
        }
        const failedNote = summary.failed.length ? `, ${summary.failed.length} failed (${summary.failed.join(", ")})` : "";
        const noIdsNote = summary.noAudioIds.length
          ? `; ${summary.noAudioIds.join(", ")} had no audio ids (publish or stage again)`
          : "";
        const result = `${summary.cancelled ? "Cancelled: " : ""}${summary.generated} clips generated, ${summary.skipped} skipped${failedNote}${noIdsNote}.`;
        log(`\n${result}`);
        controller.setAudioProgress({
          active: false,
          percent: summary.cancelled ? percent : 100,
          message: `Narration: ${result}`,
          error: summary.failed.length > 0,
        });
        if (summary.generated > 0) {
          log("Clips are served with long-lived caching, so a re-recorded clip may need a hard refresh to be heard.");
        }
        const openUrl = `${baseUrl}/${chapters.length === 1 ? chapters[0].href : ""}`;
        // Not awaited, for the same reason as staticDeploy.js's toasts.
        vscode.window.showInformationMessage(`Narration: ${result}`, "Open in Browser").then((choice) => {
          if (choice === "Open in Browser") {
            vscode.env.openExternal(vscode.Uri.parse(openUrl));
          }
        });
      } catch (error) {
        log(`\nError: ${error.message || error}`);
        controller.setAudioProgress({ active: false, message: String(error.message || error), error: true });
        vscode.window.showErrorMessage(String(error.message || error));
      } finally {
        log(`Done. Tool ended execution at ${new Date().toLocaleString()}.`);
      }
    },
  );
  controller.chapterAudioCancel = undefined;
  sidebarCancel.dispose();
}

/**
 * The book's narration voices, re-read from config.json (a Manage Chapter
 * Audio panel can outlive edits to them), asking for them when unset.
 * Returns undefined if cancelled.
 * @param {string} bookDir
 */
async function narrationVoicesFor(bookDir) {
  const config = JSON.parse(fs.readFileSync(path.join(bookDir, "config.json"), "utf8"));
  const narration = config.narration || {};
  if (narration.headingVoice && narration.bodyVoice) {
    return narration;
  }
  return chooseNarrationVoices(bookDir, narration);
}

/**
 * "Manage Chapter Audio": opens a panel listing one deployed chapter's
 * clips, where the author can play them and delete or re-record the
 * selected ones (see audioManager.js).
 * @param {vscode.ExtensionContext} context
 * @param {string} bookDir
 * @param {object} config - Parsed config.json.
 * @param {AuthorToolsController} controller - Shows regenerate progress in the sidebar.
 */
async function manageChapterAudio(context, bookDir, config, controller) {
  let host;
  try {
    ({ host } = await audioHost.fetchAudioHosting(audioHost.audioSlugFor(bookDir)));
  } catch (error) {
    vscode.window.showErrorMessage(`Couldn't check whether this book's audio is frozen: ${error.message || error}`);
    return;
  }
  if (host === "pages") {
    vscode.window.showWarningMessage("This book's audio is frozen. Unfreeze it (Manage Audio ▸ Unfreeze Audio) to edit its clips.");
    controller.refreshAudioHost();
    return;
  }
  const target = await pickNarrationTarget(bookDir, config);
  if (!target) {
    return;
  }
  const { baseUrl, isPublished, chapters } = target;
  const chapterChoice = await vscode.window.showQuickPick(
    chapters.map((chapter) => ({ label: chapter.title, description: chapter.label, chapter })),
    { title: `Manage audio for which ${isPublished ? "published" : "staged"} chapter?`, matchOnDescription: true },
  );
  if (!chapterChoice) {
    return;
  }
  openAudioManager(context, {
    baseUrl,
    isPublished,
    chapters,
    initialHref: chapterChoice.chapter.href,
    log,
    bookDir,
    regenerate: async (chapter, ids) => {
      let narration;
      try {
        narration = await narrationVoicesFor(bookDir);
      } catch (error) {
        vscode.window.showErrorMessage(String(error.message || error));
        return;
      }
      if (!narration) {
        return;
      }
      await runNarrationWithProgress(controller, {
        baseUrl,
        isPublished,
        chapters: [chapter],
        mode: "all",
        onlyIds: new Set(ids),
        narration,
        scope: `${ids.length} clip${ids.length === 1 ? "" : "s"} of ${chapter.label}`,
      });
    },
  });
}

/**
 * Publishes the shared manuscript the way Publish Manuscript does, for a
 * freeze or unfreeze, which takes effect only once the book is rebuilt.
 * @param {string} bookDir
 * @param {object} config - Parsed config.json.
 */
async function publishForAudio(bookDir, config) {
  const authorName = await ensureOwnDraftReady(bookDir, log);
  if (authorName === null) {
    throw new Error("Publishing was cancelled. The change takes effect the next time the book is published.");
  }
  return deployPreview(bookDir, config, log);
}

/**
 * "Freeze Audio": serves the book's narration in its stable form from the
 * book's own Pages site. Checks first that every clip the published pages use
 * is recorded, then confirms, switches and publishes (see audioHost.js).
 * @param {string} bookDir
 * @param {object} config - Parsed config.json.
 * @param {AuthorToolsController} controller
 */
async function freezeAudio(bookDir, config, controller) {
  if (!config.audioEnabled) {
    vscode.window.showWarningMessage("This book doesn't have audio enabled.");
    return;
  }
  const publish = () => publishForAudio(bookDir, config);
  let check;
  await runWithProgress("Checking the book's audio", async () => {
    log("\n$ check: freeze audio (serve it from the book's Pages site)");
    check = await audioHost.serveFromPages(bookDir, config, { dryRun: true, publish }, log);
  });
  if (!check) {
    return;
  }
  const FREEZE = "Freeze and Publish";
  const choice = await vscode.window.showWarningMessage(
    "Freeze this book's audio?",
    {
      modal: true,
      detail: `Readers will get the audio in its stable form, served from the book's own Pages site. ${check.liveCount} clips (${(check.liveBytes / 1e6).toFixed(1)} MB) are copied into the site and the shared manuscript is published. Clips can't be edited while the audio is frozen; unfreeze it to edit them again.`,
    },
    FREEZE,
  );
  if (choice !== FREEZE) {
    return;
  }
  // An open Manage Chapter Audio panel would let clips be edited while frozen.
  closeAudioManagers(bookDir);
  await runWithProgress("Freezing audio", async () => {
    try {
      const result = await audioHost.serveFromPages(bookDir, config, { publish }, log);
      vscode.window.showInformationMessage(`Audio is frozen: readers load it from the book's Pages site. ${result.url}`);
    } finally {
      controller.refreshAudioHost();
    }
  });
}

/**
 * "Unfreeze Audio": serves the book's narration in its editable form from R2
 * again, so its clips can be re-recorded. First copies back into R2 any clip
 * the published pages use that R2 no longer has, then switches and publishes.
 * @param {string} bookDir
 * @param {object} config - Parsed config.json.
 * @param {AuthorToolsController} controller
 */
async function unfreezeAudio(bookDir, config, controller) {
  const publish = () => publishForAudio(bookDir, config);
  let status;
  await runWithProgress("Checking the book's audio", async () => {
    log("\n$ check: unfreeze audio (serve it from R2)");
    status = await audioHost.audioStatus(bookDir, config, log);
  });
  if (!status) {
    return;
  }
  const toRestore = status.missingFromR2.length - status.missingEverywhere.length;
  const UNFREEZE = "Unfreeze and Publish";
  const choice = await vscode.window.showWarningMessage(
    "Unfreeze this book's audio?",
    {
      modal: true,
      detail: `Readers will get the audio in its editable form, served from R2, so you can re-record and change clips with Manage Chapter Audio. ${toRestore > 0 ? `${toRestore} clips are copied back into R2 from the book's site first. ` : ""}The shared manuscript is published.`,
    },
    UNFREEZE,
  );
  if (choice !== UNFREEZE) {
    return;
  }
  await runWithProgress("Unfreezing audio", async () => {
    try {
      if (toRestore > 0) {
        const restored = await audioHost.restoreR2Copy(bookDir, config, {}, log);
        const unrecoverable = new Set(status.missingEverywhere);
        const failed = restored.failed.filter((id) => !unrecoverable.has(id));
        if (failed.length) {
          throw new Error(`${failed.length} clip(s) couldn't be copied back into R2 (see the output), so the audio is still frozen. Try again.`);
        }
      }
      const result = await audioHost.serveFromR2(bookDir, config, { publish }, log);
      vscode.window.showInformationMessage(`Audio is unfrozen: readers load it from R2, and its clips can be edited. ${result.url}`);
    } finally {
      controller.refreshAudioHost();
    }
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
  extensionContext = context;
  selectedBookPath = context.workspaceState.get(SELECTED_BOOK_KEY);
  sharedOutput.init(context);
  authClient.init(context);

  const controller = new AuthorToolsController(context);
  selectedBookListener = (bookDir) => controller.selectBook(bookDir);
  const provider =new AuthorToolsViewProvider(context, controller);
  // Picks up a superuser flag the cached profile doesn't have yet (e.g. a
  // session from before /api/auth/me reported it) without ever prompting.
  authClient.refreshProfileQuietly().then(() => controller.pushState());
  const chapterEditorProvider = new ChapterEditorProvider(context, controller, ensureOwnDraftReady, log);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("authorTools.menu", provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerCustomEditorProvider(CHAPTER_EDITOR_VIEW_TYPE, chapterEditorProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.onDidChangeActiveTextEditor(() => controller.syncActiveEditor()),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("authorTools.deployStaticPreview", () =>
      withBookAndConfig((bookDir, config) =>
        runWithProgress("Publishing the manuscript to production…", async () => {
          log(`$ publish manuscript to production (in ${bookDir})\n`);
          await shareBeforePublish(bookDir, config, log);
          await deployPreview(bookDir, config, log);
          log("\nDone.");
        }),
      ),
    ),

    vscode.commands.registerCommand("authorTools.publishInterviews", () =>
      withBookAndConfig((bookDir, config) =>
        runWithProgress("Publishing interviews to EPIC…", async () => {
          log(`$ publish interviews to EPIC (in ${bookDir})\n`);
          await deployInterviews(bookDir, config, log);
          log("\nDone.");
        }),
      ),
    ),

    vscode.commands.registerCommand("authorTools.previewSelected", () =>
      withBookAndConfig(async (bookDir, config) => {
        const target = await pickPreviewTarget(bookDir, log);
        if (!target) {
          return;
        }
        const authorName = isGitRepo(bookDir) ? authClient.signedInName() : undefined;
        await runWithProgress(`Building a preview of ${target === MANUSCRIPT_BRANCH ? "the manuscript" : target}…`, async () => {
          log(`$ build preview of ${target} (in ${bookDir})\n`);
          await buildPreviewFor(bookDir, config, target, authorName, log);
        });
      }),
    ),

    vscode.commands.registerCommand("authorTools.stagePreviewOnline", () =>
      withBookAndConfig(async (bookDir, config) => {
        const target = await pickPreviewTarget(bookDir, log);
        if (!target) {
          return;
        }
        const authorName = isGitRepo(bookDir) ? authClient.signedInName() : undefined;
        await runWithProgress(`Staging a preview of ${target === MANUSCRIPT_BRANCH ? "the manuscript" : target} online…`, async () => {
          log(`$ stage preview of ${target} online (in ${bookDir})\n`);
          await buildAndStagePreview(bookDir, config, target, authorName, log);
          log("\nDone.");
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
          () => controller.pushState(),
        );
      }),
    ),

    vscode.commands.registerCommand("authorTools.editChapter", () =>
      withBookAndConfig(async (bookDir) => {
        const chapters = orderChapters(listChapters(bookDir), getChapterOrder(context, bookDir));
        const fileName = await vscode.window.showQuickPick(
          chapters.map((base) => `${base}.md`),
          { title: "Choose a chapter to edit visually" },
        );
        if (!fileName) {
          return;
        }
        const name = await ensureOwnDraftReady(bookDir, (text) => sharedOutput.log(text));
        if (name === null) {
          return;
        }
        const uri = vscode.Uri.file(path.join(bookDir, "chapters", fileName));
        await vscode.commands.executeCommand("vscode.openWith", uri, CHAPTER_EDITOR_VIEW_TYPE);
      }),
    ),

    vscode.commands.registerCommand("authorTools.editBookInfo", () =>
      withBookAndConfig(async (bookDir) => {
        openBookInfoEditor(context, bookDir, () => controller.pushState());
      }),
    ),

    vscode.commands.registerCommand("authorTools.editAgentInstructions", () =>
      withBookAndConfig(async (bookDir, config) => {
        const name = await ensureOwnDraftReady(bookDir, (text) => sharedOutput.log(text));
        if (name === null) {
          return;
        }
        await openAgentInstructions(bookDir, config);
      }),
    ),

    vscode.commands.registerCommand("authorTools.openTocWithLiveServer", () =>
      withBookAndConfig(async (bookDir, config) => {
        const target = await pickPreviewTarget(bookDir, log);
        if (!target) {
          return;
        }
        const names = versionNames(config);
        let version;
        if (names.length > 1) {
          version = await vscode.window.showQuickPick(names, { title: "Preview which version?" });
          if (!version) {
            return;
          }
        }
        openTocWithLiveServer(previewTocPathFor(bookDir, target, version));
      }),
    ),

    vscode.commands.registerCommand("authorTools.signIn", async () => {
      try {
        const email = await authClient.signIn(log);
        controller.pushState();
        vscode.window.showInformationMessage(`Signed in as ${email}.`);
      } catch (error) {
        vscode.window.showErrorMessage(String(error.message || error));
      }
    }),

    vscode.commands.registerCommand("authorTools.signOut", async () => {
      await authClient.signOut();
      controller.pushState();
      vscode.window.showInformationMessage("Signed out of Availabooks.");
    }),

    vscode.commands.registerCommand("authorTools.manageBookAccess", () =>
      withBookAndConfig((bookDir, config) => manageBookAccess(bookDir, config)),
    ),

    vscode.commands.registerCommand("authorTools.initializeBook", () =>
      controller.handleInitializeBook(),
    ),

    vscode.commands.registerCommand("authorTools.addBook", () =>
      controller.handleAddBook(),
    ),

    vscode.commands.registerCommand("authorTools.adminNewBook", () =>
      controller.handleAdminNewBook(),
    ),

    vscode.commands.registerCommand("authorTools.adminInviteGitHub", () =>
      controller.handleAdminInviteGitHub(),
    ),

    vscode.commands.registerCommand("authorTools.adminOpenOnGitHub", () =>
      controller.handleAdminOpenOnGitHub(),
    ),

    vscode.commands.registerCommand("authorTools.manageChapterAudio", () =>
      withBookAndConfig((bookDir, config) => manageChapterAudio(context, bookDir, config, controller)),
    ),

    vscode.commands.registerCommand("authorTools.freezeAudio", () =>
      withBookAndConfig((bookDir, config) => freezeAudio(bookDir, config, controller)),
    ),

    vscode.commands.registerCommand("authorTools.unfreezeAudio", () =>
      withBookAndConfig((bookDir, config) => unfreezeAudio(bookDir, config, controller)),
    ),
  );
}

/**
 * Disposes extension resources. VS Code already tears down subscriptions.
 */
function deactivate() {}

module.exports = { activate, deactivate };
