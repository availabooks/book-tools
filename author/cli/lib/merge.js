const { CliError, EXIT, usageError } = require("./output");

const STRATEGIES = ["draft", "manuscript", "abort"];

/**
 * How a draft/manuscript merge conflict is decided without a person at the
 * keyboard: --on-conflict draft|manuscript|abort (default abort, which leaves
 * everything as it was). Returns { resolve, conflicts }: pass `resolve` to
 * core, then call `explain()` for the error to throw if it aborted.
 * @param {string | undefined} flag
 */
function conflictStrategy(flag) {
  if (flag !== undefined && !STRATEGIES.includes(flag)) {
    throw usageError(`--on-conflict must be one of ${STRATEGIES.join(", ")}; got '${flag}'.`);
  }
  const state = { files: [], pick: flag || "abort" };
  return {
    async resolve(files) {
      state.files = files.map((file) => file.label);
      return state.pick;
    },
    /** The error for a merge that hit conflicts and was abandoned, or undefined if there were none. */
    explain() {
      if (!state.files.length || state.pick !== "abort") {
        return undefined;
      }
      return new CliError(`Your draft conflicts with the manuscript in: ${state.files.join(", ")}. Nothing was changed.`, {
        exitCode: EXIT.PROBLEMS,
        code: "merge_conflict",
        hint: "Run again with --on-conflict draft (keep your text) or --on-conflict manuscript (keep the shared text).",
      });
    },
    get conflicts() {
      return state.files;
    },
  };
}

module.exports = { conflictStrategy };
