const vscode = require("vscode");

const path = require("path");

const { CLIP_ORIGIN, clipUrl, listChapterClips } = require("availabooks-author-core/narration");
const { clipStoreFor, pushAudio } = require("availabooks-author-core/audioBranch");
const { clipCacheDirFor } = require("availabooks-author-core/audioHost");

// "Manage Chapter Audio": one editor-area panel per narrated site that lists
// a deployed chapter's narratable elements with their clip status, plays
// existing clips, and deletes or re-records the selected ones. Listing reads
// the #audio-manifest the build writes (see narration.js).

/** Open panels keyed by site base URL, so re-running the command focuses one. */
const openPanels = new Map();

/**
 * Builds the webview's HTML shell; media/audioManagerPanel.js renders the UI.
 * media-src lets the <audio> players load clips from audio.availabooks.org,
 * or from the book's audio branch checkout for ones recorded on this computer.
 * @param {vscode.Webview} webview
 * @param {vscode.Uri} extensionUri
 */
function getPanelHtml(webview, extensionUri) {
  const picoUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "pico.min.css"));
  const sharedCssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "assessmentEditor.css"));
  const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "audioManager.css"));
  const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "audioManagerPanel.js"));
  const nonce = getNonce();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; img-src ${webview.cspSource}; media-src ${CLIP_ORIGIN} ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource};" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Chapter Audio</title>
  <link rel="stylesheet" href="${picoUri}" />
  <link rel="stylesheet" href="${sharedCssUri}" />
  <link rel="stylesheet" href="${cssUri}" />
</head>
<body>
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
 * Opens (or focuses) the Manage Chapter Audio panel for one deployed site.
 * @param {vscode.ExtensionContext} context
 * @param {{
 *   baseUrl: string,
 *   isPublished: boolean,
 *   chapters: { href: string, label: string, title: string }[],
 *   initialHref: string,
 *   regenerate: (chapter: { href: string, label: string, title: string }, ids: string[]) => Promise<unknown>,
 *   log: (text: string) => void,
 *   bookDir: string,
 * }} options - regenerate re-records the given clips of one chapter (with
 *   the shared progress UI) and resolves when the run ends. bookDir lets
 *   Freeze Audio close the book's panels (see closeAudioManagers).
 */
