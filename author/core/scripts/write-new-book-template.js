#!/usr/bin/env node
// Writes system-files/new-book.json from bookScaffold.js's newBookTemplate:
// the files a brand-new book starts with, published alongside the system
// files for the Availabooks app's authoring connector. Run it after changing
// the stub or the planning interview:
//   node author/core/scripts/write-new-book-template.js
// (tests/author/bookScaffold.test.mjs fails while the file is out of date).
const fs = require("fs");
const path = require("path");

const { newBookTemplate } = require("../bookScaffold");

const target = path.resolve(__dirname, "..", "..", "..", "system-files", "new-book.json");
fs.writeFileSync(target, `${JSON.stringify(newBookTemplate(), null, 2)}\n`, "utf8");
console.log(`Wrote ${target}`);
