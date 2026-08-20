# Availabooks Developer Tools (VS Code / Cursor)

Native publishing for `tools/api/` modules — no Python required. This is a
from-scratch JS reimplementation of `tools/publish-api.py` and
`tools/obfuscate-api.py`, unified into one function with an `obfuscate` flag
(the two Python scripts are ~95% duplicated otherwise). It does not cover
`publish-assessment.py`, `publish-system-pages.py`, or `create-cert.py`.

This is the developer-facing counterpart to `author-tools/`: where that
extension deliberately can't reach `tools/api/`, this one is only about
`tools/api/`.

## Prerequisites

- The Availabooks monorepo open as (or inside) your VS Code workspace — this
  extension walks up from your workspace folder(s) looking for `tools/api/`.
  Unlike `author-tools`, there's no single-book-folder mode: `tools/api/` is
  shared across the whole repo, not book-specific.
- No Python, no Google OAuth/credentials — `publish-api.py`/`obfuscate-api.py`
  only ever need `tools/deploymentId.txt` (the same shared file the Python
  tools already read) and public reads against
  `https://system.availabooks.com/`'s post feeds.

## Install

From this folder:

```bash
npm install
npx vsce package
```

Then in VS Code: **Extensions view → "…" menu → Install from VSIX…** and
pick the generated `.vsix`. Fully reload the window afterward.

## Use

Click the **Availabooks Dev** icon in the activity bar to open the panel:

1. Check off one or more files from `tools/api/`.
2. Set the version label (defaults to `dev`; any string works — it's a
   Blogger post label, not a fixed enum).
3. Optionally check "Obfuscate before publishing" to run the file through
   `javascript-obfuscator` first (in-process, same options as
   `tools/obfuscate.js`, including the per-file `identifiersPrefix` that
   keeps multiple obfuscated files from clobbering each other's helper names
   on `window`).
4. Click "Publish selected file(s)".

If no post is already labeled with both the file's name and the version, a
confirmation dialog offers to create one; otherwise the existing post is
updated. Output streams into the panel's log pane.

The same flow is available from the Command Palette as **Availabooks:
Publish API Module…** (unobfuscated) and **Availabooks: Publish API Module
(Obfuscated)…** — both prompt for files and version via QuickPick/input box
instead.

## Develop without installing

Open this folder in VS Code — not a subfolder, this one specifically, since
`.vscode/launch.json` only applies to the open workspace's own root — and
press **F5** (Run and Debug → Run Extension). It opens an Extension
Development Host with the monorepo root as its workspace.
