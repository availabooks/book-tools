const fs = require("fs");
const path = require("path");
const vscode = require("vscode");

const { strandedChapterId, validateChapterBaseName } = require("./book");
const { parseChapterMarkdown, serializeChapterMarkdown } = require("./chapterMarkdown");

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
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource};" />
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
 * Opens (or focuses) a WYSIWYG editor for one chapter markdown file, in the
 * main editor area. Edits are held in the webview as a ProseMirror-JSON doc
 * and only turned back into markdown text (via serializeChapterMarkdown) at
 * Save time -- the file on disk is never touched except by an explicit save,
 * same as assessmentEditor.js's pattern. The chapter's file name is edited
 * here too (in the panel's own header field) rather than from the sidebar --
 * see the "rename" message case below.
 * @param {vscode.ExtensionContext} context
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - Parsed config.json.
 * @param {string} chapterFileName - e.g. "19-october-1774.md".
 */
function openChapterEditor(context, bookDir, config, chapterFileName) {
  let chapterBase = path.basename(chapterFileName, path.extname(chapterFileName));
  let filePath = path.join(bookDir, "chapters", chapterFileName);

  let parsed;
  try {
    parsed = parseChapterMarkdown(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    vscode.window.showErrorMessage(`Could not read ${filePath}: ${error.message || error}`);
    return;
  }

  const panel = vscode.window.createWebviewPanel(
    "authorTools.chapterEditor",
    `Chapter: ${chapterBase}`,
    vscode.ViewColumn.Active,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "media")],
    },
  );
  panel.webview.html = getEditorHtml(panel.webview, context.extensionUri);

  const post = (message) => panel.webview.postMessage(message);

  /** @param {object} doc - ProseMirror-JSON doc from the webview's editor.getJSON(). */
  function save(doc) {
    parsed = { frontmatter: parsed.frontmatter, doc };
    const text = serializeChapterMarkdown(parsed);
    fs.writeFileSync(filePath, text, "utf8");
  }

  /**
   * Renames the chapter file on disk to newBase.md, mirroring the old
   * sidebar rename command's own rules (safe characters, no collision) and
   * its stranded-config-id warning.
   * @param {string} newBase - Proposed file base name, without ".md".
   */
  function rename(newBase) {
    const trimmed = (newBase || "").trim();
    if (trimmed === chapterBase) {
      return { renamed: false };
    }
    const error = validateChapterBaseName(bookDir, trimmed, chapterBase);
    if (error) {
      return { renamed: false, error };
    }
    const oldBase = chapterBase;
    const newPath = path.join(bookDir, "chapters", `${trimmed}.md`);
    fs.renameSync(filePath, newPath);
    chapterBase = trimmed;
    filePath = newPath;
    panel.title = `Chapter: ${chapterBase}`;

    const strandedId = strandedChapterId(config, oldBase, newBase);
    if (strandedId) {
      vscode.window.showWarningMessage(
        `Renamed, but config.json's chapter id "${strandedId}" no longer matches "${newBase}" — update it in Book Info so this chapter keeps its title and builds correctly.`,
      );
    }
    return { renamed: true };
  }

  panel.webview.onDidReceiveMessage(async (message) => {
    switch (message.type) {
      case "ready":
        post({
          type: "init",
          baseName: chapterBase,
          doc: parsed.doc,
          bookLinkChoices: bookLinkChoices(config),
        });
        break;
      case "save":
        try {
          save(message.doc);
          post({ type: "saved", text: `Saved ${chapterBase}.md.` });
        } catch (error) {
          post({ type: "saveError", text: String(error.message || error) });
        }
        break;
      case "rename": {
        let result;
        try {
          result = rename(message.newBase);
        } catch (error) {
          result = { renamed: false, error: String(error.message || error) };
        }
        if (result.error) {
          post({ type: "renameError", text: result.error, baseName: chapterBase });
        } else if (result.renamed) {
          post({ type: "renamed", baseName: chapterBase });
        } else {
          post({ type: "renamed", baseName: chapterBase }); // unchanged; re-sync the field
        }
        break;
      }
      default:
        break;
    }
  });
}

module.exports = { openChapterEditor };
