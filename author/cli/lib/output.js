// Output conventions, the same for every command, so an agent can rely on them:
//
// - Progress lines go to stderr (silenced by --quiet).
// - The result goes to stdout: human-readable text, or with --json a single
//   JSON object, {"ok": true, ...} or {"ok": false, "error": {...}}.
// - Exit codes: 0 success, 1 failure, 2 bad usage, 3 the command ran but
//   found problems (check, doctor), 4 not signed in.

const EXIT = { OK: 0, FAILURE: 1, USAGE: 2, PROBLEMS: 3, NOT_SIGNED_IN: 4 };

/** An error that carries an exit code, a short machine-readable code, and a hint for what to do next. */
class CliError extends Error {
  /**
   * @param {string} message
   * @param {{ exitCode?: number, code?: string, hint?: string }} [options]
   */
  constructor(message, { exitCode = EXIT.FAILURE, code = "failed", hint } = {}) {
    super(message);
    this.exitCode = exitCode;
    this.code = code;
    this.hint = hint;
  }
}

function usageError(message, hint) {
  return new CliError(message, { exitCode: EXIT.USAGE, code: "usage", hint });
}

function notSignedIn(message = "Not signed in to Availabooks.") {
  return new CliError(message, {
    exitCode: EXIT.NOT_SIGNED_IN,
    code: "not_signed_in",
    hint: "Run `availabooks login` (or `availabooks login --no-wait` and open the URL it prints), then try again.",
  });
}

/**
 * @param {{ json?: boolean, quiet?: boolean }} flags
 */
function createOutput(flags) {
  return {
    json: Boolean(flags.json),
    /** A progress line, to stderr. */
    log(text) {
      if (!flags.quiet) {
        process.stderr.write(`${text}\n`);
      }
    },
    /**
     * Prints the result: `data` as JSON with --json, otherwise `human` (a
     * string, or a function returning one).
     */
    result(data, human) {
      if (flags.json) {
        process.stdout.write(`${JSON.stringify({ ok: true, ...data }, null, 2)}\n`);
        return;
      }
      const text = typeof human === "function" ? human(data) : human;
      if (text) {
        process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
      }
    },
    /** Prints a failure in the same shape. */
    error(error) {
      const code = error.code && typeof error.code === "string" ? error.code : "failed";
      if (flags.json) {
        const body = { ok: false, error: { code, message: error.message } };
        if (error.hint) {
          body.error.hint = error.hint;
        }
        process.stdout.write(`${JSON.stringify(body, null, 2)}\n`);
        return;
      }
      process.stderr.write(`error: ${error.message}\n`);
      if (error.hint) {
        process.stderr.write(`hint: ${error.hint}\n`);
      }
    },
  };
}

module.exports = { EXIT, CliError, usageError, notSignedIn, createOutput };
