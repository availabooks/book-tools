const fs = require("fs");
const path = require("path");

const { buildStaticSite } = require("availabooks-author-core/staticSite");
const { checkBook } = require("availabooks-author-core/check");
const { catalogEntryFor } = require("availabooks-author-core/staticDeploy");
const { resolveBook } = require("../context");
const { CliError, EXIT } = require("../output");

module.exports = {
  name: "ci-build",
  summary: "Build the checked-out book for the publish workflow (no git, no sign-in).",
  usage: `availabooks ci-build --out <dir> [--catalog <file>] [--book <path>]

For AvailaBooks' shared GitHub Actions workflow (availabooks/book-ci). Builds
the book exactly as checked out, without switching branches or signing in,
into --out. Runs \`check\` first and stops on errors, so a broken book never
publishes.

The book folder's name must be its appSlug (the workflow checks it out as
books/<appSlug>), because narration clips are looked up by folder name.

  --out <dir>       Where to write the site. Must not exist yet or be empty.
  --catalog <file>  Also write the availabooks.org listing details (title,
                    authors, subject, description, chapters) as JSON.`,
  options: {
    out: { type: "string" },
    catalog: { type: "string" },
  },
  async run({ flags, out }) {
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
    const outDir = path.resolve(flags.out);
    if (fs.existsSync(outDir) && fs.readdirSync(outDir).length) {
      throw new CliError(`${outDir} isn't empty.`, { code: "out_not_empty" });
    }

    out.log("Checking the book...");
    const check = await checkBook(bookDir, { render: true });
    for (const p of check.problems) {
      out.log(`${p.file}${p.line ? `:${p.line}` : ""}: ${p.severity} [${p.rule}] ${p.message}`);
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
    });

    let catalogFile = null;
    if (flags.catalog) {
      catalogFile = path.resolve(flags.catalog);
      fs.writeFileSync(catalogFile, `${JSON.stringify(catalogEntryFor(config), null, 2)}\n`, "utf8");
    }

    const data = {
      slug: config.appSlug,
      outDir,
      catalogFile,
      chapterCount: result.chapterCount,
      assessmentCount: result.assessmentCount,
      warnings: check.warnings,
    };
    out.result(data, `Built ${data.chapterCount} chapter(s) of '${data.slug}' into ${outDir}`);
  },
};