function openAudioManager(context, { baseUrl, isPublished, chapters, initialHref, regenerate, log, bookDir }) {
  const existing = openPanels.get(baseUrl);
  if (existing) {
    existing.reveal(vscode.ViewColumn.Active);
    existing.webview.postMessage({ type: "selectChapter", href: initialHref });
    return;
  }

  const siteLabel = isPublished ? "published" : "local";
  const panel = vscode.window.createWebviewPanel(
    "authorTools.audioManager",
    `Chapter Audio (${siteLabel})`,
    vscode.ViewColumn.Active,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [
        vscode.Uri.joinPath(context.extensionUri, "media"),
        ...(bookDir ? [vscode.Uri.file(clipCacheDirFor(bookDir))] : []),
      ],
    },
  );
  panel.bookDir = bookDir;
  openPanels.set(baseUrl, panel);
  panel.onDidDispose(() => openPanels.delete(baseUrl));
  panel.webview.html = getPanelHtml(panel.webview, context.extensionUri);

  const post = (message) => panel.webview.postMessage(message);
  const chapterFor = (href) => chapters.find((chapter) => chapter.href === href);
  let busy = false;

  /**
   * Re-reads one chapter's clips and sends them to the webview. `stamp`
   * cache-busts the players, since clips are served immutable and a
   * re-recorded clip keeps its id.
   * @param {string} href
   */
  // The book's audio branch checkout (made or updated the first time it's needed).
  let store = null;
  const clipStore = () => {
    if (!store && bookDir) store = clipStoreFor(bookDir, log);
    return store;
  };

  /** Where the panel plays a clip from: this computer's copy when there is one. */
  function playUrl(audioSlug, id) {
    const local = clipStore();
    if (local && local.has(id)) {
      return panel.webview.asWebviewUri(vscode.Uri.file(path.join(local.dir, `${id}.mp3`))).toString();
    }
    return audioSlug ? clipUrl(audioSlug, id) : "";
  }

  async function sendClips(href) {
    post({ type: "loading", href });
    try {
      const { audioSlug, items } = await listChapterClips(baseUrl, href, clipStore() || undefined);
      post({
        type: "clips",
        href,
        stamp: Date.now(),
        noManifest: !audioSlug,
        items: items.map((item) => ({ ...item, url: playUrl(audioSlug, item.id) })),
        audioSlug,
      });
    } catch (error) {
      post({ type: "error", text: String(error.message || error) });
    }
  }

  /**
   * Runs an action that changes clips, refusing to overlap another one, then
   * re-lists the chapter.
   * @param {string} href
   * @param {() => Promise<void>} action
   */
  async function mutate(href, action) {
    if (busy) {
      vscode.window.showWarningMessage("Wait for the current audio action to finish.");
      return;
    }
    busy = true;
    post({ type: "busy", busy: true });
    try {
      await action();
    } catch (error) {
      post({ type: "error", text: String(error.message || error) });
    } finally {
      busy = false;
      post({ type: "busy", busy: false });
      await sendClips(href);
    }
  }

  /**
   * Deletes the selected clips after a modal confirmation.
   * @param {string} href
   * @param {string} audioSlug
   * @param {string[]} ids
   */
  async function deleteClips(href, audioSlug, ids) {
    const DELETE = "Delete";
    const choice = await vscode.window.showWarningMessage(
      `Delete ${ids.length} audio clip${ids.length === 1 ? "" : "s"}?`,
      {
        modal: true,
        detail: "Clips are shared by id, so every paragraph with the same text loses its audio until it is regenerated.",
      },
      DELETE,
    );
    if (choice !== DELETE) {
      return;
    }
    await mutate(href, async () => {
      log(`$ delete ${ids.length} clip(s) from /audio/${audioSlug}: ${ids.join(", ")}`);
      const local = clipStore();
      if (!local) throw new Error("This book has no folder to keep its clips in.");
      for (const id of ids) {
        local.remove(id);
      }
      const pushed = pushAudio(bookDir, log);
      log(pushed.pushed ? "Deleted and pushed the audio branch." : `Deleted here; not pushed yet (${pushed.reason || "nothing to push"}).`);
    });
  }

  panel.webview.onDidReceiveMessage((message) => {
    switch (message.type) {
      case "ready":
        post({
          type: "init",
          baseUrl,
          siteLabel,
          chapters: chapters.map(({ href, label, title }) => ({ href, label, title })),
          href: initialHref,
        });
        sendClips(initialHref);
        break;
      case "loadChapter":
      case "refresh":
        sendClips(message.href);
        break;
      case "openInBrowser":
        vscode.env.openExternal(vscode.Uri.parse(`${baseUrl}/${message.href}`));
        break;
      case "delete":
        if (message.ids && message.ids.length && message.audioSlug) {
          deleteClips(message.href, message.audioSlug, message.ids);
        }
        break;
      case "regenerate": {
        const chapter = chapterFor(message.href);
        if (chapter && message.ids && message.ids.length) {
          mutate(message.href, () => regenerate(chapter, message.ids));
        }
        break;
      }
      default:
        break;
    }
  });
}

/**
 * Closes every Manage Chapter Audio panel open for one book, since its clips
 * can't be edited once its audio is frozen.
 * @param {string} bookDir
 */
function closeAudioManagers(bookDir) {
  for (const panel of [...openPanels.values()]) {
    if (panel.bookDir === bookDir) {
      panel.dispose();
    }
  }
}

module.exports = { openAudioManager, closeAudioManagers };
