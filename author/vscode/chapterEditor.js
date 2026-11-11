const fs = require("fs");
const path = require("path");
const vscode = require("vscode");
const { merge } = require("node-diff3");

const {
  strandedChapterId,
  validateChapterBaseName,
  listImages,
  addImageToBook,
  readDictionary,
  addDictionaryWord,
  readConfig,
  bookDirForChapterFile,
  sourceBaseForChapterId,
  listFormalFigures,
  getChapterOrder,
  setChapterOrder,
  renameInChapterOrder,
} = require("availabooks-author-core/book");
const sharedOutput = require("./outputChannel");
const {
  parseChapterMarkdown,
  serializeChapterMarkdown,
  parseChapterBody,
  serializeChapterBody,
  estimateBodyOffset,
} = require("./chapterMarkdown");

const CHAPTER_EDITOR_VIEW_TYPE = "authorTools.chapterEditor";

/** Normalizes CRLF to LF so line-ending noise never looks like a content change. */
function normalizeNewlines(text) {
  return text.replace(/\r\n/g, "\n");
}

/**
 * Builds the webview document shell for the chapter editor panel. Mirrors
 * assessmentEditor.js's getEditorHtml -- same CSP/nonce shape, its own
 * entry scripts/styles. chapterEditorCore.bundle.js (built by
 * `npm run build:chapter-editor`, see scripts/buildChapterEditor.js) is
 * loaded as a plain script ahead of the ES module panel script, the same
 * way media/quill.js precedes media/richText.js.
 * @param {vscode.Webview} webview
 * @param {vscode.Uri} extensionUri
 */
function getEditorHtml(webview, extensionUri) {
  const mediaUri = (...segments) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", ...segments));
  const nonce = getNonce();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource}; img-src ${webview.cspSource} https: http: data:;" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Chapter Editor</title>
  <link rel="stylesheet" href="${mediaUri("pico.min.css")}" />
  <link rel="stylesheet" href="${mediaUri("assessmentEditor.css")}" />
  <link rel="stylesheet" href="${mediaUri("chapterEditor.css")}" />
</head>
<body>
  <script nonce="${nonce}" src="${mediaUri("chapterEditorCore.bundle.js")}"></script>
  <script type="module" nonce="${nonce}" src="${mediaUri("chapterEditorPanel.js")}"></script>
