const authClient = require("availabooks-author-core/authClient");
const { initAuth } = require("../context");

module.exports = {
  name: "logout",
  summary: "Forget the stored Availabooks session.",
  usage: `availabooks logout

Deletes the stored session on this machine. (The VS Code extension keeps its
own session and isn't affected.)`,
  options: {},
  async run({ out }) {
    initAuth(out);
    const email = authClient.signedInEmail();
    await authClient.signOut();
    out.result({ signedOut: true, email }, email ? `Signed out ${email}.` : "Wasn't signed in.");
  },
};
