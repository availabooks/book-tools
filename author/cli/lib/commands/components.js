const fs = require("fs");
const path = require("path");

const { CliError } = require("../output");

// The registry of reader-facing components (tools/system-files/components.json),
// published alongside the system files like the authoring guide. Read it from
// this checkout, or the published copy when the checkout doesn't have it.
const LOCAL_REGISTRY = path.resolve(__dirname, "..", "..", "..", "..", "system-files", "components.json");
const PUBLISHED_REGISTRY = "https://availabooks-system.pages.dev/components.json";

async function loadRegistry() {
  if (fs.existsSync(LOCAL_REGISTRY)) {
    return JSON.parse(fs.readFileSync(LOCAL_REGISTRY, "utf8"));
  }
  const response = await fetch(PUBLISHED_REGISTRY).catch(() => null);
  if (!response || !response.ok) {
    throw new CliError("Couldn't find the component registry locally or download it.", { hint: PUBLISHED_REGISTRY });
  }
  return response.json();
}

/**
 * One component as text: what it is, how to use it, and an example.
 * @param {object} component - A registry entry.
 */
function describe(component) {
  const lines = [`${component.title} (${component.id}, ${component.status})`, "", component.summary];
  if (component.import !== undefined) {
    lines.push("", component.import ? `Front matter: _$_import: ${component.import}` : "Nothing to import: the build adds it.");
  }
  if (component.usage) lines.push("", component.usage);
  if (component.example) lines.push("", component.example);
  for (const [name, text] of Object.entries(component.attributes || {})) lines.push(`  ${name}: ${text}`);
  for (const text of component.requires || []) lines.push(`Needs: ${text}`);
  if (component.config) lines.push(`Config: ${component.config}`);
  for (const text of component.notes || []) lines.push(`Note: ${text}`);
  if (component.replacedBy) lines.push(`Use ${component.replacedBy} instead.`);
  if (component.guide) lines.push("", `More in \`availabooks guide "${component.guide}"\`.`);
  return lines.join("\n");
}

module.exports = {
  name: "components",
  summary: "The interactive components a chapter can use (quizzes, code editors, simulators...).",
  usage: `availabooks components [id] [--all]

  availabooks components         The components authors put in chapters, one line each.
  availabooks components monaco  How to use one: front matter, Markdown, an example.
  availabooks components --all   Also the ones loaded automatically, internal and deprecated.

The list is tools/system-files/components.json. Full formats are in
\`availabooks guide\`.`,
  options: {
    all: { type: "boolean" },
  },
  async run({ args, flags, out }) {
    const { components } = await loadRegistry();
    if (args[0]) {
      const component = components.find((entry) => entry.id === args[0]);
      if (!component) {
        throw new CliError(`No component '${args[0]}'.`, { hint: "Run `availabooks components --all` for the list." });
      }
      out.result({ component }, describe(component));
      return;
    }
    const shown = flags.all ? components : components.filter((entry) => entry.status === "public");
    out.result(
      { components: shown.map(({ id, status, title, summary, import: name }) => ({ id, status, title, summary, import: name })) },
      shown.map((entry) => `${entry.id.padEnd(18)} ${flags.all ? `${entry.status.padEnd(11)}` : ""}${entry.summary}`).join("\n"),
    );
  },
};
