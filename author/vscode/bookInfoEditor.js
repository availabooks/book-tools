const fs = require("fs");
const path = require("path");
const vscode = require("vscode");
const { pickNarrationVoices } = require("./narrationVoices");
const { fetchAudioHosting, audioSlugFor } = require("availabooks-author-core/audioHost");

/**
 * Builds the webview document shell for the book info editor panel. Mirrors
 * assessmentEditor.js's getEditorHtml(), reusing its stylesheet for the
 * shared card/field look plus a small stylesheet of its own for the
 * versions/chapters editor.
 * @param {vscode.Webview} webview
 * @param {vscode.Uri} extensionUri
 */
function getEditorHtml(webview, extensionUri) {
  const picoUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "pico.min.css"));
  const sharedCssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "assessmentEditor.css"));
  const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "bookInfoEditor.css"));
  const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "bookInfoEditorPanel.js"));
  const nonce = getNonce();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; img-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource};" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Book Info</title>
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

// What the TOC background picker accepts — anything a browser renders as a
// CSS background-image.
const HERO_IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "webp"];

/**
 * Lets the author pick a TOC background image (config.json's heroImage — see
 * toc.js). A file already in the book's images/ folder is used where it is;
 * one from anywhere else is copied in as images/hero.<ext>, replacing any
 * earlier hero of the same type, since heroImage can only name a file in
 * images/ (the folder the build copies next to index.html).
 * @param {string} bookDir
 * @returns {Promise<string | undefined>} The file name within images/, or
 *   undefined if the author cancelled.
 */
async function pickHeroImage(bookDir) {
  const imagesDir = path.join(bookDir, "images");
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false,
    defaultUri: vscode.Uri.file(fs.existsSync(imagesDir) ? imagesDir : bookDir),
    filters: { Images: HERO_IMAGE_EXTENSIONS },
    openLabel: "Use as Background",
    title: "Table of contents background image",
  });
  if (!picked || !picked.length) {
    return undefined;
  }
  const source = picked[0].fsPath;
  if (path.resolve(path.dirname(source)) === path.resolve(imagesDir)) {
    return path.basename(source);
  }
  const name = `hero${path.extname(source).toLowerCase()}`;
  fs.mkdirSync(imagesDir, { recursive: true });
  fs.copyFileSync(source, path.join(imagesDir, name));
  return name;
}

/**
 * Opens (or focuses) a structured editor for a book's config.json, in the
 * main editor area rather than the sidebar — mirrors assessmentEditor.js's
 * openAssessmentEditor.
 * @param {vscode.ExtensionContext} context
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {() => void} [onSaved] - Called after every successful save, so the
 *   sidebar can refresh (the book's title and version list may have changed).
 */
function openBookInfoEditor(context, bookDir, onSaved) {
  const filePath = path.join(bookDir, "config.json");
  let data = JSON.parse(fs.readFileSync(filePath, "utf8"));

  const panel = vscode.window.createWebviewPanel(
    "authorTools.bookInfoEditor",
    `Book Info: ${data.title || path.basename(bookDir)}`,
    vscode.ViewColumn.Active,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      // The book's images/ folder too, for the TOC background preview.
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "media"), vscode.Uri.file(path.join(bookDir, "images"))],
    },
  );
  panel.webview.html = getEditorHtml(panel.webview, context.extensionUri);

  const post = (message) => panel.webview.postMessage(message);

  /**
   * Webview URL for previewing images/<name>, or "" when there's no such
   * file. The mtime query busts the webview's cache when a re-pick
   * overwrites images/hero.<ext> in place.
   * @param {string | undefined} name
   */
  function heroImageUri(name) {
    const file = name ? path.join(bookDir, "images", name) : "";
    if (!file || !fs.existsSync(file)) {
      return "";
    }
    const uri = panel.webview.asWebviewUri(vscode.Uri.file(file));
    return `${uri.toString()}?v=${fs.statSync(file).mtimeMs}`;
  }

  /**
   * Writes the given data to disk as config.json.
   * @param {object} nextData
   */
  function save(nextData) {
    data = nextData;
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
    panel.title = `Book Info: ${data.title || path.basename(bookDir)}`;
    if (onSaved) {
      onSaved();
    }
  }

  panel.webview.onDidReceiveMessage((message) => {
    switch (message.type) {
      case "ready":
        post({ type: "init", data, heroImageUri: heroImageUri(data.heroImage) });
        // Where readers load this book's clips from is kept by the app, not
        // config.json, so it's shown here read-only (changed in Manage Chapter Audio).
        fetchAudioHosting(audioSlugFor(bookDir)).then(
          ({ host }) => post({ type: "audioHost", host }),
          () => post({ type: "audioHost", host: null }),
        );
        break;
      case "pickHeroImage":
        pickHeroImage(bookDir).then(
          (name) => {
            if (name) {
              post({ type: "heroImagePicked", name, uri: heroImageUri(name) });
            }
          },
          (error) => post({ type: "saveError", text: `Could not use that image: ${error.message || error}` }),
        );
        break;
      case "pickNarrationVoices":
        // Like the hero image, the picked voices go back to the form and are
        // only written to config.json on Save.
        pickNarrationVoices(message.current || {}).then(
          (voices) => {
            if (voices) {
              post({ type: "narrationVoicesPicked", ...voices });
            }
          },
          (error) => post({ type: "saveError", text: `Could not load narration voices: ${error.message || error}` }),
        );
        break;
      case "save":
        try {
          save(message.data);
          post({ type: "saved", text: "Saved config.json." });
        } catch (error) {
          post({ type: "saveError", text: String(error.message || error) });
        }
        break;
      default:
        break;
    }
  });
}

module.exports = {
  openBookInfoEditor,
};
