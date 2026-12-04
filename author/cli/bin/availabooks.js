#!/usr/bin/env node
const { parseArgs } = require("util");

const { EXIT, CliError, usageError, createOutput } = require("../lib/output");
const { translateAuthError } = require("../lib/context");
const { version } = require("../package.json");

const COMMANDS = [
  require("../lib/commands/agent-guide"),
  require("../lib/commands/doctor"),
  require("../lib/commands/guide"),
  require("../lib/commands/components"),
  require("../lib/commands/check"),
  require("../lib/commands/render"),
  require("../lib/commands/build"),
  require("../lib/commands/ci-build"),
  require("../lib/commands/ci"),
  require("../lib/commands/serve"),
  require("../lib/commands/stage"),
  require("../lib/commands/publish"),
  require("../lib/commands/publish-interviews"),
  require("../lib/commands/draft"),
  require("../lib/commands/chapter"),
  require("../lib/commands/image"),
  require("../lib/commands/assessment"),
  require("../lib/commands/info"),
  require("../lib/commands/instructions"),
  require("../lib/commands/dictionary"),
  require("../lib/commands/audio"),
  require("../lib/commands/access"),
  require("../lib/commands/init"),
  require("../lib/commands/add"),
  require("../lib/commands/admin"),
  require("../lib/commands/login"),
  require("../lib/commands/logout"),
  require("../lib/commands/whoami"),
];

const GLOBAL_OPTIONS = {
  json: { type: "boolean" },
  quiet: { type: "boolean", short: "q" },
  book: { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean" },
};

const GLOBAL_HELP = `Global options:
  --book <path>  The book folder (default: the one you're in, or the only
                 one under ./ or ./books/).
  --json         Print the result as one JSON object on stdout:
                 {"ok": true, ...} or {"ok": false, "error": {code, message, hint}}.
  -q, --quiet    Don't print progress lines (they go to stderr).
  -h, --help     Help for a command.

Exit codes: 0 ok, 1 failed, 2 bad usage, 3 found problems (check, doctor),
4 not signed in.`;

function mainHelp() {
  const width = Math.max(...COMMANDS.map((c) => c.name.length)) + 2;
  return `availabooks ${version} — develop, preview, and ship an Availabooks book.

Usage: availabooks <command> [options]

Commands:
${COMMANDS.map((c) => `  ${c.name.padEnd(width)}${c.summary}`).join("\n")}

Start with \`availabooks doctor\`, then \`availabooks guide\` before writing
chapters. After editing, run \`availabooks check\` and \`availabooks render
<chapter>\` to see the result; \`availabooks build\` builds the whole site.

${GLOBAL_HELP}

Run \`availabooks <command> --help\` for details.`;
}

async function main(argv) {
  const commandIndex = argv.findIndex((arg) => !arg.startsWith("-"));
  const commandName = commandIndex === -1 ? undefined : argv[commandIndex];
  const rest = commandIndex === -1 ? argv : [...argv.slice(0, commandIndex), ...argv.slice(commandIndex + 1)];

  if (commandName === "help") {
    const target = COMMANDS.find((c) => c.name === rest.find((arg) => !arg.startsWith("-")));
    process.stdout.write(`${target ? `${target.usage}\n\n${GLOBAL_HELP}` : mainHelp()}\n`);
    return EXIT.OK;
  }

  const command = COMMANDS.find((c) => c.name === commandName);
  const wantsJson = rest.includes("--json");
  const out = createOutput({ json: wantsJson, quiet: rest.includes("--quiet") || rest.includes("-q") });

  if (!commandName) {
    if (rest.includes("--version")) {
      process.stdout.write(`${version}\n`);
      return EXIT.OK;
    }
    process.stdout.write(`${mainHelp()}\n`);
    return rest.length && !rest.includes("--help") && !rest.includes("-h") ? EXIT.USAGE : EXIT.OK;
  }
  if (!command) {
    out.error(usageError(`Unknown command '${commandName}'.`, `Commands: ${COMMANDS.map((c) => c.name).join(", ")}`));
    return EXIT.USAGE;
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      options: { ...GLOBAL_OPTIONS, ...command.options },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    out.error(usageError(error.message, `See \`availabooks ${command.name} --help\`.`));
    return EXIT.USAGE;
  }
  if (parsed.values.help) {
    process.stdout.write(`${command.usage}\n\n${GLOBAL_HELP}\n`);
    return EXIT.OK;
  }

  try {
    await command.run({ args: parsed.positionals, flags: parsed.values, out });
    return process.exitCode ?? EXIT.OK;
  } catch (rawError) {
    const error = translateAuthError(rawError);
    out.error(error instanceof Error ? error : new CliError(String(error)));
    return error instanceof CliError ? error.exitCode : EXIT.FAILURE;
  }
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
