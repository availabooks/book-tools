const fs = require("fs");
const path = require("path");

const { listAssessmentsWithTitles, listAssessments } = require("availabooks-author-core/book");
const { createAssessment, ASSESSMENT_TYPES } = require("availabooks-author-core/assessments");
const { resolveBook, prepareEdit, translateAuthError } = require("../context");
const { runSubcommand } = require("../subcommand");
const { CliError, usageError } = require("../output");

async function list({ flags, out }) {
  const { bookDir } = resolveBook(flags.book);
  const assessments = listAssessmentsWithTitles(bookDir);
  out.result({ assessments }, assessments.map((a) => `${a.fileName}  ${a.title}`).join("\n") || "(no assignments)");
}

async function create({ flags, out }) {
  const { bookDir } = await prepareEdit(flags, out);
  const { fileName, data } = createAssessment(bookDir, { title: flags.title || "", assessmentType: flags.type || "sql" });
  const file = path.join("assessments", fileName);
  out.result({ fileName, file, data }, `Created ${file}. Edit it, then run \`availabooks check\`.`);
}

async function show({ args, flags, out }) {
  if (args.length !== 1) {
    throw usageError("Say which assignment: availabooks assessment show <file>.");
  }
  const { bookDir } = resolveBook(flags.book);
  const fileName = path.basename(args[0]).replace(/(\.json)?$/, ".json");
  if (!listAssessments(bookDir).includes(fileName)) {
    throw new CliError(`There's no assessments/${fileName}.`, { hint: `Assignments: ${listAssessments(bookDir).join(", ") || "(none)"}` });
  }
  const text = fs.readFileSync(path.join(bookDir, "assessments", fileName), "utf8");
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new CliError(`assessments/${fileName} isn't valid JSON: ${error.message}`);
  }
  out.result({ fileName, data }, JSON.stringify(data, null, 2));
}

module.exports = {
  name: "assessment",
  summary: "List assignments, or create a new empty one.",
  usage: `availabooks assessment <list|new|show> [options]

  list                 Every file in assessments/, with its title.
  new [--title <t>] [--type ${Object.keys(ASSESSMENT_TYPES).join("|")}]
                       Creates an empty assignment with a fresh id. Fill in its
                       fields by editing the JSON file (the \`sql\` type has
                       title, text, schema, tasks, scoreVisibility).
  show <file>          Prints one assignment's JSON.

\`availabooks check\` validates assignment files.`,
  options: {
    title: { type: "string" },
    type: { type: "string" },
  },
  async run(ctx) {
    try {
      await runSubcommand("assessment", ctx, { list, new: create, show });
    } catch (error) {
      throw translateAuthError(error);
    }
  },
};
