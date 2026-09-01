const fs = require("fs");
const path = require("path");
const vscode = require("vscode");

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
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource};" />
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
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "media")],
    },
  );
  panel.webview.html = getEditorHtml(panel.webview, context.extensionUri);

  const post = (message) => panel.webview.postMessage(message);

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
        post({ type: "init", data });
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
