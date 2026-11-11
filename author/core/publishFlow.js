const authClient = require("./authClient");
const { isGitRepo, ensureOnOwnDraftBranch, mergeDraftToManuscript } = require("./git");

/**
 * Decides how a draft/manuscript merge conflict is resolved: the VS Code
 * extension asks the author in a dialog, the CLI takes a --strategy flag.
 * @callback ResolveConflict
 * @param {{ label: string }[]} files - The conflicting files, labelled by chapter/file name.
 * @returns {Promise<"draft" | "manuscript" | "abort">}
 */

/**
 * Ensures the signed-in author's changes are safely shared before a publish:
 * for a git-backed book, saves her draft (commit + push) and merges it into
 * "manuscript" (see git.js's mergeDraftToManuscript), calling
 * `resolveConflict` to decide a real conflict. A book with no git repo needs
 * none of this; publishing there is unchanged.
 *
 * Shared by every "Save & Publish" flow (assignment editor, book info
 * editor, the CLI's publish, ...).
 * @param {string} bookDir
 * @param {object} config
 * @param {(text: string) => void} log
 * @param {ResolveConflict} resolveConflict
 */
async function shareBeforePublish(bookDir, config, log, resolveConflict) {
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

  const pick = await resolveConflict(result.files);
  const outcome = await result.resolve(pick === "draft" || pick === "manuscript" ? pick : "abort");
  if (outcome.aborted) {
    throw new Error("Merge abandoned — nothing was published.");
  }
}

module.exports = { shareBeforePublish };