</body>
</html>`;
}

/** Random nonce for the webview Content-Security-Policy. */
function getNonce() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let text = "";
  for (let i = 0; i < 32; i += 1) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}

/**
 * Book-link picker choices for a chapter editor: every chapter across every
 * declared version, deduped by id (a chapter usually appears in only one
 * version anyway). Falls back to an empty list for a book with no
 * "versions" in config.json.
 * @param {object} config - Parsed config.json.
 */
function bookLinkChoices(config) {
  const seen = new Map();
  Object.values(config.versions || {}).forEach((version) => {
    (version.chapters || []).forEach((chapter) => {
      if (!seen.has(chapter.id)) {
        seen.set(chapter.id, { id: chapter.id, title: chapter.title });
      }
    });
  });
  return [...seen.values()];
}

/**
 * Figure-ref picker choices for every *other* chapter in the book (id ->
 * {title, figures}), so the "Figure ref" popover can offer a figure from a
 * chapter other than the one currently open -- formalFigures() in
 * media/chapterEditorPanel.js already covers the current chapter by scanning
 * its own live document, which this deliberately excludes. Reads each other
 * chapter's file straight off disk (book.js's listFormalFigures), so it
 * reflects that chapter's last-saved content, not any unsaved edits open in
 * another tab -- same staleness tolerance bookLinkChoices already accepts for
 * chapter titles.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} currentChapterBase - The currently open chapter's file base (no ".md").
 */
function figureChoicesByChapter(bookDir, config, currentChapterBase) {
  const choices = {};
  for (const { id, title } of bookLinkChoices(config)) {
    let base;
    try {
      base = sourceBaseForChapterId(bookDir, id);
    } catch {
      continue;
    }
    if (base === currentChapterBase) {
      continue;
    }
    let fileContents;
    try {
      fileContents = fs.readFileSync(path.join(bookDir, "chapters", `${base}.md`), "utf8");
    } catch {
      continue;
    }
    choices[id] = { title, figures: listFormalFigures(fileContents) };
  }
  return choices;
}

/**
 * The open chapter-editor tab for a chapter file, if any -- used by rename
 * (below) to close the tab (surfacing VS Code's native unsaved-changes
 * prompt if it's dirty) before the file underneath it moves.
 * @param {vscode.Uri} uri
 */
function findChapterTab(uri) {
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (
        tab.input instanceof vscode.TabInputCustom &&
        tab.input.viewType === CHAPTER_EDITOR_VIEW_TYPE &&
        tab.input.uri.toString() === uri.toString()
      ) {
        return tab;
      }
    }
  }
  return undefined;
}

/**
 * A WYSIWYG editor for chapter markdown files, registered as a
 * CustomTextEditorProvider rather than a bare webview panel specifically so
 * VS Code's own dirty-tracking/undo/Ctrl+S/close-confirmation apply for
 * free: webview edits are pushed into the real backing vscode.TextDocument
 * via WorkspaceEdits (see syncFromWebview below), and from that point on
 * this is, as far as VS Code is concerned, just another editor on a real
 * file -- including "Do you want to save the changes you made to X?" when
 * closing it dirty, which a plain WebviewPanel has no way to offer (its
 * onDidDispose is a non-cancelable, after-the-fact notification only).
 */
class ChapterEditorProvider {
  /**
   * @param {vscode.ExtensionContext} context
   * @param {{ pushState: () => void }} controller - Sidebar controller, refreshed after an image upload or a rename.
   * @param {(bookDir: string, log: (text: string) => void) => Promise<unknown>} ensureOwnDraftReady -
   *   Lives in extension.js (git-draft-branch prep shared by every
   *   chapter-touching action); injected rather than hoisted into a shared
   *   module, since this is its only other call site.
   * @param {(text: string) => void} log
   */
  constructor(context, controller, ensureOwnDraftReady, log) {
    this.context = context;
    this.controller = controller;
    this.ensureOwnDraftReady = ensureOwnDraftReady;
    this.log = log;
  }

  /**
   * @param {vscode.TextDocument} document
   * @param {vscode.WebviewPanel} webviewPanel
   */
  async resolveCustomTextEditor(document, webviewPanel) {
    const filePath = document.uri.fsPath;
    const bookDir = bookDirForChapterFile(filePath);
    const config = readConfig(bookDir) || {};
    const chapterBase = path.basename(filePath, path.extname(filePath));
    const context = this.context;

    // Normally already done by the sidebar/command-palette handler before
    // this ever opens (see extension.js's handleEditChapterVisual and the
    // authorTools.editChapter command) -- this is a defensive fallback for
    // the entry points that bypass those (session restore, "Reopen Closed
    // Editor", a manual "Open With..."). Cheap/idempotent per its own doc
    // comment, so safe to call again here.
    await this.ensureOwnDraftReady(bookDir, this.log);

    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, "media"),
        vscode.Uri.file(path.join(bookDir, "images")),
      ],
    };
    webviewPanel.webview.html = getEditorHtml(webviewPanel.webview, this.context.extensionUri);
    webviewPanel.title = `Chapter: ${chapterBase}`;

    // Book-local "images/<fileName>" reference resolves to
    // `${imagesBaseUri}/<fileName>` (see chapterEditorCore.js's
    // makeResolveSrc). Computed once per panel since it's a pure path
    // rewrite of a fixed folder, not per image.
    const imagesBaseUri = webviewPanel.webview.asWebviewUri(vscode.Uri.file(path.join(bookDir, "images"))).toString();

    const post = (message) => webviewPanel.webview.postMessage(message);

    // frontmatter isn't part of the ProseMirror doc (it's YAML metadata the
    // webview never sees or edits), so it's tracked separately here and
    // reattached whenever the document's real text is (re)parsed --
    // currentParsed() below, or loadFromDisk() during a refresh.
    let frontmatter = parseChapterMarkdown(normalizeNewlines(document.getText())).frontmatter;
    // Raw text as of the last open/save/refresh -- the 3-way-merge base for
    // refresh() below. Kept separate from document.getText() (which is live
    // and may be dirty) the same way the old closure-based implementation
    // kept its own syncedText.
    let syncedText = normalizeNewlines(document.getText());
    // Guards the WorkspaceEdits this provider applies to its own document
    // from being mistaken, by the onDidChangeTextDocument listener below,
    // for an external change -- without this, every self-applied edit would
    // immediately echo back to the webview as an "externalUpdate".
    let applyingOwnEdit = false;

    const currentParsed = () => parseChapterMarkdown(normalizeNewlines(document.getText()));

    /** Replaces the whole document buffer in place (no disk write). */
    async function applyFullText(text) {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), text);
      applyingOwnEdit = true;
      try {
        await vscode.workspace.applyEdit(edit);
      } finally {
        applyingOwnEdit = false;
      }
    }

    /**
     * Pushes the webview's current doc into the live document buffer -- this
     * is what makes the tab dirty and, from there, what makes Ctrl+S and the
     * close-confirmation prompt work, since both are native VS Code behavior
     * once a real TextDocument is dirty.
     *
     * Compares the *serialized markdown* on both sides, not raw doc JSON --
     * doc.attrs.doc from the webview's own live editor (built by TipTap
     * through user edits/transactions) and a doc freshly reconstructed by
     * this module's own mgr.parse() (currentParsed(), inside
     * parseChapterMarkdown) are built through two different code paths and
     * are not guaranteed to produce byte-identical JSON even for the exact
     * same content (attrs presence, key order) -- comparing them directly
     * with JSON.stringify was flagging a "difference" essentially every
     * time, even right after Save, immediately re-dirtying the document.
     * Re-serializing *both* sides through the identical serializeChapterMarkdown
     * pipeline before comparing makes this apples-to-apples: any asymmetry
     * from the parser/serializer's own normalization (footnote renumbering,
     * whitespace) affects both sides equally, so only an actual content
     * change makes the two strings differ.
     * @param {object} doc - ProseMirror-JSON doc from the webview's editor.getJSON().
     */
    async function syncFromWebview(doc) {
      const incomingText = normalizeNewlines(serializeChapterMarkdown({ frontmatter, doc }));
      const currentNormalizedText = normalizeNewlines(serializeChapterMarkdown(currentParsed()));
      if (incomingText === currentNormalizedText) {
        return;
      }
      await applyFullText(incomingText);
    }

    /** Reparses `text`, updates frontmatter/syncedText, and applies it to the live buffer. Returns the new doc. */
    async function loadFromDisk(text) {
      const parsed = parseChapterMarkdown(text);
      frontmatter = parsed.frontmatter;
      syncedText = text;
      await applyFullText(text);
      return parsed.doc;
    }

    /**
     * Picks up changes made to the .md file outside this editor (another
     * tool, git, a co-author). Compares the on-disk text against syncedText
     * (the text as of the last open/save/refresh) to see if anything changed
     * there, and separately serializes the webview's current doc to see if
     * there are unsaved edits. Four cases:
     *  - disk unchanged: nothing to do.
     *  - disk changed, no unsaved edits: reload straight from disk, then
     *    save immediately -- content now matches disk verbatim, so this
     *    also resyncs VS Code's own file-service baseline for that file
     *    (keeps a later native "file changed on disk" check from tripping).
     *  - disk changed, unsaved edits, no overlap: 3-way merge (node-diff3)
     *    on the markdown text lines, then reparse the merged text -- left
     *    dirty; the user still has to hit Save (or Ctrl+S) to write it out.
     *  - disk changed, unsaved edits, overlapping: too risky to auto-merge
     *    (would leave <<<<<<< conflict markers inside the prose), so ask the
     *    user to pick a side instead.
     * @param {object} currentDoc - ProseMirror-JSON doc from the webview's editor.getJSON().
     */
    async function refresh(currentDoc) {
      let diskText;
      try {
        diskText = normalizeNewlines(fs.readFileSync(filePath, "utf8"));
      } catch (error) {
        return { status: "error", text: `Could not read ${filePath}: ${error.message || error}` };
      }

      if (diskText === syncedText) {
        return { status: "unchanged", text: "Already up to date — no changes on disk." };
      }

      try {
        const mineText = normalizeNewlines(serializeChapterMarkdown({ frontmatter, doc: currentDoc }));

        if (mineText === syncedText) {
          const doc = await loadFromDisk(diskText);
          await document.save();
          return { status: "reload", doc, text: "Reloaded — picked up changes from disk." };
        }

        const { conflict, result } = merge(mineText.split("\n"), syncedText.split("\n"), diskText.split("\n"), {
          label: { a: "your unsaved changes", b: "the on-disk file" },
        });

        if (!conflict) {
          const doc = await loadFromDisk(result.join("\n"));
          return { status: "reload", doc, text: "Merged in changes from disk with your unsaved edits. Review, then Save." };
        }

        const choice = await vscode.window.showWarningMessage(
          `${chapterBase}.md changed on disk in a way that overlaps with your unsaved edits here, so it can't be merged automatically.`,
          "Keep My Unsaved Edits",
          "Discard Mine, Load Disk Version",
        );
        if (choice === "Discard Mine, Load Disk Version") {
          const doc = await loadFromDisk(diskText);
          await document.save();
          return { status: "reload", doc, text: "Loaded the on-disk version — your unsaved edits were discarded." };
        }
        return { status: "conflict", text: "Kept your unsaved edits. Save, then Refresh again to merge." };
      } catch (error) {
        return { status: "error", text: `Could not refresh: ${error.message || error}` };
      }
    }

    /**
     * Renames the chapter file on disk to newBase.md, mirroring the old
     * rename's own rules (safe characters, no collision) and its
     * stranded-config-id warning. Unlike the old in-place rename, this
     * necessarily closes and reopens the tab: a TextDocument's URI can't
     * change in place, and VS Code always hands resolveCustomTextEditor a
     * fresh WebviewPanel, so there's no way to keep the same panel/editor
     * instance across the URI change. Closing a dirty tab is exactly where
     * VS Code's own native save-prompt appears -- Cancel aborts the whole
     * rename with nothing touched on disk, Save/Don't Save both leave the
     * file in a known-good state before the move.
     * @param {string} newBase - Proposed file base name, without ".md".
     */
    async function rename(newBase) {
      const trimmed = (newBase || "").trim();
      if (trimmed === chapterBase) {
        post({ type: "renamed", baseName: chapterBase });
        return;
      }
      const error = validateChapterBaseName(bookDir, trimmed, chapterBase);
      if (error) {
        post({ type: "renameError", text: error, baseName: chapterBase });
        return;
      }

      const oldUri = document.uri;
      const newUri = vscode.Uri.file(path.join(bookDir, "chapters", `${trimmed}.md`));
      const tab = findChapterTab(oldUri);
      const viewColumn = tab ? tab.group.viewColumn : vscode.ViewColumn.Active;

      if (tab) {
        const closed = await vscode.window.tabGroups.close(tab);
        if (!closed) {
          post({ type: "renameError", text: "Rename cancelled.", baseName: chapterBase });
          return;
        }
      }
      // This provider instance's panel/document are disposed from here on --
      // only plain vscode.* calls below, nothing touching webviewPanel/document/post.

      try {
        await vscode.workspace.fs.rename(oldUri, newUri, { overwrite: false });
      } catch (renameError) {
        await vscode.commands.executeCommand("vscode.openWith", oldUri, CHAPTER_EDITOR_VIEW_TYPE, viewColumn);
        vscode.window.showErrorMessage(`Could not rename to ${trimmed}.md: ${renameError.message || renameError}`);
        return;
      }

      // Keeps the renamed file at its same spot in the sidebar's
      // author-chosen chapter order rather than dropping it to the end.
      const savedOrder = getChapterOrder(context, bookDir);
      if (savedOrder) {
        await setChapterOrder(context, bookDir, renameInChapterOrder(savedOrder, chapterBase, trimmed));
      }

      const strandedId = strandedChapterId(config, chapterBase, trimmed);
      if (strandedId) {
        vscode.window.showWarningMessage(
          `Renamed, but config.json's chapter id "${strandedId}" no longer matches "${trimmed}" — update it in Book Info so this chapter keeps its title and builds correctly.`,
        );
      }

      await vscode.commands.executeCommand("vscode.openWith", newUri, CHAPTER_EDITOR_VIEW_TYPE, viewColumn);
    }

    webviewPanel.webview.onDidReceiveMessage(async (message) => {
      switch (message.type) {
        case "ready":
          post({
            type: "init",
            baseName: chapterBase,
            doc: currentParsed().doc,
            bookLinkChoices: bookLinkChoices(config),
            figureChoicesByChapter: figureChoicesByChapter(bookDir, config, chapterBase),
            imagesBaseUri,
            imageChoices: listImages(bookDir),
            dictionaryWords: readDictionary(bookDir),
          });
          break;
        case "addDictionaryWord":
          post({ type: "dictionaryUpdated", words: addDictionaryWord(bookDir, message.word) });
          break;
        case "pickImage": {
          const uris = await vscode.window.showOpenDialog({
            title: "Add Image",
            canSelectMany: false,
            filters: { Images: ["png", "jpg", "jpeg", "gif", "webp", "svg"] },
          });
          if (!uris || uris.length === 0) {
            break;
          }
          const fileName = await addImageToBook(bookDir, uris[0].fsPath, (text) => sharedOutput.log(text));
          this.controller.pushState();
          post({ type: "imageAdded", fileName });
          break;
        }
        case "sync":
          try {
            await syncFromWebview(message.doc);
          } catch (error) {
            post({ type: "saveError", text: String(error.message || error) });
          }
          break;
        case "save":
          try {
            await syncFromWebview(message.doc);
            const ok = await document.save();
            if (!ok) {
              post({ type: "saveError", text: "Save failed — see VS Code's own error notification for details." });
            }
            // On success, the "saved" message comes from onDidSaveTextDocument
            // below, which fires uniformly for this and for a native Ctrl+S.
          } catch (error) {
            post({ type: "saveError", text: String(error.message || error) });
          }
          break;
        case "refresh": {
          const result = await refresh(message.doc);
          post({ type: "refreshResult", ...result });
          break;
        }
        case "getMarkdown": {
          try {
            const text = serializeChapterBody(message.doc);
            const offset = estimateBodyOffset(message.doc, message.pos || 0);
            post({ type: "markdownText", text, offset });
          } catch (error) {
            post({ type: "markdownError", text: `Could not build Markdown view: ${error.message || error}` });
          }
          break;
        }
        case "applyMarkdown": {
          try {
            const doc = parseChapterBody(message.text);
            post({ type: "markdownApplied", doc });
          } catch (error) {
            post({ type: "markdownError", text: `Could not parse that Markdown: ${error.message || error}` });
          }
          break;
        }
        case "rename":
          try {
            await rename(message.newBase);
          } catch (error) {
            post({ type: "renameError", text: String(error.message || error), baseName: chapterBase });
          }
          break;
        default:
          break;
      }
    });

    const changeSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() !== document.uri.toString() || applyingOwnEdit) {
        return;
      }
      // A change we didn't apply ourselves: another editor on the same file
      // (e.g. handleOpenChapterFile's plain-text tab), or VS Code reloading a
      // *clean* document after an external disk change. Only auto-mirror it
      // into the webview when the document was clean -- that's the one case
      // provably safe to overwrite, since it means there was nothing of
      // ours (synced-but-unsaved, or still sitting in the webview's own
      // sync debounce window) at risk of being silently discarded. A dirty
      // document is left alone here; reconciling it with an external change
      // is exactly what the existing Refresh button's 3-way merge is for.
      if (!document.isDirty) {
        const parsed = currentParsed();
        frontmatter = parsed.frontmatter;
        syncedText = normalizeNewlines(document.getText());
        post({ type: "externalUpdate", doc: parsed.doc });
      }
    });

    const saveSub = vscode.workspace.onDidSaveTextDocument((saved) => {
      if (saved.uri.toString() !== document.uri.toString()) {
        return;
      }
      syncedText = normalizeNewlines(saved.getText());
      post({ type: "saved", text: `Saved ${chapterBase}.md.` });
    });

    // A postMessage-based webview has no synchronous pre-close hook to flush
    // a pending debounced edit -- the best available proxy is "this panel
    // just stopped being the active tab", which fires on every route away
    // from it, closing included, in time to still matter for most of them.
    const viewStateSub = webviewPanel.onDidChangeViewState((e) => {
      if (!e.webviewPanel.active) {
        post({ type: "flushRequest" });
      }
    });

    webviewPanel.onDidDispose(() => {
      changeSub.dispose();
      saveSub.dispose();
      viewStateSub.dispose();
    });
  }
}

module.exports = { ChapterEditorProvider, CHAPTER_EDITOR_VIEW_TYPE };
