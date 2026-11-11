const authClient = require("availabooks-author-core/authClient");
const { initAuth } = require("../context");
const { notSignedIn } = require("../output");

module.exports = {
  name: "whoami",
  summary: "Show who is signed in (exit code 4 if no one).",
  usage: `availabooks whoami [--offline]

Checks the stored session with the server and prints the signed-in account.
Exits with code 4 when not signed in.

  --offline  Only read the stored session; don't contact the server.`,
  options: {
    offline: { type: "boolean" },
  },
  async run({ flags, out }) {
    initAuth(out);
    if (!authClient.signedInEmail()) {
      throw notSignedIn();
    }
    // refreshProfileQuietly is false both for an expired session and for a
    // network failure, so report it as "verified" rather than signed out.
    const verified = flags.offline ? null : await authClient.refreshProfileQuietly();
    // The refresh signs out a stored Google session (only AvailaBooks accounts are accepted).
    if (!authClient.signedInEmail()) {
      throw notSignedIn("Signed out: this session was a Google account. The author tools need an AvailaBooks account (email and password).");
    }
    const data = {
      email: authClient.signedInEmail(),
      name: authClient.signedInName(),
      superuser: authClient.isSuperuser(),
      verified,
    };
    out.result(data, () => {
      const name = data.name && data.name.firstName ? ` (${[data.name.firstName, data.name.lastName].filter(Boolean).join(" ")})` : "";
      const note = verified === false ? "\nCouldn't confirm the session with the server — it may have expired. Run `availabooks login` if commands fail." : "";
      return `Signed in as ${data.email}${name}.${note}`;
    });
  },
};
