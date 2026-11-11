const fs = require("fs");
const path = require("path");
const vscode = require("vscode");

const { ASSESSMENT_TYPES, generateAssessmentId, saveAssessment } = require("availabooks-author-core/assessments");
const { deployPreview } = require("./staticDeploy");
const { shareBeforePublish } = require("./publishFlow");
const sharedOutput = require("./outputChannel");

/**
 * Builds the webview document shell for the assignment editor panel. Mirrors
 * extension.js's getHtml() for the sidebar, with its own entry script/styles.
 * @param {vscode.Webview} webview
 * @param {vscode.Uri} extensionUri
 */
function getEditorHtml(webview, extensionUri) {
  const picoUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "pico.min.css"));
  const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "assessmentEditor.css"));
  const quillCssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "quill.snow.css"));
  const quillJsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "quill.js"));
  const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "assessmentEditorPanel.js"));
  const nonce = getNonce();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource};" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Assignment Editor</title>
  <link rel="stylesheet" href="${picoUri}" />
  <link rel="stylesheet" href="${quillCssUri}" />
  <link rel="stylesheet" href="${cssUri}" />
</head>
<body>
  <script src="${quillJsUri}"></script>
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
 * Opens (or focuses) a structured editor for one assignment file, in the
 * main editor area rather than the sidebar. Pass fileName to edit an
 * existing assessment, or omit it to scaffold a brand-new one.
 * @param {vscode.ExtensionContext} context
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string | undefined} fileName - Existing assessments/ filename, or undefined for "new".
 * @param {() => void} [onSaved] - Called after every successful save, so the
 *   sidebar can refresh (the assignment's title, shown in its list, may have changed).
 */
function openAssessmentEditor(context, bookDir, config, fileName, onSaved) {
  const isNew = fileName === undefined;
  // Only one assessmentType exists today; a real picker belongs here once a second one does.
  const assessmentType = "sql";
  const actualFileName = fileName || `${generateAssessmentId(bookDir)}.json`;
  const baseName = path.basename(actualFileName, path.extname(actualFileName));
  const filePath = path.join(bookDir, "assessments", actualFileName);

  let data;
  if (isNew) {
    data = ASSESSMENT_TYPES[assessmentType].defaultData();
  } else {
    data = JSON.parse(fs.readFileSync(filePath, "utf8"));
  }

  const panel = vscode.window.createWebviewPanel(
    "authorTools.assessmentEditor",
    `Assignment: ${baseName}`,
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
   * Writes the given data to disk, first stamping labels from the type spec
   * (authors never hand-edit which fields are labels).
   * @param {object} nextData
   */
  function save(nextData) {
    data = saveAssessment(bookDir, actualFileName, nextData);
    if (onSaved) {
      onSaved();
    }
  }

  panel.webview.onDidReceiveMessage(async (message) => {
    switch (message.type) {
      case "ready":
        post({ type: "init", baseName, isNew, data });
        break;
      case "save":
        try {
          save(message.data);
          post({ type: "saved", text: `Saved ${actualFileName}.` });
        } catch (error) {
          post({ type: "saveError", text: String(error.message || error) });
        }
        break;
      case "savePublish": {
        try {
          save(message.data);
        } catch (error) {
          post({ type: "saveError", text: String(error.message || error) });
          break;
        }
        post({ type: "status", text: "Publishing…", running: true });
        sharedOutput.show();
        const log = (text) => {
          post({ type: "log", text: `${text}\n` });
          sharedOutput.log(text);
        };
        try {
          log(`$ publish (in ${bookDir})\n`);
          await shareBeforePublish(bookDir, config, log);
          const previewUrl = await deployPreview(bookDir, config, log);
          post({ type: "saved", text: `Saved ${actualFileName} and published: ${previewUrl}` });
        } catch (error) {
          log(`\nError: ${error.message || error}`);
        } finally {
          log(`Done. Tool ended execution at ${new Date().toLocaleString()}.`);
          post({ type: "status", text: "Idle", running: false });
        }
        break;
      }
      default:
        break;
    }
  });
}

module.exports = {
  generateAssessmentId,
  openAssessmentEditor,
};
