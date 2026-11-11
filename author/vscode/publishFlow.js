const vscode = require("vscode");
const core = require("availabooks-author-core/publishFlow");

/**
 * Asks the author, in plain language and by chapter/file name, how to
 * resolve a draft/manuscript merge conflict.
 * @param {{ label: string }[]} files
 */
async function askHowToResolve(files) {
  const fileList = files.map((file) => file.label).join(", ");
  const choice = await vscode.window.showWarningMessage(
    `Your draft conflicts with the manuscript in: ${fileList}. How should this be resolved?`,
    { modal: true },
    "Accept Text from Draft",
    "Accept Text from Manuscript",
    "Abandon the Merge",
  );
  return choice === "Accept Text from Draft" ? "draft" : choice === "Accept Text from Manuscript" ? "manuscript" : "abort";
}

/** core.shareBeforePublish, resolving conflicts with a modal dialog. */
function shareBeforePublish(bookDir, config, log) {
  return core.shareBeforePublish(bookDir, config, log, askHowToResolve);
}

module.exports = { shareBeforePublish };
