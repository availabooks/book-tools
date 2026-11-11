const fs = require("fs");
const path = require("path");

const { readConfig } = require("availabooks-author-core/book");
const { resolveBook, prepareEdit, translateAuthError } = require("../context");
const { runSubcommand } = require("../subcommand");
const { CliError, usageError } = require("../output");

const HERO_IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"];

function writeConfig(bookDir, config) {
  fs.writeFileSync(path.join(bookDir, "config.json"), JSON.stringify(config, null, 2), "utf8");
}

/** Reads a dotted path ("narration.headingVoice") out of an object. */
function getPath(object, dotted) {
  return dotted.split(".").reduce((value, key) => (value && typeof value === "object" ? value[key] : undefined), object);
}

/** Sets (or, when `remove`, deletes) a dotted path, creating objects on the way. */
function setPath(object, dotted, value, remove) {
  const keys = dotted.split(".");
  const last = keys.pop();
  let node = object;
  for (const key of keys) {
    if (node[key] === undefined || node[key] === null) {
      if (remove) {
        return;
      }
      node[key] = {};
    }
    if (typeof node[key] !== "object" || Array.isArray(node[key])) {
      throw usageError(`'${dotted}': ${key} isn't an object, so there's nothing to set inside it.`);
    }
    node = node[key];
  }
  if (remove) {
    delete node[last];
  } else {
    node[last] = value;
  }
}

function parseValue(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function show({ args, flags, out }) {
  const { config } = resolveBook(flags.book);
  const value = args[0] ? getPath(config, args[0]) : config;
  if (args[0] && value === undefined) {
    throw new CliError(`config.json has no '${args[0]}'.`, { hint: `Top-level keys: ${Object.keys(config).join(", ")}` });
  }
  out.result({ key: args[0] || null, value }, typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

async function set({ args, flags, out }) {
  if (args.length !== 2) {
    throw usageError("Usage: availabooks info set <key> <value> — the value is JSON when it parses, else text.");
  }
  const { bookDir } = await prepareEdit(flags, out);
  const config = readConfig(bookDir);
  if (!config) {
    throw new CliError("config.json isn't valid JSON — fix it first.", { hint: "Run `availabooks check`." });
  }
  const value = parseValue(args[1]);
  setPath(config, args[0], value, false);
  writeConfig(bookDir, config);
  out.result({ key: args[0], value }, `Set ${args[0]} = ${JSON.stringify(value)}.`);
}

async function unset({ args, flags, out }) {
  if (args.length !== 1) {
    throw usageError("Usage: availabooks info unset <key>.");
  }
  const { bookDir } = await prepareEdit(flags, out);
  const config = readConfig(bookDir);
  if (!config) {
    throw new CliError("config.json isn't valid JSON — fix it first.", { hint: "Run `availabooks check`." });
  }
  setPath(config, args[0], undefined, true);
  writeConfig(bookDir, config);
  out.result({ key: args[0] }, `Removed ${args[0]}.`);
}

async function hero({ args, flags, out }) {
  if (args.length !== 1) {
    throw usageError("Usage: availabooks info hero <image-file> — a jpg, png, or webp.");
  }
  const { bookDir } = await prepareEdit(flags, out);
  const source = path.resolve(args[0]);
  const extension = path.extname(source).toLowerCase();
  if (!fs.existsSync(source)) {
    throw new CliError(`${source} doesn't exist.`);
  }
  if (!HERO_IMAGE_EXTENSIONS.includes(extension)) {
    throw usageError(`The background must be one of ${HERO_IMAGE_EXTENSIONS.join(", ")}.`);
  }
  // An image already in images/ is used where it is; anything else is copied
  // in as images/hero.<ext> (heroImage can only name a file in images/).
  const imagesDir = path.join(bookDir, "images");
  let name;
  if (path.resolve(path.dirname(source)) === path.resolve(imagesDir)) {
    name = path.basename(source);
  } else {
    name = `hero${extension}`;
    fs.mkdirSync(imagesDir, { recursive: true });
    fs.copyFileSync(source, path.join(imagesDir, name));
  }
  const config = readConfig(bookDir);
  config.heroImage = name;
  writeConfig(bookDir, config);
  out.result({ heroImage: name }, `The table of contents background is now images/${name}.`);
}

module.exports = {
  name: "info",
  summary: "Read or change the book's config.json (title, authors, versions...).",
  usage: `availabooks info <show|set|unset|hero> [options]

  show [key]            config.json, or one value (dotted keys: narration.bodyVoice).
  set <key> <value>     Sets a value. JSON is used when it parses (a number,
                        true, an array, an object), otherwise plain text.
                          availabooks info set title "My Book"
                          availabooks info set authors '["Ada Lovelace","Alan Turing"]'
                          availabooks info set audioEnabled true
  unset <key>           Removes a key.
  hero <image>          Uses a picture (jpg/png/webp) as the table-of-contents
                        background: copied to images/hero.<ext>, heroImage set.

Changes are made on your draft branch. Run \`availabooks check\` after editing
config.json (versions and chapter ids especially).`,
  options: {},
  async run(ctx) {
    try {
      await runSubcommand("info", ctx, { show, set, unset, hero });
    } catch (error) {
      throw translateAuthError(error);
    }
  },
};
