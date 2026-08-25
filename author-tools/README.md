# Availabooks Author Tools (VS Code / Cursor)

Native download, preview, and publish commands for Availabooks authors — no
Python environment and no access to `tools/api/` required. This is a from-
scratch JS reimplementation of `tools/download.py`, `tools/preview.py`, and
`tools/publish.py`; it does not shell out to Python or touch anything under
`tools/`.

## Prerequisites

- **[Pandoc](https://pandoc.org/installing.html)** must be installed and on
  your PATH. It's used to convert chapter markdown to HTML, exactly like the
  Python tools do — this extension shells out to the real `pandoc` binary
  rather than reimplementing its markdown engine, so generated HTML matches
  what's already published.
- Your book folder, opened as the VS Code workspace: `config.json` plus the
  numbered chapter files (`1.md`, `2.md`, …).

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

1. Pick a task: **Download from blog**, **Preview locally**, or **Publish to
   blog**.
2. Pick a sub-mode where there's more than one (e.g. "Publish changed
   chapters" vs. "Publish selected chapters"), and check off chapters when
   the task needs them.
3. Click the run button. Output streams live into the panel's log pane, with
   a status line at the top of it.

Task/mode reference:

- **Download from blog** → downloads chapter 1's current live page, isolates
  its template chrome (everything outside the `<!--postBegin-->`/
  `<!--postEnd-->` markers) into `local/template.html`, and re-stamps that
  same chrome onto every other local `<n>.html` chapter page.
- **Preview locally** → *Preview selected chapters* converts the picked
  chapters' markdown and splices the result into `local/<n>.html`.
- **Publish to blog** → *Publish changed chapters* compares local chapters to
  what's live and publishes only the ones that differ; *Publish selected
  chapters* publishes specific chapters you pick (still skipping any that
  already match); *Rebuild table of contents only* updates the TOC and book
  posts without publishing any chapters.

Publishing always asks for confirmation in a dialog before anything goes
live, with an extra warning when more than one chapter is about to go out in
the same run.

## Local HTTPS preview (first-time setup)

Book pages redirect to `https://local.availabooks.com` so auth cookies work
across Availabooks subdomains. Live Server must serve HTTPS with a trusted
local certificate.

From the repo root:

```bash
node tools/setup-local-preview.js --install-mkcert --install-ca
```

That script is idempotent — safe to re-run. It:

1. Creates mkcert TLS certificates in `~/.local/share/live-server-certs/`
2. Adds `local.availabooks.com` and `dev.availabooks.com` to your hosts file
3. Writes Live Server HTTPS settings into `.vscode/settings.json`

When you click **View Table of Contents** in the Availabooks panel, the
extension runs a quick check and offers to run this setup if anything is
missing.

You also need the **Live Server** extension (`ritwickdey.liveserver`). After
setup, open a book's `toc.html` and choose **Go Live**, then browse
`https://local.availabooks.com:5500/local/<book>/toc.html`.

The same five actions are also available from the Command Palette
(Ctrl/Cmd+Shift+P, type "Availabooks") if you prefer that over the panel —
both drive the same underlying code.

## Deployment ID

Publishing posts to the Apps Script backend that owns your blog. The first
time you publish or rebuild the TOC, you'll be prompted for the deployment
id for your book; it's saved to `deploymentId.txt` in your book folder so
you won't be asked again. Add that file to your book's `.gitignore` — it
shouldn't be committed.

## Develop without installing

Open this folder in VS Code — not the whole `availabooks` repo, this folder
specifically, since `.vscode/launch.json` only applies to the open workspace's
own root — and press **F5** (Run and Debug → Run Extension). It opens an
Extension Development Host with `availabooks-electrician` as its workspace,
with only this extension active in it.
