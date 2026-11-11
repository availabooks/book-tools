#!/usr/bin/env node
// Bundles the CLI and ../core into one file, dist/availabooks.cjs, that runs
// on any machine with Node 18.3+ — no npm install. Pagefind's search-indexer
// binary isn't in the bundle; core downloads it on the first build.
const fs = require("fs");
const path = require("path");
const esbuild = require("esbuild");

const root = path.join(__dirname, "..");
const pagefindVersion = JSON.parse(
  fs.readFileSync(require.resolve("availabooks-author-core/package.json").replace("package.json", "node_modules/pagefind/package.json"), "utf8"),
).version;
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const outfile = path.join(root, "dist", "availabooks.cjs");

esbuild
  .build({
    entryPoints: [path.join(root, "bin", "availabooks.js")],
    outfile,
    bundle: true,
    platform: "node",
    target: "node18",
    format: "cjs",
    minify: false,
    legalComments: "none",
    logLevel: "warning",
    define: {
      __PAGEFIND_VERSION__: JSON.stringify(pagefindVersion),
      "import.meta.url": "__importMetaUrl",
    },
    banner: { js: 'const __importMetaUrl = require("url").pathToFileURL(__filename).href;' },
  })
  .then(() => {
    const size = (fs.statSync(outfile).size / 1048576).toFixed(1);
    console.log(`Wrote ${outfile} (${size} MB, version ${version}). Copy it to the target machine and run: node availabooks.cjs --help`);
  })
  .catch(() => process.exit(1));
