const fs = require("fs");
const path = require("path");

const authClient = require("availabooks-author-core/authClient");
const { writeBookStub, SLUG_PATTERN, slugFromTitle, AVAILABOOKS_ORG } = require("availabooks-author-core/bookScaffold");
const { initializeNewRepo } = require("availabooks-author-core/git");
const github = require("availabooks-author-core/github");
const { initAuth, resolveBook, requireSignedIn, translateAuthError, openInBrowser } = require("../context");
const { runSubcommand } = require("../subcommand");
const { CliError, usageError } = require("../output");

const GITHUB_USERNAME_PATTERN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;

function requireSuperuser() {
  requireSignedIn("Admin commands need a signed-in superuser.");
  if (!authClient.isSuperuser()) {
    throw new CliError("Admin commands are only for Availabooks superusers.", { code: "not_superuser" });
  }
}

function cleanLogin(value) {
  const login = String(value || "").trim().replace(/^@/, "");
  if (!GITHUB_USERNAME_PATTERN.test(login)) {
    throw usageError(`'${value}' isn't a valid GitHub username.`);
  }
  return login;
}

async function requireGh() {
  const user = await github.signedInGitHubUser();
  if (!user) {
    throw new CliError("The GitHub CLI isn't installed or isn't signed in.", { hint: "Install gh, then run `gh auth login`." });
  }
  return user;
}

async function newBook({ flags, out }) {
  requireSuperuser();
  if (!flags.title || !flags.title.trim()) {
    throw usageError('A title is required: availabooks admin new-book --title "My Book".');
  }
  const title = flags.title.trim();
  const slug = (flags.slug || slugFromTitle(title)).trim();
  if (!SLUG_PATTERN.test(slug)) {
    throw usageError("--slug may only use lowercase letters, digits, and hyphens (not leading/trailing).");
  }
  const adminEmail = authClient.signedInEmail();
  const own = authClient.signedInName();
  const authors = (flags.authors || (own && own.firstName ? `${own.firstName} ${own.lastName || ""}` : "")).split(",").map((n) => n.trim()).filter(Boolean);
  if (!authors.length) {
    throw usageError("At least one author is required: --authors \"First Last, First Last\".");
  }
  const ownerEmail = (flags.owner || adminEmail).trim();
  if (!/^\S+@\S+$/.test(ownerEmail)) {
    throw usageError("--owner must be an email address.");
  }
  const githubUser = flags["github-user"] ? cleanLogin(flags["github-user"]) : "";
  const visibility = flags.visibility || "private";
  if (visibility !== "private" && visibility !== "public") {
    throw usageError("--visibility must be private or public.");
  }

  await requireGh();
  const booksRoot = path.join(path.resolve(flags.dir || process.cwd()), "books");
  const bookDir = path.join(booksRoot, slug);
  if (fs.existsSync(bookDir)) {
    throw new CliError(`${bookDir} already exists.`, { hint: "Choose a different --slug." });
  }
  const repo = `${AVAILABOOKS_ORG}/${slug}`;
  if (await github.repoExists(repo)) {
    throw new CliError(`github.com/${repo} already exists.`, { hint: "Choose a different --slug." });
  }

  const remoteUrl = await github.createOrgRepo(slug, { description: title, visibility }, out.log);
  out.log(`Created https://github.com/${repo}.`);
  writeBookStub(bookDir, { title, slug, authors });
  out.log(`Wrote the stub into ${bookDir}.`);
  await initializeNewRepo(bookDir, remoteUrl, adminEmail, out.log);
  out.log("Pushed it as 'manuscript'.");

  let owner = ownerEmail;
  let note;
  try {
    await authClient.createBook(slug, title, ownerEmail, out.log);
  } catch (error) {
    if (String(error.message || error) !== "user_not_found" || ownerEmail === adminEmail) {
      throw error;
    }
    await authClient.createBook(slug, title, adminEmail, out.log);
    owner = adminEmail;
    note = `${ownerEmail} has no Availabooks account yet, so you own '${slug}' for now — add them with \`availabooks access add\` once they sign up.`;
    out.log(note);
  }
  if (githubUser) {
    await github.inviteCollaborator(repo, githubUser, out.log);
    out.log(`Invited ${githubUser} to ${repo} (GitHub emails them).`);
  }
  out.result(
    { bookDir, slug, repo, url: `https://github.com/${repo}`, owner, invited: githubUser || null, note: note || null },
    `Created '${title}' at https://github.com/${repo} and ${bookDir}.\nPublish the stub with \`availabooks publish --book ${bookDir}\`.`,
  );
}

async function invite({ args, flags, out }) {
  requireSuperuser();
  if (args.length !== 1) {
    throw usageError("Say who to invite: availabooks admin invite <github-username>.");
  }
  const login = cleanLogin(args[0]);
  const { bookDir } = resolveBook(flags.book);
  const repo = github.githubRepoFor(bookDir);
  if (!repo) {
    throw new CliError("This book isn't a clone of a GitHub repo.");
  }
  await requireGh();
  await github.inviteCollaborator(repo, login, out.log);
  out.result({ repo, invited: login }, `Invited ${login} to ${repo}. GitHub emails them; they have write access once they accept.`);
}

async function repoUrl({ flags, out }) {
  requireSuperuser();
  const { bookDir } = resolveBook(flags.book);
  const repo = github.githubRepoFor(bookDir);
  if (!repo) {
    throw new CliError("This book isn't a clone of a GitHub repo.");
  }
  const url = `https://github.com/${repo}`;
  if (flags.open) {
    openInBrowser(url);
  }
  out.result({ repo, url }, url);
}

module.exports = {
  name: "admin",
  summary: "Superuser tools: create a book's repo, invite authors.",
  usage: `availabooks admin <new-book|invite|repo> [options]

Only for Availabooks superusers. Needs the GitHub CLI (\`gh auth login\`).

  new-book --title <t> [--slug <s>] [--authors "A B, C D"] [--owner <email>]
           [--github-user <login>] [--visibility private|public] [--dir <path>]
      Creates github.com/availabooks/<slug>, writes a stub book (one "Coming
      soon" chapter) into <dir>/books/<slug>/, pushes it as "manuscript",
      registers it with Availabooks owned by --owner (default: you), and
      invites --github-user with write access. The slug defaults to one made
      from the title.
  invite <github-username>
      Invites someone to this book's repo with write access.
  repo [--open]
      Prints (and with --open, opens) this book's GitHub URL.`,
  options: {
    title: { type: "string" },
    slug: { type: "string" },
    authors: { type: "string" },
    owner: { type: "string" },
    "github-user": { type: "string" },
    visibility: { type: "string" },
    dir: { type: "string" },
    open: { type: "boolean" },
  },
  async run(ctx) {
    initAuth(ctx.out);
    try {
      await authClient.refreshProfileQuietly();
      await runSubcommand("admin", ctx, { "new-book": newBook, invite, repo: repoUrl });
    } catch (error) {
      throw translateAuthError(error);
    }
  },
};
