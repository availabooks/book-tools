const fs = require("fs");
const path = require("path");

const { buildStaticSite } = require("availabooks-author-core/staticSite");
const { checkBook } = require("availabooks-author-core/check");
const { catalogEntryFor } = require("availabooks-author-core/staticDeploy");
const { renderInterviews, unpublishableLinks } = require("availabooks-author-core/epicInterviews");
const { addBetaNotes, liveUrlFor } = require("availabooks-author-core/betaNote");
const { resolveBook } = require("../context");
const { CliError, EXIT } = require("../output");

module.exports = {
  name: "ci-build",
  summary: "Build the checked-out book for the publish workflow (no git, no sign-in).",
  usage: `availabooks ci-build --out <dir> [--catalog <file>] [--audio pages|r2] [--beta] [--book <path>]

For github.com/availabooks/site, which builds availabooks.org. Builds
the book exactly as checked out, without switching branches or signing in,
into --out. Runs \`check\` first and stops on errors, so a broken book never
publishes.

The book folder's name must be its appSlug (the workflow checks it out as
books/<appSlug>), because narration clips are looked up by folder name.

  --out <dir>       Where to write the site. Must not exist yet or be empty.
  --audio <host>    Where readers' players load narration clips from:
                    "pages" copies them into --out/audio/ from the clip cache
                    (local/audio-cache/<appSlug>, which the beta workflow fills
                    from the book's audio branch); "r2" leaves them out.
                    Without it, the book's hosting setting is asked of the app.
  --beta            Mark every page as the book's beta: a note at the top of
                    the content, linking to the published edition when
                    availabooks.org/catalog.json lists the book.
  --catalog <file>  Also write the availabooks.org listing details (title,
                    authors, subject, description, chapters) as JSON.
  --interviews <file>
                    Also render interviews/*.md into the bodies EPIC takes, as
                    a JSON list of { id, body }, for the workflow to publish
                    after a production deploy. An interview that can't be
                    rendered is a warning, not a failed build.
  --report <file>   Write what went wrong (or what to look at) as JSON,
                    { problems: string[] }, whether or not the build
                    succeeds, so the workflow can tell the author's tools why
                    a run failed. Errors come first.`,
  options: {
    out: { type: "string" },
    audio: { type: "string" },
    beta: { type: "boolean" },
    catalog: { type: "string" },
    interviews: { type: "string" },
    report: { type: "string" },
  },
  async run({ flags, out }) {
    const problems = { errors: [], warnings: [] };
    try {
      return await build({ flags, out, problems });
    } catch (error) {
      problems.errors.push(error.message || String(error));
      throw error;
    } finally {
      if (flags.report) {
        fs.writeFileSync(
          path.resolve(flags.report),
          `${JSON.stringify({ problems: [...problems.errors, ...problems.warnings] }, null, 2)}\n`,
          "utf8",
        );
      }
    }
  },
};

/**
 * The build itself. Collects check problems and interview warnings into
 * `problems` as it goes, one line each, for --report.
 * @param {{ flags: object, out: object, problems: { errors: string[], warnings: string[] } }} options
 */
async function build({ flags, out, problems }) {
  if (!flags.out) {
    throw new CliError("ci-build needs --out <dir>.", { exitCode: EXIT.USAGE, code: "usage" });
  }
  const { bookDir, config } = resolveBook(flags.book);
  if (!config.appSlug) {
    throw new CliError("config.json has no appSlug.", { code: "no_app_slug", hint: 'Add "appSlug": "<slug>" to config.json.' });
  }
  if (path.basename(bookDir) !== config.appSlug) {
    throw new CliError(
      `The book folder is named '${path.basename(bookDir)}', but its appSlug is '${config.appSlug}'.`,
      { code: "folder_not_slug", hint: "Check the book out into a folder named after its appSlug." },
    );
  }
  if (flags.audio && flags.audio !== "pages" && flags.audio !== "r2") {
    throw new CliError(`--audio must be "pages" or "r2", not '${flags.audio}'.`, { exitCode: EXIT.USAGE, code: "usage" });
  }
  const outDir = path.resolve(flags.out);
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length) {
    throw new CliError(`${outDir} isn't empty.`, { code: "out_not_empty" });
  }

  out.log("Checking the book...");
  const check = await checkBook(bookDir, { render: true });
  for (const p of check.problems) {
    const line = `${p.file}${p.line ? `:${p.line}` : ""}: ${p.severity} [${p.rule}] ${p.message}`;
    out.log(line);
    (p.severity === "error" ? problems.errors : problems.warnings).push(line);
  }
  if (check.errors) {
    throw new CliError(`check found ${check.errors} error(s); nothing was built.`, {
      exitCode: EXIT.PROBLEMS,
      code: "check_failed",
    });
  }

  out.log(`Building into ${outDir}...`);
  const result = await buildStaticSite(bookDir, config, outDir, out.log, undefined, {
    strictAudioHost: true,
    standalone: true,
    audioHost: flags.audio || undefined,
  });

  let betaPages = 0;
  if (flags.beta) {
    const liveUrl = await liveUrlFor(config.appSlug);
    betaPages = addBetaNotes(outDir, liveUrl);
    out.log(`Marked ${betaPages} page(s) as the beta${liveUrl ? `, linking to ${liveUrl}` : " (availabooks.org doesn't list this book)"}.`);
  }

  let catalogFile = null;
  if (flags.catalog) {
    catalogFile = path.resolve(flags.catalog);
    fs.writeFileSync(catalogFile, `${JSON.stringify(catalogEntryFor(config), null, 2)}\n`, "utf8");
  }

  let interviewCount = 0;
  if (flags.interviews) {
    for (const link of unpublishableLinks(bookDir)) {
      const line = `${link}: warning [interview] links to an interview with no interviews/ file, so its EPIC page won't exist.`;
      out.log(line);
      problems.warnings.push(line);
    }
    const { interviews, failures } = await renderInterviews(bookDir, config, out.log);
    for (const { id, message } of failures) {
      const line = `interviews/${id}.md: warning [interview] not published to EPIC: ${message}`;
      out.log(line);
      problems.warnings.push(line);
    }
    fs.writeFileSync(path.resolve(flags.interviews), `${JSON.stringify(interviews)}\n`, "utf8");
    interviewCount = interviews.length;
  }

  const data = {
    slug: config.appSlug,
    interviewCount,
    betaPages,
    outDir,
    catalogFile,
    chapterCount: result.chapterCount,
    assessmentCount: result.assessmentCount,
    warnings: check.warnings,
  };
  out.result(data, `Built ${data.chapterCount} chapter(s) of '${data.slug}' into ${outDir}`);
}
