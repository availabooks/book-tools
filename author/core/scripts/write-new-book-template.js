#!/usr/bin/env node
// Writes author/shared/new-book.json from bookScaffold.js's newBookTemplate:
// the files a brand-new book starts with, which the Availabooks app's
// authoring connector reads from this repository (see author/shared/README.md).
// For book-tools developers: run it after changing the stub or the planning
// interview:
//   node author/core/scripts/write-new-book-template.js
// (tests/author/bookScaffold.test.mjs fails while the file is out of date).
const fs = require("fs");
const path = require("path");

const { newBookTemplate } = require("../bookScaffold");

const target = path.resolve(__dirname, "..", "..", "shared", "new-book.json");
fs.writeFileSync(target, `${JSON.stringify(newBookTemplate(), null, 2)}\n`, "utf8");
console.log(`Wrote ${target}`);
