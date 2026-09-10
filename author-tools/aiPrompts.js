const fs = require("fs");
const path = require("path");

// Sibling to this file, not inside any book — these prompts are global to
// the extension, not scoped to whichever book is currently selected.
const PROMPTS_DIR = path.join(__dirname, "ai-prompts");

/**
 * Reads every *.txt prompt file in ai-prompts/: its first line is the label
 * shown in the "AI Prompts" panel, everything after that (trimmed) is the
 * text copied to the clipboard when an author clicks it. Files are sorted
 * by filename, numeric-aware, so a "01-", "02-" prefix controls display
 * order; the id is the filename without its extension.
 */
function listAiPrompts() {
  let names;
  try {
    names = fs.readdirSync(PROMPTS_DIR);
  } catch {
    return [];
  }
  return names
    .filter((name) => /\.txt$/i.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }))
    .map((name) => {
      const raw = fs.readFileSync(path.join(PROMPTS_DIR, name), "utf8");
      const newlineIndex = raw.indexOf("\n");
      const label = (newlineIndex === -1 ? raw : raw.slice(0, newlineIndex)).trim();
      const prompt = newlineIndex === -1 ? "" : raw.slice(newlineIndex + 1).trim();
      return { id: name.replace(/\.txt$/i, ""), label, prompt };
    });
}

module.exports = { listAiPrompts, PROMPTS_DIR };
