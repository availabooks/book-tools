# Availabooks Developer Tools (VS Code / Cursor)

Native deploy tooling for `tools/system-files/` — no Python required.
`tools/system-files/dev/` and `tools/system-files/stable/` are both real,
git-tracked source (no build step between them and what ships); this
extension deploys that folder as-is to the shared `availabooks-system`
Cloudflare Pages project, which every Cloudflare-hosted book's chapter pages
load `system.js`/`css.css`/module scripts from at runtime.

Development happens in `dev/` and gets tested live against it (not just
locally) before being explicitly promoted — copied over `stable/`, a real,
reviewable diff — once verified. Most books load `stable/`; `dev/` exists so
in-progress changes have somewhere real to be tested without touching what
those books load. (`javascript-obfuscator` is a listed dependency for a
possible future "obfuscate stable" step — not currently wired up, so `dev/`
and `stable/` differ only in *what's been promoted*, not in how the code
looks.)

This is the developer-facing counterpart to `author/vscode/`: where that
extension deliberately can't reach `tools/system-files/`, this one is only
about `tools/system-files/`.

## Prerequisites

- The Availabooks monorepo open as (or inside) your VS Code workspace — this
  extension walks up from your workspace folder(s) looking for
  `tools/system-files/dev/`. Unlike the author extension, there's no
  single-book-folder mode: `tools/system-files/` is shared across the whole
  repo, not book-specific.
- **[Wrangler](https://developers.cloudflare.com/workers/wrangler/)** must be
  installed and on your PATH (`npm install -g wrangler`) to use "Deploy
  System Files". Run `wrangler login` once in a real terminal before first
  use — the extension can't drive its OAuth flow.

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

- **Promote dev to Stable** — copies `tools/system-files/dev/` over
  `stable/` on disk. Doesn't deploy by itself; review the diff in `tools/`
  (and commit it) before deploying stable.
- **Deploy System Files** — uploads `tools/system-files/` to Cloudflare
  Pages as it currently sits on disk (both `dev/` and `stable/` in one shot;
  wrangler only uploads files that actually changed). Pushes to `main` that
  change `system-files/dev/` or `modules/` publish `dev/` from
  [Build modules](https://github.com/availabooks/book-tools/blob/main/.github/workflows/build-modules.yml). That job leaves the
  live `stable/` channel as it is. Promoting into `stable/` and deploying it
  stays this command (or a manual run of
  [Deploy system files](https://github.com/availabooks/book-tools/blob/main/.github/workflows/deploy.yml)).
- **Build** — packages `author/vscode/`, `developer-tools/`, or
  `blogger-tools/` itself into a `.vsix` and installs it. Author and Blogger
  Tools are uninstalled first so the new build installs clean; if VS Code
  asks for a reload, reload and install the `.vsix` (or rebuild).

All three are also available from the Command Palette (**Availabooks:
Promote System Files (dev to stable)**, **Availabooks: Deploy System Files
to Cloudflare Pages**, **Availabooks: Build Author/Developer/Blogger Tools
Extension (.vsix)**).

## Develop without installing

Open this folder in VS Code — not a subfolder, this one specifically, since
`.vscode/launch.json` only applies to the open workspace's own root — and
press **F5** (Run and Debug → Run Extension). It opens an Extension
Development Host with the monorepo root as its workspace.
