# Availabooks Author Tools (VS Code / Cursor)

Native build/preview/publish commands for Availabooks authors — no Python
environment and no access to `tools/system-files/` required. Builds a book's
chapters (and assessments, if any) into a static site for local preview.
Staging and publishing happen on GitHub: the book's repository runs
AvailaBooks' shared workflow ([availabooks/book-ci](https://github.com/availabooks/book-ci)),
so nothing is uploaded from your computer and no Cloudflare credential ever
reaches it. Does not shell out to Python or touch anything under `tools/`.

The build, git, deploy, and sign-in logic lives in [`../core`](../core)
(`availabooks-author-core`), which the `availabooks` CLI in [`../cli`](../cli)
shares. This folder is the VS Code UI on top of it: the sidebar wizard, the
webview editors, and the dialogs.

For the markdown conventions chapters are actually written in (callouts,
cross-chapter links, figures and captions, etc.), see
[`tools/system-files/authoring-chapters.md`](../../system-files/authoring-chapters.md)
— published at `https://availabooks-system.pages.dev/authoring-chapters.md` once
system files are next deployed, so it's readable from a book-only clone too, not
just this monorepo.

## Prerequisites

- **[Pandoc](https://pandoc.org/installing.html)** must be installed and on
  your PATH. It's used to convert chapter markdown to HTML — this extension
  shells out to the real `pandoc` binary rather than reimplementing its
  markdown engine.
- **[pandoc-crossref](https://github.com/lierdakil/pandoc-crossref/releases)**
  must be installed and on your PATH, matching your installed pandoc version.
  It's run as a pandoc filter on every chapter build to number formal figures
  and resolve figure references — see "Formal figures" below.
- **The book set up to publish from GitHub**, for "Stage Preview Online" and
  "Publish Manuscript to Web": its `.github/workflows/publish.yml` calls
  `availabooks/book-ci`, and its repository is linked to the book. A book
  owner does this once with `availabooks ci setup` and `availabooks ci link`.
  You need publish access to the book (and the `publish-book` permission).
- **Git** must be installed and on your PATH for a book that has its own git
  repo (the normal case) — used for the draft/manuscript workflow (see
  "Version Control" below).
- Your book folder, opened as the VS Code workspace: `config.json` plus the
  chapter files in `chapters/`, and optionally an `assessments/` folder.

## Install

From this folder:

```bash
npm install
npm run package
```

Then in VS Code: **Extensions view → "…" menu → Install from VSIX…** and
pick the generated `.vsix`. Bump `version` in `package.json` first, or the
new package overwrites the last release's `.vsix`.

Use `npm run package`, not `npx vsce package` directly: `npm install` links
`../core` into `node_modules` as a symlink (so edits to core show up right
away while developing), and vsce can't package a symlink that points outside
the extension. The script installs a real copy of core, packages, then puts
the symlink back.

## Use

### Starting a brand-new book

An admin creates the book's GitHub repo — **private** (it'll hold
assignment answer keys), empty or with just a README — and adds you as a
collaborator. From there, everything else happens through this extension —
no manual `git clone` needed either way:

- **Opening the book on its own** (nothing else open in VS Code): open an
  empty folder and clone into it yourself, or use VS Code's own "Git:
  Clone" command, then open that folder. Since there's no `config.json`
  yet, the "Availabooks" panel (see below) shows an **Initialize New Book**
  button instead of the usual wizard.
- **Adding it to a workspace that already has other books open**: click the
  book picker at the top of the panel and choose **Add Book…**. Enter the
  repo name (assumed to be under the `availabooks` GitHub org unless you
  give a full `owner/repo` or URL) and it clones straight into that
  workspace's `books/` folder.

Either way, once it's cloned: click **Initialize New Book** (or, via "Add
Book…", you're taken straight into the same prompt), sign in if prompted
(Author Tools need an AvailaBooks account, email and password; a Google
sign-in isn't accepted),
and enter the book's title. Its slug is always the repo's own name (the
folder it's cloned into) — not something you type separately, so there's
exactly one name to keep straight for a book. This scaffolds `config.json`,
a first chapter, and a starter `AGENTS.md` (instructions for AI assistants
working on this book; see "Book-specific instructions" in
`authoring-chapters.md`) with a one-line `CLAUDE.md` that imports it. The
starter tells the first AI session to interview you about the book (title,
description, number of chapters, the class it supports and its length in
weeks, and how AI should be used) and then create a summary file for each
chapter, filling in `AGENTS.md` from your answers. It also makes the book's first commit (on both your own draft
branch and `manuscript`), and registers the book with Availabooks with you
as its first publish-access owner. "Add Book…" also works for a book that
already exists and is just new to your machine — pick it up with no
prompts, and start editing.

From then on, the book behaves like any other — use **Edit Book Info** to
add co-authors/details, **AI Instructions** (under Edit → Book) to view and
edit the book's `AGENTS.md`, and **Manage Book Access** to add co-authors'
publish access.

### Comprehension prompt

In **Edit Book Info**, the **Reader Tools** card has a **Show the "Comprehension
Prompt" button** checkbox (config.json's `comprehensionPromptEnabled`). When it's
on, every chapter ends with a **Comprehension Prompt** button. It copies a prompt
with the chapter's text that students paste into their own AI assistant, which
then quizzes them on the chapter one question at a time. Like audio, it takes
effect the next time you stage or publish.

### Audio narration

Audio is off until you turn it on for a book. In **Edit Book Info**, the
**Audio Narration** card has an **Enable audio narration** checkbox (config.json's
`audioEnabled`), the two edge-tts voices (one for headings, callouts and
learning objectives, one for body text), and the speaking rate. Click **Save**.

Turning audio on takes effect the next time you stage or publish, because that's
when each paragraph gets its audio id.

A paragraph longer than 120 words is narrated in parts of whole sentences, each
its own clip, so a listener can skip within it and the highlight follows along.
To change the limit, set `audioChunkWords` in config.json (`0` keeps every
paragraph as one clip). Changing it gives the long paragraphs new clip ids, so
they need recording again. So stage or publish once more, then record them with
**Manage Chapter Audio**. If you open it on a book without audio, the error has
an **Enable Audio** button that turns it on and offers to restage.

To record or fix clips, use **Manage Chapter Audio** (under Manage Audio, or
**Availabooks: Manage Chapter Audio…** in the Command Palette). It works only
while the audio is unfrozen (see below). Pick the site
and chapter, and a panel lists every narrated paragraph with whether it has
audio and a player for the ones that do. Check the rows you want (**Select ▸
Missing** picks every paragraph without a clip), then click
**Regenerate selected** to re-record them with the book's voices, or **Delete
selected** to remove the clips. Clips are shared by id between the staged and
published sites, so deleting one removes it from both.

#### Freezing audio

The **Manage Audio** group in the sidebar shows whether the book's audio is
frozen, with one button to change it:

- **Unfrozen** (the default) is the editable form. Readers load clips from R2,
  and **Manage Chapter Audio** can record, re-record and delete them. Each clip a
  reader plays costs a little.
- **Freeze Audio** makes the audio available in its stable form, served from the
  book's own Pages site, where playing it costs nothing. It checks that every
  clip the published pages use is recorded, then publishes the book with its
  clips copied into the site (`audio/<id>.mp3`). Clips are downloaded once into
  `local/audio-cache/<book>` and reused by later builds. Manage Chapter Audio is
  turned off while the audio is frozen.
- **Unfreeze Audio** puts the audio back in its editable form. It copies back
  into R2 any clip R2 no longer has (from the book's site), then publishes the
  book so its pages load clips from R2 again.

Freezing keeps the R2 copy, so unfreezing is quick. To save R2 storage, the CLI
can remove it (`availabooks audio r2 remove --confirm <book>`) once the book is
frozen; Unfreeze Audio restores it. The setting is kept by the app, not
config.json, so every author's publish uses it. **Edit Book Info** shows it.

### The wizard

Open your book folder, then look for the **Availabooks book icon in the
activity bar** (the vertical bar on the left edge of the window). Click it to
open the "Availabooks" panel — a small wizard, not just a list:

1. Pick a task: **Edit**, **Version Control**, **Preview**, **Publish**,
   **Manage Audio**, **Manage Access**, or **AI Prompts**.
2. Click a button. Output streams live into the panel's log pane, with a
   status line at the top of it.

For a book with its own git repo (the normal case), signing in switches you
onto your own **draft** branch (`draft-<your-name>`) for all editing — you
never edit the shared manuscript directly. Task reference:

- **Edit** → four collapsible sub-sections:
  - **Book** → opens the book info editor (title, authors, versions, ...).
  - **Chapters** → every chapter markdown file; click one to open it as raw
    text, or the book icon next to it to edit visually. **+** creates a new one.
  - **Assignments** → every `assessments/*.json` file, by title, opening a
    structured editor. "Save & Publish" there merges your draft into the
    manuscript (see Version Control below) and publishes it. **+** creates a
    new one.
  - **Images** → every file in the book's `images/` folder; click one to
    preview it, or the trash icon to delete it. **+** picks a file from disk
    to add — anything wider or taller than 2000px is downscaled to fit
    automatically. To actually use an image in a chapter, open that chapter
    visually and use the toolbar's **Image** button, which can insert one of
    these or upload a new one on the spot — see "Formal figures" below.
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
- **Preview** → pick a branch (the manuscript, your own draft, or any
  co-author's draft), then:
  - **Build Preview** always builds the whole book.
  - **Open Preview Locally** opens that branch's `index.html` with the "Live
    Server" extension. Pick a version too, for a book with more than one.
  - **Stage Preview Online** saves your draft (when staging it) and pushes
    the branch to a `stage-*` branch, which GitHub builds and deploys as a
    preview, for example `https://stage-manuscript.book-<slug>.pages.dev` or
    `https://stage-<your-name>.book-<slug>.pages.dev`. It waits for the run
    (usually 2-4 minutes). Anyone with the link can view it, so it's a way to
    share a preview with co-authors or reviewers. It never changes
    `availabooks.com/<slug>`.
- **Publish** → **Publish Manuscript to Web** pushes a fresh commit to the
  shared `manuscript` branch, which GitHub builds and makes live at
  `availabooks.com/<slug>`, and waits for the run. Only the manuscript can be
  published, so a draft has to be merged first.
- **Manage Access** → add or remove who can publish this book.
- **AI Prompts** → click a ready-made prompt to copy it to your clipboard, for
  pasting into an AI coding session about this book.
- **Admin Tools** (book-and-gear icon) → only appears when your Availabooks
  account has the `superuser` permission (reported by `/api/auth/me`). It
  needs the [GitHub CLI](https://cli.github.com/) signed in (`gh auth
  login`) as someone who can create repos in the `availabooks` org.
  - **New Availabook…** asks for the title, slug, author names, the
    author's Availabooks email and (optionally) GitHub username, and
    private/public. It then creates `github.com/availabooks/<slug>` and
    writes a stub into `books/<slug>/`: `config.json` plus a Chapter 1 that
    says "Coming soon." It pushes the stub as `manuscript`, registers the
    book in the catalog with the author as owner, invites their GitHub
    account, and selects the new book.
  - For the selected book, **Invite to Repo** gives a GitHub user write
    access, and **Open on GitHub** opens the repo in your browser.

  The same three actions are in the Command Palette as **Availabooks Admin:
  …** for superusers only. Hiding them is just for convenience: GitHub
  and the app API still check every action against your own permissions.

A book with no git repo of its own keeps the older, simpler behavior: no
draft/manuscript distinction, no sign-in required to edit, one flat preview.

### Formal figures

The chapter editor's **Image** popover has a **Caption** field and a
**Figure** checkbox. Leave the checkbox off for a plain illustrative
image (still gets a caption/figcaption if you give it one, just never a
number). Check it, and the image gets a pandoc-crossref id — auto-suggested
from the caption, editable in the field that appears — so a build numbers it
("Figure 1", "Figure 2", ...) and makes it referenceable from anywhere else
in the same chapter. Figure numbers restart in each chapter, same as this
tool's section numbers (each chapter is its own pandoc run).

To point back at one, use the toolbar's **Figure ref** button — it lists
every formal figure already in the chapter you're editing (a figure only
needs to exist earlier in the same file to show up; order doesn't matter).
It inserts a small chip that becomes "Figure N" (linked to the figure) once
the chapter is built; in the editor itself it just shows the figure's
caption, since the real number only exists after a pandoc-crossref build.

The same actions are also available from the Command Palette (Ctrl/Cmd+Shift+P,
type "Availabooks") if you prefer that over the panel — both drive the same
underlying code.

### Spell checking

The chapter editor underlines words it doesn't recognize. Click one for
suggestions, or to **Ignore** it for the rest of this session, or **Add to
Dictionary** to accept it for good. Added words go into `dictionary.json` at
the book's root, alongside `config.json` — commit it like any other file so
every co-author gets the same accepted words (useful for the proper nouns,
place names, and period terms a general English dictionary won't know).

## Develop without installing

Open this folder in VS Code — not the whole `availabooks` repo, this folder
specifically, since `.vscode/launch.json` only applies to the open workspace's
own root — and press **F5** (Run and Debug → Run Extension). It opens an
Extension Development Host with `books/sql` as its workspace, with only this
extension active in it. Run `npm install` in `../core` and here first.

Tests for the core modules are in `tools/tests/author/`:

```bash
node --test tools/tests/author/*.mjs
```
