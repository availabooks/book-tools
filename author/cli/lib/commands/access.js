const authClient = require("availabooks-author-core/authClient");
const { initAuth, resolveBook, ensureDraft, translateAuthError } = require("../context");
const { runSubcommand } = require("../subcommand");
const { CliError, usageError } = require("../output");

function slugFor(config) {
  if (!config.appSlug) {
    throw new CliError("config.json is missing 'appSlug' — add the book's Availabooks app-catalog slug first.", {
      hint: 'For example: "appSlug": "js".',
    });
  }
  return config.appSlug;
}

function show(owners) {
  return owners.length ? owners.map((owner) => `${owner.label}  (${owner.id})`).join("\n") : "(no owners)";
}

async function list({ flags, out }) {
  const { bookDir, config } = resolveBook(flags.book);
  initAuth(out);
  await ensureDraft(bookDir, out);
  const slug = slugFor(config);
  const { owners } = await authClient.getBookAccess(slug, out.log);
  out.result({ slug, owners }, show(owners));
}

async function add({ args, flags, out }) {
  if (args.length !== 1 || !/^\S+@\S+$/.test(args[0])) {
    throw usageError("Give the email of the Availabooks account to grant publish access: availabooks access add <email>.");
  }
  const { bookDir, config } = resolveBook(flags.book);
  initAuth(out);
  await ensureDraft(bookDir, out);
  const slug = slugFor(config);
  const { owners } = await authClient.addBookOwner(slug, args[0], out.log);
  out.result({ slug, owners }, `Granted ${args[0]} publish access to '${slug}'.\n${show(owners)}`);
}

async function remove({ args, flags, out }) {
  if (args.length !== 1) {
    throw usageError("Say whose access to revoke: availabooks access remove <email-or-id>.");
  }
  const { bookDir, config } = resolveBook(flags.book);
  initAuth(out);
  await ensureDraft(bookDir, out);
  const slug = slugFor(config);
  const { owners: current } = await authClient.getBookAccess(slug, out.log);
  const wanted = args[0].toLowerCase();
  const target = current.find((owner) => owner.id === args[0] || owner.label.toLowerCase().includes(wanted));
  if (!target) {
    throw new CliError(`'${args[0]}' isn't one of this book's owners.`, { hint: `Owners:\n${show(current)}` });
  }
  const { owners } = await authClient.removeBookOwner(slug, target.id, out.log);
  out.result({ slug, removed: target, owners }, `Removed ${target.label}'s publish access to '${slug}'.\n${show(owners)}`);
}

module.exports = {
  name: "access",
  summary: "See and change who can publish the book.",
  usage: `availabooks access <list|add|remove> [options]

  list                     The accounts that can publish this book.
  add <email>              Grant publish access to an Availabooks account.
  remove <email-or-id>     Revoke it (match by id, or part of the label).

Needs \`availabooks login\`; only a current owner can change the list.`,
  options: {},
  async run(ctx) {
    try {
      await runSubcommand("access", ctx, { list, add, remove });
    } catch (error) {
      throw translateAuthError(error);
    }
  },
};
