// `npm run package`: builds the .vsix with availabooks-author-core copied
// into node_modules (vsce won't package a symlinked file: dependency), then
// puts the usual symlink back so editing ../core works again during
// development. A Node script rather than a shell one-liner because npm runs
// scripts with cmd.exe on Windows, where `VAR=x cmd` and `$?` don't exist.
const { spawnSync } = require("child_process");
const path = require("path");

const cwd = path.resolve(__dirname, "..");

function run(command, env) {
  const result = spawnSync(command, { cwd, stdio: "inherit", shell: true, env: { ...process.env, ...env } });
  return result.status === null ? 1 : result.status;
}

let status = run("npm install --install-links --no-save");
if (status === 0) {
  status = run("npx vsce package", { npm_config_install_links: "true" });
}
const restored = run("npm install");
process.exit(status || restored);
