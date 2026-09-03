# Availabooks Author Tools (VS Code / Cursor)

Native build/preview/deploy commands for Availabooks authors — no Python
environment and no access to `tools/system-files/` required. Builds a book's chapters
(and assessments, if any) into a static site and deploys it to the book's own
Cloudflare Pages project. Does not shell out to Python or touch anything
under `tools/`.

## Prerequisites

- **[Pandoc](https://pandoc.org/installing.html)** must be installed and on
  your PATH. It's used to convert chapter markdown to HTML — this extension
  shells out to the real `pandoc` binary rather than reimplementing its
  markdown engine.
- **[Wrangler](https://developers.cloudflare.com/workers/wrangler/)** must be
  installed and on your PATH (`npm install -g wrangler`) to use "Publish
  Manuscript to Web". Run `wrangler login` once in a real terminal before
  first use — the extension can't drive its OAuth flow.
- **Git** must be installed and on your PATH for a book that has its own git
  repo (the normal case) — used for the draft/manuscript workflow (see
  "Version Control" below).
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

### Starting a brand-new book

An admin creates the book's GitHub repo (empty, or with just a README) and
adds you as a contributor. From there, everything else happens through this
extension:

1. Clone the repo and open its folder in VS Code (nothing else, and no
   other folder alongside it).
2. Open the "Availabooks" panel (see below) — since there's no `config.json`
   yet, it shows an **Initialize New Book** button instead of the usual
   wizard.
3. Click it, sign in if prompted, and enter the book's title and slug. This
   scaffolds `config.json` and a first chapter, makes the book's first
   commit (on both your own draft branch and `manuscript`), and registers
   the book with Availabooks with you as its first publish-access owner.

From then on, the book behaves like any other — use **Edit Book Info** to
add co-authors/details, and **Manage Book Access** to add co-authors'
publish access.

### The wizard

Open your book folder, then look for the **Availabooks book icon in the
activity bar** (the vertical bar on the left edge of the window). Click it to
open the "Availabooks" panel — a small wizard, not just a list:

1. Pick a task: **Edit**, **Version Control**, **Preview and Publish**,
   **Edit Assignment**, or **Manage Book Access**.
2. Click a button. Output streams live into the panel's log pane, with a
   status line at the top of it.

For a book with its own git repo (the normal case), signing in switches you
onto your own **draft** branch (`draft-<your-name>`) for all editing — you
never edit the shared manuscript directly. Task reference:

- **Edit** → lists the book's chapter markdown files; click one to open it,
  or **Add Chapter** to create a new one.
- **Version Control** → three actions on your own draft branch:
  - **Discard my Current Draft** abandons all of your uncommitted changes
    (asks for confirmation first — this can't be undone).
  - **Save my Draft to Cloud** commits and pushes your draft branch to
    GitHub.
  - **Merge my Draft to the Manuscript** saves your draft, then merges it
    into the shared `manuscript` branch and pushes it — this is what shares
    your work with co-authors. If your draft conflicts with the manuscript,
    you're asked (by chapter name) whether to keep your text, the
    manuscript's, or abandon the merge.
- **Preview and Publish** → pick a branch (the manuscript, your own draft, or
  any co-author's draft), then **Build Preview** (always builds the whole
  book) and **Open Preview** (opens that branch's `index.html` with the "Live
  Server" extension — pick a version too, for a book with more than one).
  **Publish Manuscript to Web** only appears when "Manuscript" is selected —
  it's the only branch that can ever be published, and only after a merge.
- **Edit Assignment** → opens a structured editor for an `assessments/*.json`
  file. "Save & Publish" merges your draft into the manuscript (see Version
  Control above) and publishes it.
- **Manage Book Access** → add or remove who can publish this book.

A book with no git repo of its own keeps the older, simpler behavior: no
draft/manuscript distinction, no sign-in required to edit, one flat preview.

The same actions are also available from the Command Palette (Ctrl/Cmd+Shift+P,
type "Availabooks") if you prefer that over the panel — both drive the same
underlying code.

## Develop without installing

Open this folder in VS Code — not the whole `availabooks` repo, this folder
specifically, since `.vscode/launch.json` only applies to the open workspace's
own root — and press **F5** (Run and Debug → Run Extension). It opens an
Extension Development Host with `books/sql` as its workspace, with only this
extension active in it.
