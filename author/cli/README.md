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
— for `audio` — edge-tts. `stage` and `publish` need nothing more here: the
book's GitHub repository builds and deploys (see `ci` below).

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

Everything the VS Code extension does has a command here, except the visual
editors (edit the markdown and JSON files directly instead).

| Command | What it does | Extension equivalent |
|---|---|---|
| `agent-guide` | How to use the CLI: the whole workflow, start to publish. Embedded in the bundle. | — |
| `doctor` | Checks tools, sign-in, and the current book's setup, with a fix for each problem. | — |
| `guide [topic]` | The chapter-writing conventions from `tools/system-files/authoring-chapters.md`, by topic. | — |
| `check [chapter...]` | Lints for mistakes that build "fine" but leave a broken page: unknown `.book-link`/`.figure-link` targets, dangling `[@fig:...]` refs, malformed `{#fig:...}` ids, unpaired footnotes, missing images, stray `# H1`s, config.json ids that match no file, invalid assessment JSON. | — |
| `render <chapter>` | One chapter as built, as plain text (or `--html`). No sign-in, no branch switching. | — |
| `stage [--branch ...]` | **The usual way to look at changes.** Pushes the branch to `stage-<name>`, which GitHub builds and deploys as an unlisted `*.pages.dev` preview; waits and prints the URL. | Stage Preview Online |
| `build [--branch ...]` | The whole site, into `<repo>/local/`, for a local preview when you can't stage. | Build Preview |
| `serve [--branch ...]` | Serves a built preview at `http://127.0.0.1:<port>`. | Open Preview Locally |
| `publish [--skip-draft] [--no-wait]` | Merges your draft into the manuscript (unless `--skip-draft`), then publishes the manuscript to availabooks.org/`<slug>`: pushes a fresh commit to `manuscript`, which GitHub builds and deploys, and waits for it. | Publish Manuscript to Web |
| `ci show\|link\|unlink\|setup` | Publish from GitHub Actions instead of this computer: link the book's repository to it, and add the workflow that calls [availabooks/book-ci](https://github.com/availabooks/book-ci). | — |
| `ci-build --out <dir>` | What that workflow runs: `check`, then builds the book as checked out (no git, no sign-in). | — |
| `publish-interviews` | Publishes `interviews/` to EPIC. | Publish Interviews to EPIC |
| `draft list\|save\|merge\|discard` | The draft/manuscript workflow. `merge` takes `--on-conflict draft\|manuscript\|abort`. | Save / Merge / Discard Draft |
| `chapter list\|add` | List chapters, or create one (`--title` also lists it in config.json). | New chapter |
| `image list\|add\|delete` | Manage `images/` (large pictures are scaled down). | Images |
| `assessment list\|new\|show` | Manage `assessments/`. | Edit Assignment |
| `info show\|set\|unset\|hero` | Read or change config.json: title, authors, versions, TOC background. | Edit Book Info |
| `instructions [--print]` | Finds (or creates) the book's `AGENTS.md`. | Edit AI Instructions |
| `dictionary list\|add` | The book's custom spell-check words. | Spell-check "add word" |
| `audio enable\|voices\|generate\|list\|delete\|regenerate` | Narration with edge-tts. | Manage Chapter Audio |
| `audio host [status\|pages\|r2]`, `audio r2 remove\|restore` | Where readers load clips from (R2 or the book's Pages site), and the R2 copy. | Manage Audio ▸ Freeze / Unfreeze Audio |
| `access list\|add\|remove` | Who can publish the book. | Manage Book Access |
| `init --title <t>` | Turns a freshly cloned empty repo into a new book. | Initialize New Book |
| `add <repo>` | Clones a book into `./books/` and sets it up. | Add Book |
| `admin new-book\|invite\|repo` | Superuser tools (need `gh`). | Availabooks Admin |
| `login [--no-wait] [--no-browser]` | Sign in with an AvailaBooks account (email and password) in the browser. | Sign In |
| `whoami` / `logout` | Show or forget the session. | Sign Out |

`availabooks <command> --help` has the details for each. Put the command first
(`availabooks chapter list --book x`, not `availabooks --book x chapter list`).

Commands that change files (`chapter add`, `image add`, `info set`, ...) first
switch a git-backed book to your own draft branch, as the extension does, so
edits never land on `manuscript` or someone else's branch. Commands that
can't be undone (`draft discard`, `image delete`) need `--yes`; a merge
conflict stops with exit code 3 unless you pass `--on-conflict`.

Not in the CLI: the visual chapter, assignment, and book-info editors, the
audio manager's player, and the sidebar's drag-to-reorder chapter display
order (a per-author view setting in the extension; the CLI lists chapters in
file order).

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
# ...open the URL and sign in with an AvailaBooks account (email and password)...
availabooks whoami                   # exit 0 once signed in, 4 until then
```

Only an AvailaBooks account works; Google sign-in is no longer offered, and a
Google session saved before that change is signed out the next time the CLI checks it.

The session lives in `~/.config/availabooks/session.json` (mode 0600; set
`AVAILABOOKS_CONFIG_DIR` to move it), separate from the VS Code extension's.
A git-backed book needs sign-in even to build, because each author's draft
branch is named after them.
