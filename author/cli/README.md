# availabooks (CLI)

The `availabooks` command develops, previews, and ships an Availabooks book
from a terminal. It's meant mainly for AI agents working on a book without VS
Code. It runs the same build, git, and sign-in code as the VS Code extension
(both use [`../core`](../core)), so a book built here comes out the same as one
built in the editor.

## Install

Requires Node 18.3+. From this folder:

```bash
npm install
npm link        # puts `availabooks` on your PATH
availabooks doctor
```

(`npm unlink -g availabooks-author-cli` removes it. `npm install` here also
links `../core`, so edits there take effect immediately.)

`doctor` checks for everything else the commands shell out to: pandoc,
pandoc-crossref (which must be built for your exact pandoc version), git, and
— only for staging/publishing and audio — wrangler and edge-tts.

## Install without npm (single file)

To put the CLI on a machine that has Node but no copy of the repo (and
without running `npm install` there), build one self-contained file:

```bash
npm install          # once, here
npm run bundle       # writes dist/availabooks.cjs (about 4 MB)
```

Copy `dist/availabooks.cjs` to the other machine and run it with
`node availabooks.cjs <command>` — or save it as `availabooks` somewhere on
the PATH with a wrapper like `exec node /path/to/availabooks.cjs "$@"`. It
still needs pandoc, pandoc-crossref and git on that machine. The Pagefind
search indexer is downloaded the first time a book is built (about 20 MB, cached
in `~/.availabooks/`), so that first build needs internet access. Rebuild the
bundle after changing `../core` or this folder.

## Commands

| Command | What it does |
|---|---|
| `availabooks doctor` | Checks tools, sign-in, and the current book's setup, with a fix for each problem. |
| `availabooks guide [topic]` | The chapter-writing conventions from `tools/system-files/authoring-chapters.md`, by topic. |
| `availabooks check [chapter...]` | Lints for the mistakes that build "fine" but leave a broken page: unknown `.book-link`/`.figure-link` targets, dangling `[@fig:...]` refs, malformed `{#fig:...}` ids, unpaired footnotes, missing images, stray `# H1`s, config.json ids that match no file, invalid assessment JSON. Runs pandoc like the build does. |
| `availabooks render <chapter>` | One chapter as built, as plain text (or `--html`). No sign-in, no branch switching. |
| `availabooks build [--branch mine\|manuscript\|draft-<name>]` | The whole site, into `<repo>/local/`. |
| `availabooks login [--no-wait] [--no-browser]` | Sign in with Google in the browser. |
| `availabooks whoami` / `logout` | Show or forget the session. |

`availabooks <command> --help` has the details for each.

## Conventions for agents

- **Finding the book:** commands use `--book <path>`, else the nearest folder
  at or above the current directory with `config.json` and `chapters/`, else
  the only book under `./` or `./books/`.
- **Output:** the result goes to stdout; progress lines go to stderr
  (`--quiet` silences them). With `--json`, stdout is exactly one JSON object:
  `{"ok": true, ...}` or `{"ok": false, "error": {"code", "message", "hint"}}`.
- **Exit codes:** `0` ok, `1` failed, `2` bad usage, `3` ran but found
  problems (`check`, `doctor`), `4` not signed in.
- **Never interactive:** no command prompts. Anything that would need a
  choice takes a flag, and a command that needs sign-in fails with exit code 4
  instead of opening a browser on its own.

## Signing in

`availabooks login` prints a sign-in URL, opens it in the default browser, and
waits for the browser to hand the session back on a `127.0.0.1` port — so the
browser has to run on the same machine as the CLI. For an agent that can't
wait on a blocking command:

```bash
availabooks login --no-wait --json   # prints {"url": ...} and exits at once
# ...open the URL and sign in with Google...
availabooks whoami                   # exit 0 once signed in, 4 until then
```

The session lives in `~/.config/availabooks/session.json` (mode 0600; set
`AVAILABOOKS_CONFIG_DIR` to move it), separate from the VS Code extension's.
A git-backed book needs sign-in even to build, because each author's draft
branch is named after them.

## Not here yet

Staging, publishing, the draft/merge workflow, audio, interviews, book access,
and serving a local preview are planned next. Until then, use the VS Code
extension for those.
