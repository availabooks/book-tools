const fs = require("fs");
const path = require("path");

const { listChapters, validateChapterBaseName, versionNames } = require("availabooks-author-core/book");
const { versionEntriesFor, chapterFile } = require("availabooks-author-core/chapters");
const { resolveBook, prepareEdit, translateAuthError } = require("../context");
const { runSubcommand } = require("../subcommand");
const { CliError, usageError } = require("../output");

async function list({ flags, out }) {
  const { bookDir, config } = resolveBook(flags.book);
  const bases = listChapters(bookDir);
  const chapters = bases.map((base) => ({
    base,
    file: path.relative(bookDir, chapterFile(bookDir, base)),
    versions: versionEntriesFor(config, base, bases).map(({ version, entry }) => ({
      version,
      id: entry.id,
      title: entry.title,
      filename: entry.filename,
    })),
  }));
  const lines = chapters.map((c) => {
    const where = c.versions.map((v) => `${v.version}: ${v.filename} "${v.title}"`).join("; ");
    return `${c.base}${where ? `  — ${where}` : "  — (not listed in config.json)"}`;
  });
  out.result({ chapters }, lines.join("\n") || "(no chapters)");
}

async function add({ args, flags, out }) {
  if (args.length !== 1) {
    throw usageError("Name the new chapter file: availabooks chapter add <name> (e.g. 10-new-topic).");
  }
  const { bookDir, config } = await prepareEdit(flags, out);
  const base = args[0].trim().replace(/\.md$/i, "");
  const problem = validateChapterBaseName(bookDir, base);
  if (problem) {
    throw usageError(`'${base}': ${problem}`);
  }
  const filePath = chapterFile(bookDir, base);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // No "# heading": the build adds "Chapter N: <title>" itself (see `availabooks guide`).
  fs.writeFileSync(filePath, "Write the chapter here.\n", "utf8");

  let listed = null;
  if (flags.title) {
    const names = versionNames(config);
    if (!names.length) {
      throw new CliError(`Created chapters/${base}.md, but this book's config.json has no versions to list it in.`, {
        hint: "Add a \"versions\" entry to config.json, or leave --title off.",
      });
    }
    const version = flags.version || names[0];
    if (!names.includes(version)) {
      throw usageError(`No version '${version}'. Versions: ${names.join(", ")}.`);
    }
    const chapters = config.versions[version].chapters || (config.versions[version].chapters = []);
    const highest = chapters.reduce((max, c) => Math.max(max, Number.parseInt(c.filename, 10) || 0), 0);
    const entry = { id: base.replace(/^\d+[-_.]?/, "") || base, title: flags.title, filename: `${highest + 1}.html` };
    chapters.push(entry);
    fs.writeFileSync(path.join(bookDir, "config.json"), JSON.stringify(config, null, 2), "utf8");
    listed = { version, ...entry };
  }
  out.result(
    { base, file: path.relative(bookDir, filePath), listed },
    `Created ${path.relative(bookDir, filePath)}${listed ? ` and listed it in version '${listed.version}' as ${listed.filename}` : ". List it in config.json's versions to publish it (or pass --title)"}.`,
  );
}

module.exports = {
  name: "chapter",
  summary: "List chapters, or create a new chapter file.",
  usage: `availabooks chapter <list|add> [options]

  list                  Every chapter file, and where config.json lists it.
  add <name> [--title <t>] [--version <v>]
      Creates chapters/<name>.md (letters, numbers, dots, hyphens,
      underscores). With --title it's also added to the end of config.json's
      chapter list for --version (default: the first version), numbered
      after the last one. Without --title the file exists but isn't
      published until you list it. Switches to your draft branch first.

Edit chapters by editing their .md files; run \`availabooks check\` after.`,
  options: {
    title: { type: "string" },
    version: { type: "string" },
  },
  async run(ctx) {
    try {
      await runSubcommand("chapter", ctx, { list, add });
    } catch (error) {
      throw translateAuthError(error);
    }
  },
};
