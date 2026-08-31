# Availabooks Author Tools (VS Code / Cursor)

Native build/preview/deploy commands for Availabooks authors — no Python
environment and no access to `tools/api/` required. Builds a book's chapters
(and assessments, if any) into a static site and deploys it to the book's own
Cloudflare Pages project. Does not shell out to Python or touch anything
under `tools/`.

## Prerequisites

- **[Pandoc](https://pandoc.org/installing.html)** must be installed and on
  your PATH. It's used to convert chapter markdown to HTML — this extension
  shells out to the real `pandoc` binary rather than reimplementing its
  markdown engine.
- **[Wrangler](https://developers.cloudflare.com/workers/wrangler/)** must be
  installed and on your PATH (`npm install -g wrangler`) to use "Deploy
  static preview". Run `wrangler login` once in a real terminal before first
  use — the extension can't drive its OAuth flow.
- Your book folder, opened as the VS Code workspace: `config.json` plus the
  numbered chapter files (`1.md`, `2.md`, …), and optionally an
  `assessments/` folder.

## Install

From this folder:

```bash
npm install
npx vsce package
```

Then in VS Code: **Extensions view → "…" menu → Install from VSIX…** and
pick the generated `.vsix`.

## Use

Open your book folder, then look for the **Availabooks book icon in the
activity bar** (the vertical bar on the left edge of the window). Click it to
open the "Availabooks" panel — a small wizard, not just a list:

1. Pick a task: **Publish locally**, **Edit Assignment**, **View Book
   Locally**, or **Admin Tools**.
2. Check off chapters when the task needs them.
3. Click the run button. Output streams live into the panel's log pane, with
   a status line at the top of it.

Task/mode reference:

- **Deploy static preview** (Admin Tools) → builds this book as a static site
  (chapter pages, `toc.html`, `book.js`, `assessments/*.json`) using the
  checked-in `staticSiteTemplate.html`, and deploys it as a non-production
  preview to the book's own Cloudflare Pages project. Prints a `*.pages.dev`
  URL — this never touches the book's live custom domain.
- **Publish locally** → *Preview selected chapters* converts the picked
  chapters' markdown to HTML via pandoc and writes them into `dist/<book>/`
  using the same static-site pipeline as "Deploy static preview" (just
  without the Cloudflare Pages deploy step) — `toc.html`/`book.js`/
  assessments are always refreshed from the full book, even when only some
  chapters were picked.
- **Edit Assignment** → opens a structured editor for an `assessments/*.json`
  file. "Save & Publish" rebuilds and redeploys the whole book (chapters,
  TOC, and every assessment, encrypted) to its Cloudflare Pages project.
- **View Book Locally** → opens the built `dist/<book>/toc.html` with the
  "Live Server" extension.

The same actions are also available from the Command Palette (Ctrl/Cmd+Shift+P,
type "Availabooks") if you prefer that over the panel — both drive the same
underlying code.

## Develop without installing

Open this folder in VS Code — not the whole `availabooks` repo, this folder
specifically, since `.vscode/launch.json` only applies to the open workspace's
own root — and press **F5** (Run and Debug → Run Extension). It opens an
Extension Development Host with `books/sql` as its workspace, with only this
extension active in it.
