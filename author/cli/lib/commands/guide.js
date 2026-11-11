const fs = require("fs");
const path = require("path");

const { CliError, usageError } = require("../output");

// The authoring conventions live in tools/system-files/authoring-chapters.md,
// shared with the extension and published alongside the system files. The CLI
// is installed from the monorepo, so read it from there; fall back to the
// published copy if this checkout doesn't have it.
const LOCAL_GUIDE = path.resolve(__dirname, "..", "..", "..", "..", "system-files", "authoring-chapters.md");
const PUBLISHED_GUIDE = "https://availabooks-system.pages.dev/authoring-chapters.md";

async function loadGuide() {
  if (fs.existsSync(LOCAL_GUIDE)) {
    return { source: LOCAL_GUIDE, text: fs.readFileSync(LOCAL_GUIDE, "utf8") };
  }
  const response = await fetch(PUBLISHED_GUIDE).catch(() => null);
  if (!response || !response.ok) {
    throw new CliError("Couldn't find the authoring guide locally or download it.", { hint: PUBLISHED_GUIDE });
  }
  return { source: PUBLISHED_GUIDE, text: await response.text() };
}

function slugify(title) {
  return title.toLowerCase().replace(/[`'"().]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** Splits the guide at its ## headings: an intro plus one topic per section. */
function topicsOf(text) {
  const lines = text.split("\n");
  const topics = [];
  let intro = [];
  let current = null;
  for (const line of lines) {
    const heading = /^## (.+)$/.exec(line);
    if (heading) {
      current = { slug: slugify(heading[1]), title: heading[1].trim(), lines: [line] };
      topics.push(current);
    } else if (current) {
      current.lines.push(line);
    } else {
      intro.push(line);
    }
  }
  return {
    intro: intro.join("\n").trim(),
    topics: topics.map((t) => ({ slug: t.slug, title: t.title, markdown: t.lines.join("\n").trim() })),
  };
}

function findTopic(topics, query) {
  const q = slugify(query);
  return topics.find((t) => t.slug === q)
    || topics.find((t) => t.slug.startsWith(q))
    || topics.find((t) => t.slug.includes(q))
    || topics.find((t) => t.markdown.toLowerCase().includes(query.toLowerCase()));
}

module.exports = {
  name: "guide",
  summary: "Print the chapter-writing conventions (callouts, figures, links, ...).",
  usage: `availabooks guide [topic] [--all]

Chapters are Pandoc markdown with house conventions the build depends on.
Read this before writing or editing chapters — and read the book's own
AGENTS.md too, which wins where the two disagree.

  availabooks guide            List the topics.
  availabooks guide figures    Print one topic (matched by name, or failing
                               that, by a word in it).
  availabooks guide --all      Print the whole guide.`,
  options: {
    all: { type: "boolean" },
  },
  async run({ args, flags, out }) {
    const { source, text } = await loadGuide();
    const { intro, topics } = topicsOf(text);

    if (flags.all) {
      out.result({ source, markdown: text }, text);
      return;
    }
    if (args.length) {
      const query = args.join(" ");
      const topic = findTopic(topics, query);
      if (!topic) {
        throw usageError(`No guide topic matches '${query}'.`, `Topics: ${topics.map((t) => t.slug).join(", ")}`);
      }
      out.result({ source, topic: topic.slug, title: topic.title, markdown: topic.markdown }, topic.markdown);
      return;
    }
    out.result(
      { source, topics: topics.map(({ slug, title }) => ({ slug, title })) },
      `${intro}\n\nTopics (availabooks guide <topic>, or --all):\n\n${topics.map((t) => `  ${t.slug.padEnd(28)} ${t.title}`).join("\n")}`,
    );
  },
};
