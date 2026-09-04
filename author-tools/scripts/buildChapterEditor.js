#!/usr/bin/env node
/**
 * Bundles webviewSrc/chapterEditorCore.js (TipTap + the shared chapter
 * schema extensions) into media/chapterEditorCore.bundle.js, a single
 * browser-ready script the chapter editor webview loads with a plain
 * <script> tag before its own ES module panel script -- mirrors how
 * media/quill.js is vendored ahead of media/richText.js, except TipTap
 * isn't distributed as a single-file UMD build the way Quill is, so this
 * bundles it from the npm packages instead of hand-vendoring it.
 *
 * Run manually after changing webviewSrc/chapterEditorCore.js or any file
 * under chapterMarkdownExtensions/: `npm run build:chapter-editor`.
 */
const path = require("path");
const esbuild = require("esbuild");

esbuild
  .build({
    entryPoints: [path.join(__dirname, "..", "webviewSrc", "chapterEditorCore.js")],
    outfile: path.join(__dirname, "..", "media", "chapterEditorCore.bundle.js"),
    bundle: true,
    minify: true,
    platform: "browser",
    format: "iife",
    target: "es2020",
    logLevel: "info",
  })
  .catch(() => process.exit(1));
