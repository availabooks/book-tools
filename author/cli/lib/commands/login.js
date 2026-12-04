const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const authClient = require("availabooks-author-core/authClient");
const { initAuth } = require("../context");
const session = require("../session");
const { CliError } = require("../output");

// The background child re-runs whatever script is running now (the bin file or the bundle).
const BIN = process.argv[1];
const URL_TIMEOUT_MS = 15000;

function profileResult() {
  return {
    email: authClient.signedInEmail(),
    name: authClient.signedInName(),
    superuser: authClient.isSuperuser(),
  };
}

/**
 * --no-wait: starts the sign-in listener in a detached background process,
 * prints the sign-in URL, and exits right away. The background process
 * finishes sign-in when the browser comes back (or gives up after 5
 * minutes); `availabooks whoami` shows when it's done.
 */
async function startInBackground(flags, out) {
  fs.mkdirSync(session.configDir(), { recursive: true, mode: 0o700 });
  const logFile = path.join(session.configDir(), "login.log");
  const logFd = fs.openSync(logFile, "w", 0o600);
  const args = [
    BIN,
    "login",
    "--background-child",
    ...(flags.browser === false ? ["--no-browser"] : []),
    ...(flags.device ? ["--device"] : []),
  ];
  const child = spawn(process.execPath, args, { detached: true, stdio: ["ignore", logFd, logFd, "ipc"] });
  fs.closeSync(logFd);

  const started = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new CliError("The background sign-in didn't start in time.", { hint: `See ${logFile}.` })), URL_TIMEOUT_MS);
    child.on("message", (message) => {
      if (message && message.url) {
        clearTimeout(timer);
        resolve(message);
      } else if (message && message.error) {
        clearTimeout(timer);
        reject(new CliError(message.error));
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new CliError(`The background sign-in exited early (code ${code}).`, { hint: `See ${logFile}.` }));
    });
  });
  child.removeAllListeners();
  child.disconnect();
  child.unref();

  if (started.userCode) {
    out.result(
      { url: started.url, completeUrl: started.completeUrl, userCode: started.userCode, waiting: true, timeoutSeconds: 600, logFile },
      `To sign in, open ${started.url} in any browser (on any device), sign in with your AvailaBooks account, and enter:\n\n    ${started.userCode}\n\nOr open ${started.completeUrl}\nSign-in finishes in the background once it's approved (the code lasts 10 minutes). Run \`availabooks whoami\` to confirm.`,
    );
    return;
  }
  out.result(
    { url: started.url, waiting: true, timeoutSeconds: 300, logFile },
    `Open this URL to sign in to Availabooks:\n\n  ${started.url}\n\nSign-in finishes in the background (within 5 minutes). Run \`availabooks whoami\` to confirm.`,
  );
}

/** The detached half of --no-wait: hands the URL to the parent, then waits for the browser. */
async function runBackgroundChild(flags) {
  const send = (message) => {
    if (process.connected) {
      process.send(message);
    }
  };
  initAuth({ log: () => {} }, { browser: flags.device ? false : flags.browser, onUrl: (url) => send({ url }) });
  try {
    const email = flags.device
      ? await authClient.signInWithDeviceCode((line) => console.log(line), {
          onCode: ({ userCode, url, completeUrl }) => send({ url, completeUrl, userCode }),
        })
      : await authClient.signIn((line) => console.log(line));
    console.log(`Signed in as ${email}.`);
  } catch (error) {
    console.log(String(error.message || error));
    send({ error: String(error.message || error) });
    process.exitCode = 1;
  }
  if (process.connected) {
    process.disconnect();
  }
}

module.exports = {
  name: "login",
  summary: "Sign in to Availabooks through the browser (AvailaBooks account).",
  usage: `availabooks login [--device] [--no-wait] [--no-browser]

Prints a sign-in URL and opens it in the default browser. Sign in with an
AvailaBooks account (email and password); Google accounts are not accepted.
After signing in, the browser hands the session back to this machine on a
127.0.0.1 port, so the browser has to run on the same machine as the CLI.

  --no-wait     Print the URL and exit immediately; sign-in finishes in the
                background. Check with \`availabooks whoami\`.
  --no-browser  Don't try to open a browser; just print the URL.
  --device      For a computer without a browser (a cloud agent, a server,
                SSH): prints a short code to enter at
                app.availabooks.com/cli/activate in any browser, on any device,
                and waits until it's approved there. With --no-wait it prints
                the code and returns; sign-in finishes in the background.

The session is stored in ~/.config/availabooks/session.json (readable only
by you; set AVAILABOOKS_CONFIG_DIR to move it).`,
  options: {
    "no-wait": { type: "boolean" },
    "no-browser": { type: "boolean" },
    "background-child": { type: "boolean" },
    device: { type: "boolean" },
  },
  async run({ flags, out }) {
    const browser = !flags["no-browser"];
    const device = Boolean(flags.device);
    if (flags["background-child"]) {
      await runBackgroundChild({ browser, device });
      return;
    }
    if (flags["no-wait"]) {
      await startInBackground({ browser, device }, out);
      return;
    }
    if (device) {
      initAuth(out, { browser: false });
      await authClient.signInWithDeviceCode(out.log, {
        onCode: ({ userCode, url, completeUrl }) =>
          out.log(`To sign in, open ${url} in any browser (on any device), sign in with your AvailaBooks account, and enter:\n\n    ${userCode}\n\nOr open ${completeUrl}\nWaiting for approval (the code lasts 10 minutes)...`),
      });
    } else {
      initAuth(out, { browser });
      await authClient.signIn(out.log);
    }
    const profile = profileResult();
    out.result(profile, `Signed in as ${profile.email}.`);
  },
};
