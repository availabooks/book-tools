const { usageError } = require("./output");

/**
 * Runs `args[0]` as a subcommand from `table` ({ name: async (ctx) => ... }),
 * handing the rest of the positionals on as `ctx.args`.
 * @param {string} commandName - For the error message.
 * @param {object} ctx - The command's { args, flags, out }.
 * @param {Record<string, (ctx: object) => Promise<void>>} table
 */
async function runSubcommand(commandName, ctx, table) {
  const [sub, ...rest] = ctx.args;
  const names = Object.keys(table).join(", ");
  if (!sub) {
    throw usageError(`Say what to do: availabooks ${commandName} <${Object.keys(table).join("|")}>.`);
  }
  if (!Object.prototype.hasOwnProperty.call(table, sub)) {
    throw usageError(`Unknown ${commandName} action '${sub}'.`, `Actions: ${names}`);
  }
  await table[sub]({ ...ctx, args: rest });
}

module.exports = { runSubcommand };
