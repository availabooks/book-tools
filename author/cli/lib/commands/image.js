const fs = require("fs");
const path = require("path");

const { listImages, addImageToBook } = require("availabooks-author-core/book");
const { resolveBook, prepareEdit, translateAuthError } = require("../context");
const { runSubcommand } = require("../subcommand");
const { CliError, usageError } = require("../output");

async function list({ flags, out }) {
  const { bookDir } = resolveBook(flags.book);
  const images = listImages(bookDir).map((name) => ({ name, path: path.join(bookDir, "images", name) }));
  out.result({ images }, images.map((i) => i.name).join("\n") || "(no images)");
}

async function add({ args, flags, out }) {
  if (args.length !== 1) {
    throw usageError("Say which file to add: availabooks image add <file>.");
  }
  const source = path.resolve(args[0]);
  if (!fs.existsSync(source)) {
    throw new CliError(`${source} doesn't exist.`);
  }
  const extension = path.extname(source).toLowerCase();
  if (![".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"].includes(extension)) {
    throw usageError(`'${path.basename(source)}' isn't a picture the book can use.`, "Use a png, jpg, gif, webp, or svg file.");
  }
  const { bookDir } = await prepareEdit(flags, out);
  const name = await addImageToBook(bookDir, source, out.log);
  out.result({ name, markdown: `![Alt text](images/${name})` }, `Added images/${name}. In a chapter: ![Alt text](images/${name})`);
}

async function remove({ args, flags, out }) {
  if (args.length !== 1) {
    throw usageError("Say which image: availabooks image delete <name>.");
  }
  if (!flags.yes) {
    throw usageError(`Deleting '${args[0]}' can't be undone, and chapters that use it will show a broken image.`, "Add --yes to delete it.");
  }
  const { bookDir } = await prepareEdit(flags, out);
  const name = path.basename(args[0]);
  if (!listImages(bookDir).includes(name)) {
    throw new CliError(`There's no images/${name}.`, { hint: `Images: ${listImages(bookDir).join(", ") || "(none)"}` });
  }
  fs.unlinkSync(path.join(bookDir, "images", name));
  out.result({ deleted: name }, `Deleted images/${name}.`);
}

module.exports = {
  name: "image",
  summary: "List, add (resized), or delete the book's images.",
  usage: `availabooks image <list|add|delete> [options]

  list             The files in images/.
  add <file>       Copies a picture into images/ (large rasters are scaled
                   down) and prints the markdown to use it.
  delete <name>    Removes images/<name>. Needs --yes.`,
  options: {
    yes: { type: "boolean" },
  },
  async run(ctx) {
    try {
      await runSubcommand("image", ctx, { list, add, delete: remove });
    } catch (error) {
      throw translateAuthError(error);
    }
  },
};
