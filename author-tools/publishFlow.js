const vscode = require("vscode");

const authClient = require("./authClient");
const { isGitRepo, ensureOnOwnDraftBranch, mergeDraftToManuscript } = require("./git");

/**
 * Ensures the signed-in author's changes are safely shared before a publish:
 * for a git-backed book, saves her draft (commit + push) and merges it into
 * "manuscript" (see git.js's mergeDraftToManuscript), asking her — in plain
 * language, by chapter/file name — how to resolve a real conflict. A book
 * with no git repo needs none of this; publishing there is unchanged.
 *
 * Shared by every webview editor's "Save & Publish" flow (assignment editor,
 * book info editor, ...).
 * @param {string} bookDir
 * @param {object} config
 * @param {(text: string) => void} log
 */
async function shareBeforePublish(bookDir, config, log) {
  if (!isGitRepo(bookDir)) {
    return;
  }
  if (!authClient.signedInEmail()) {
    await authClient.signIn(log);
  }
  let name = authClient.signedInName();
  if (!name || !name.firstName || !name.lastName) {
    name = await authClient.getProfile(log);
  }
  if (!name || !name.firstName || !name.lastName) {
    throw new Error("Your Availabooks profile has no name on file — add one at availabooks.com, then try again.");
  }

  await ensureOnOwnDraftBranch(bookDir, name.firstName, name.lastName, log);
  const result = await mergeDraftToManuscript(bookDir, authClient.signedInEmail(), name.firstName, name.lastName, config, log);
  if (!result.conflict) {
    return;
  }

  const fileList = result.files.map((file) => file.label).join(", ");
  const choice = await vscode.window.showWarningMessage(
    `Your draft conflicts with the manuscript in: ${fileList}. How should this be resolved?`,
    { modal: true },
    "Accept Text from Draft",
    "Accept Text from Manuscript",
    "Abandon the Merge",
  );
  const pick = choice === "Accept Text from Draft" ? "draft" : choice === "Accept Text from Manuscript" ? "manuscript" : "abort";
  const outcome = await result.resolve(pick);
  if (outcome.aborted) {
    throw new Error("Merge abandoned — nothing was published.");
  }
}

module.exports = { shareBeforePublish };
