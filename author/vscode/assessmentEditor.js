const crypto = require("node:crypto");
const fs = require("fs");
const path = require("path");
const vscode = require("vscode");

const { listAssessments } = require("availabooks-author-core/book");
const { deployPreview } = require("./staticDeploy");
const { shareBeforePublish } = require("./publishFlow");
const sharedOutput = require("./outputChannel");

const ID_CHARS = "0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * Per-assessmentType shape: which fields double as the plain empty scaffold
 * for a new assignment, and which of that scaffold's own fields also become
 * blog labels at publish time (mirrors assessments.js's assessmentPostLabels,
 * which reads data.labels to know which fields' values to add as labels).
 * Add an entry here for each future assessmentType (e.g. a quiz engine) —
 * everything else in this file and the editor's UI shell stays unchanged.
 */
const ASSESSMENT_TYPES = {
  sql: {
    labelFields: ["schema", "assessmentType"],
    defaultData: () => ({
      title: "",
      text: "",
      assessmentType: "sql",
      schema: "",
      scoreVisibility: ["student", "professor"],
      tasks: [],
      labels: ["schema", "assessmentType"],
    }),
  },
};

/**
 * Random 4-char alphanumeric id, same charset/length as a book's own bookId
 * (config.json). Only needs to be unique within the current book — paired
 * with the book's bookId, it's globally unique wherever both travel together.
 */
function randomId() {
  const bytes = crypto.randomBytes(4);
  let id = "";
  for (let i = 0; i < 4; i += 1) {
    id += ID_CHARS[bytes[i] % ID_CHARS.length];
  }
  return id;
}

/**
 * Generates a new assignment id guaranteed not to collide with an existing
 * assessment file in this book.
 * @param {string} bookDir - Absolute path to the book folder.
 */
function generateAssessmentId(bookDir) {
  const existing = new Set(
    listAssessments(bookDir).map((name) => path.basename(name, path.extname(name))),
  );
  let id = randomId();
  while (existing.has(id)) {
    id = randomId();
  }
  return id;
}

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
    const type = ASSESSMENT_TYPES[nextData.assessmentType] || ASSESSMENT_TYPES[assessmentType];
    data = { ...nextData, labels: type.labelFields };
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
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
