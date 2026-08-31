# Availabooks Developer Tools (VS Code / Cursor)

Native deploy tooling for `tools/api/` modules — no Python required. Builds
every file in `tools/api/` into two copies (`dev/`, plain; `stable/`, `.js`
files run through `javascript-obfuscator`) and deploys both to the shared
`availabooks-system` Cloudflare Pages project, which every Cloudflare-hosted
book's chapter pages load `system.js`/`css.css`/module scripts from at
runtime.

This is the developer-facing counterpart to `author-tools/`: where that
extension deliberately can't reach `tools/api/`, this one is only about
`tools/api/`.

## Prerequisites

- The Availabooks monorepo open as (or inside) your VS Code workspace — this
  extension walks up from your workspace folder(s) looking for `tools/api/`.
  Unlike `author-tools`, there's no single-book-folder mode: `tools/api/` is
  shared across the whole repo, not book-specific.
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

- **Deploy System Files** — rebuilds and redeploys all of `tools/api/` to
  Cloudflare Pages (both `dev/` and `stable/` in one shot; no per-file or
  per-version picker — it's always the whole directory).
- **Build** — packages `author-tools/` or `developer-tools/` itself into a
  `.vsix` and installs it.

Both are also available from the Command Palette (**Availabooks: Deploy
System Files to Cloudflare Pages**, **Availabooks: Build Author/Developer
Tools Extension (.vsix)**).

## Develop without installing

Open this folder in VS Code — not a subfolder, this one specifically, since
`.vscode/launch.json` only applies to the open workspace's own root — and
press **F5** (Run and Debug → Run Extension). It opens an Extension
Development Host with the monorepo root as its workspace.
