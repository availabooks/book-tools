const vscode = require("vscode");

const authClient = require("./authClient");
const { APP_ORIGIN, clipUrl, listChapterClips } = require("availabooks-author-core/narration");
const audioHost = require("availabooks-author-core/audioHost");

// "Manage Chapter Audio": one editor-area panel per narrated site that lists
// a deployed chapter's narratable elements with their clip status, plays
// existing clips, and deletes or re-records the selected ones. Listing reads
// the same #audio-manifest Generate Chapter Audio does (see narration.js).

/** Open panels keyed by site base URL, so re-running the command focuses one. */
const openPanels = new Map();

/**
 * Builds the webview's HTML shell; media/audioManagerPanel.js renders the UI.
 * media-src lets the <audio> players load clips straight from the app.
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
    content="default-src 'none'; img-src ${webview.cspSource}; media-src ${APP_ORIGIN}; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource};" />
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
 *   config: object,
 *   publish: () => Promise<string>,
 * }} options - regenerate re-records the given clips of one chapter (with
 *   the shared progress UI) and resolves when the run ends. publish deploys
 *   the book to production, for switching where its audio is served from.
 */
function openAudioManager(context, { baseUrl, isPublished, chapters, initialHref, regenerate, log, bookDir, config, publish }) {
  const existing = openPanels.get(baseUrl);
  if (existing) {
    existing.reveal(vscode.ViewColumn.Active);
    existing.webview.postMessage({ type: "selectChapter", href: initialHref });
    return;
  }

  const siteLabel = isPublished ? "published" : "staged";
  const panel = vscode.window.createWebviewPanel(
    "authorTools.audioManager",
    `Chapter Audio (${siteLabel})`,
    vscode.ViewColumn.Active,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "media")],
    },
  );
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
  async function sendClips(href) {
    post({ type: "loading", href });
    try {
      const { audioSlug, items } = await listChapterClips(baseUrl, href);
      post({
        type: "clips",
        href,
        stamp: Date.now(),
        noManifest: !audioSlug,
        items: items.map((item) => ({ ...item, url: audioSlug ? clipUrl(audioSlug, item.id) : "" })),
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
        detail: "Clips are shared by id between the staged and published sites, so any paragraph with the same text loses its audio on both until it is regenerated.",
      },
      DELETE,
    );
    if (choice !== DELETE) {
      return;
    }
    await mutate(href, async () => {
      log(`$ delete ${ids.length} clip(s) from /audio/${audioSlug}: ${ids.join(", ")}`);
      for (const id of ids) {
        await authClient.deleteAudioClip(audioSlug, id, log);
      }
      log("Deleted.");
    });
  }

  /** Sends where the book's audio is served from (see audioHost.js) to the webview. */
  async function sendHosting() {
    post({ type: "hostingLoading" });
    try {
      const status = await audioHost.audioStatus(bookDir, config, log);
      post({
        type: "hosting",
        status: {
          host: status.host,
          text: audioHost.describeStatus(status),
          audioSlug: status.audioSlug,
          liveCount: status.liveCount,
          r2Count: status.r2Count,
          missingFromR2: status.missingFromR2.length,
          missingEverywhere: status.missingEverywhere.length,
        },
      });
    } catch (error) {
      post({ type: "hosting", status: { error: String(error.message || error) } });
    }
  }

  /**
   * Runs one hosting change, refusing to overlap another audio action, then
   * re-reads the status and the chapter's clips.
   * @param {string} href - The chapter shown, to re-list afterwards.
   * @param {() => Promise<void>} action
   */
  async function changeHosting(href, action) {
    if (busy) {
      vscode.window.showWarningMessage("Wait for the current audio action to finish.");
      return;
    }
    busy = true;
    post({ type: "busy", busy: true });
    try {
      await action();
    } catch (error) {
      log(`\nError: ${error.message || error}`);
      post({ type: "error", text: String(error.message || error) });
    } finally {
      busy = false;
      post({ type: "busy", busy: false });
      await sendHosting();
      await sendClips(href);
    }
  }

  const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

  /** "Serve audio from Pages…": checks, confirms, switches, publishes. */
  function servePages(href) {
    return changeHosting(href, async () => {
      log("\n$ check: serve audio from the book's Pages site");
      const check = await audioHost.serveFromPages(bookDir, config, { dryRun: true, publish }, log);
      const GO = "Serve from Pages and Publish";
      const choice = await vscode.window.showWarningMessage(
        "Serve this book's audio from its Pages site?",
        {
          modal: true,
          detail: `${check.liveCount} clips (${mb(check.liveBytes)}) will be copied into the book's site, and the shared manuscript will be published. Narration is still recorded and edited in R2; changes reach readers at the next publish.`,
        },
        GO,
      );
      if (choice !== GO) {
        return;
      }
      const result = await audioHost.serveFromPages(bookDir, config, { publish }, log);
      vscode.window.showInformationMessage(`Audio is now served from the book's Pages site: ${result.url}`);
    });
  }

  /** "Serve from R2 again": confirms, switches, publishes. */
  function serveR2(href) {
    return changeHosting(href, async () => {
      log("\n$ check: serve audio from R2");
      await audioHost.serveFromR2(bookDir, config, { dryRun: true, publish }, log);
      const GO = "Serve from R2 and Publish";
      const choice = await vscode.window.showWarningMessage(
        "Serve this book's audio from R2 again?",
        { modal: true, detail: "The shared manuscript will be published so its pages load clips from R2. The copies in the book's site are removed at that publish." },
        GO,
      );
      if (choice !== GO) {
        return;
      }
      const result = await audioHost.serveFromR2(bookDir, config, { publish }, log);
      vscode.window.showInformationMessage(`Audio is now served from R2: ${result.url}`);
    });
  }

  /** "Remove R2 copy…": checks the site serves every clip, then asks for the slug typed back. */
  function removeR2(href) {
    return changeHosting(href, async () => {
      log("\n$ check: remove the R2 copy");
      const check = await audioHost.removeR2Copy(bookDir, config, { dryRun: true }, log);
      if (check.r2Count === 0) {
        return;
      }
      const typed = await vscode.window.showInputBox({
        title: "Remove the R2 copy",
        prompt: `This deletes all ${check.r2Count} clips (${mb(check.r2Bytes)}) this book has in R2. The book's site serves every clip its pages use, and Restore R2 Copy can put them back from there. Type ${check.audioSlug} to go ahead.`,
        ignoreFocusOut: true,
        validateInput: (value) => (value === check.audioSlug ? null : `Type ${check.audioSlug} to confirm.`),
      });
      if (typed !== check.audioSlug) {
        return;
      }
      const result = await audioHost.removeR2Copy(bookDir, config, {}, log);
      vscode.window.showInformationMessage(`Removed ${result.deleted} clips from R2.`);
    });
  }

  /** "Restore R2 copy": copies the clips back into R2 from the cache or the book's site. */
  function restoreR2(href) {
    return changeHosting(href, async () => {
      log("\n$ check: restore the R2 copy");
      const check = await audioHost.restoreR2Copy(bookDir, config, { dryRun: true }, log);
      if (check.missingFromR2.length === 0) {
        vscode.window.showInformationMessage("R2 already has every clip the published pages use.");
        return;
      }
      const GO = "Restore";
      const choice = await vscode.window.showInformationMessage(
        `Copy ${check.missingFromR2.length} clips back into R2?`,
        { modal: true, detail: "They're downloaded from the book's Pages site (or this computer's cache) and uploaded to R2, so the book can be narrated again or served from R2." },
        GO,
      );
      if (choice !== GO) {
        return;
      }
      const result = await audioHost.restoreR2Copy(bookDir, config, {}, log);
      if (result.failed.length) {
        throw new Error(`Restored ${result.uploaded} clips; ${result.failed.length} could not be restored (see the output).`);
      }
      vscode.window.showInformationMessage(`Restored ${result.uploaded} clips to R2.`);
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
        sendHosting();
        break;
      case "refreshHosting":
        sendHosting();
        break;
      case "servePages":
        servePages(message.href);
        break;
      case "serveR2":
        serveR2(message.href);
        break;
      case "removeR2":
        removeR2(message.href);
        break;
      case "restoreR2":
        restoreR2(message.href);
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

module.exports = { openAudioManager };
