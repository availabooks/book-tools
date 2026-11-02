# Writing and editing Availabooks chapters

For a Claude Code session asked to write, edit, or extend a chapter in an existing
Availabooks book (`books/<slug>/chapters/*.md`). This is about ongoing authoring —
for bringing a brand-new public-domain book into the repo, see
`IMPORTING-PUBLIC-DOMAIN-BOOKS.md` in the monorepo root instead; the two overlap on
some conventions but that one is scoped to the one-time import pipeline.

Chapter markdown is **Pandoc markdown with a small set of house conventions**,
authored either by hand or through the "Availabooks" chapter editor (a WYSIWYG panel
in the `tools/author-tools` VS Code extension). Where a convention below has a sharp
edge if hand-typed, that's called out explicitly — prefer the editor for those.

## The book folder

```text
books/<slug>/
  AGENTS.md        instructions for AI assistants, for this book only
  CLAUDE.md        one line: @AGENTS.md
  config.json
  chapters/
    01-some-slug.md
    02-another-slug.md
  images/
    some-figure.png
```

- `config.json`'s `versions.<name>.chapters` array declares each chapter's `id`,
  `title`, and published `filename` (e.g. `"4.html"`). `id` just needs to be a unique
  **suffix** of that chapter's `.md` basename — `"introduction"` matches
  `01-introduction.md`. This `id` is what `.book-link` references and `config.json`
  itself key off of; renaming a chapter file without updating a stranded `id` breaks
  both silently (the chapter editor's own rename field warns about this).
- **Never write a real `# H1`** in a chapter body — the build injects its own
  top-level heading from `config.json`'s chapter `title`. Start straight into prose or
  a `##` section.
- `##` (H2) headings become that chapter's sub-navigation entries and get
  auto-numbered at build time (`pandoc -N --number-offset=<chapterNumber>`) — so a
  chapter's H2s render as "4.1", "4.2", etc. Don't number them yourself. Use them
  generously for anything a reader would want to jump straight to.
- Images referenced from chapter markdown live in the book's own `images/` folder and
  are written as `images/<fileName>` (relative, no leading `./` or `/`) — see
  "Images and figures" below. (An older convention in some imported books hotlinks
  external URLs directly instead; don't use that for new content.)

### Book-specific instructions (`AGENTS.md`)

Every book has its own `AGENTS.md` in its root, with instructions for AI assistants
that apply to that book only. **Read it before writing or editing anything in the
book.** Where it and this guide disagree, `AGENTS.md` wins for that book.

- It's the place for anything true of one book and not the platform: who the book is
  for, its tone, its terminology, how its chapters are structured, its running cases
  or examples, which files are reference material (outlines, case data), and things
  never to do.
- `CLAUDE.md` next to it contains just `@AGENTS.md`, so Claude Code loads the same
  file other assistants (Cursor, Codex, Copilot) read. Keep it that one line, and put
  everything in `AGENTS.md`.
- Initialize New Book creates both files with a short starter `AGENTS.md`. If a book
  is missing them, create them the same way.
- A brand-new book's starter `AGENTS.md` opens with a "Start here" section: interview
  the author (title, description, number of chapters, the class it supports and how
  many weeks that runs, and how AI should be used in the book), then create one
  chapter file per planned chapter holding just a summary of what it will cover.
  Follow it before anything else, and delete the section once it's done.
- When an author gives you a rule that should hold for the whole book ("always call
  them *learners*", "every chapter ends with a summary"), offer to add it to that
  book's `AGENTS.md` so the next session follows it too.
- Neither file is published. The build reads only `chapters/`, `assessments/` and
  `images/`, so other working files (an outline, a `reference/` folder) can sit in
  the book root as well. Mention them in `AGENTS.md` so assistants know they exist.

## Footnotes

Standard Pandoc footnotes, scoped to one chapter: `[^1]` inline, `[^1]: definition
text` grouped at the bottom of the *same* chapter file (after a `---` thematic break
if there's other trailing content). Renumber locally per chapter (1, 2, 3, ...), not
against the source's global numbering. The chapter editor's footnote tool keeps a
footnote's definition text inline at its point of use and renumbers everything in
document order on save — hand-editing is fine too, just keep every `[^n]` paired with
exactly one `[^n]:` in the same file.

## Callout boxes

A pandoc fenced div, `::: {.class} ... :::`, tagged with one of these classes:
`learning`, `objectives`, `term`, `note`, `tip`, `caution`, `review`. For example:

```markdown
::: {.note}
> A useful test for telling first and third person apart in the moment: ...
:::
```

The house convention for a chapter's opening objectives box is a `.learning` div
titled "Learning Objectives" wrapping a nested `.objectives` div with a numbered
list — used in every chapter of the 18ce book:

```markdown
::: {.learning}
Learning Objectives

::: {.objectives}
1. First objective.
2. Second objective.
:::
:::
```

(The chapter editor's toolbar has a one-click "🎯 Objectives" button that inserts
this exact shape pre-filled with three placeholders.)

A div can also carry arbitrary attributes beyond a class, e.g. an AI-conversation
block: `::: {.ai-conversation prompt="Write a SQL statement..."} ... :::` — the
`prompt` text becomes a clickable "send to AI" affordance on the block's first
blockquote at build time.

## Conversation practice

The preferred home for a spoken practice scenario is the public library at
[conversations.availabooks.com](https://conversations.availabooks.com): build it on the Create page (your own
AI can help), publish it, and link to its `/s/<id>` page from the chapter. Learners get the same prompt,
results card, and history there, plus reviews. The in-book block below is still available when a scenario
belongs inside the chapter.

A `.conversation` div sets up a spoken role-play between the reader and the reader's
own AI assistant (ChatGPT, Claude, Gemini, Meta AI, or any other with a voice mode).
Add `_$_import: conversation` to the chapter's front matter. The block builds a prompt
from its settings. The reader pastes the prompt into their assistant, holds the scene
by voice, types "results", and pastes the assistant's results card back into the
block. The block then shows a score and comment for each criterion and keeps past
attempts in the reader's synced storage. The platform makes no server or AI calls
for any of this.

```markdown
::: {.conversation #minutemen language="18th-century English" place="A farm in rural Connecticut" date="May 30, 1775" ai-role="Josiah, a neighbor eager to enlist" learner-role="A young man not yet decided" ends="end scene"}

::: scene
What the scene is about: the situation, and what the two speakers disagree over.
:::

::: speech
- How the assistant's character should talk, one habit per item.
:::

::: evaluate
- **Historical argument**: what to look for.
- **Period idiom and structure**: what to look for.
:::

::: notes
Optional extra instructions for the assistant, such as what its character knows.
:::

:::
```

- The `#id` is required and must be unique in the book. Saved results are keyed by
  it, so renaming it starts the reader's history over.
- Write the `scene` and `notes` in the third person ("Two neighbors argue…",
  "Josiah knows…"). The reader sees them, but they also go into the prompt, where
  "you" would mean the assistant.
- Every attribute is optional. A missing one is left out of the prompt. `ends` is the
  phrase that ends the scene and defaults to "end scene".
- The optional `speech` list goes into the prompt as "How your character speaks", and
  the assistant also judges the reader by it. Use it to head off the assistant's
  stage-archaic habits; without it, assistants tend to overdo *thee* and *thou*.
  Readers don't see it in the block, only in the prompt.
- The prompt already warns the assistant that the reader's words come through
  speech recognition. Speech recognition turns unfamiliar words into modern
  look-alikes (*aye* arrives as "I"), so list the likely ones for your scene in
  `notes`, as the 18ce chapter 10 scene does.
- Each `evaluate` item is one criterion. Its bold lead is the criterion's name, and
  the rest says what the assistant should look for. Without an `evaluate` div, the
  assistant scores use of the language and staying in character.
- Without JavaScript, the block reads as a plain scene description.

The results come from the reader's own assistant, so they are practice feedback, not
a grade. Readers can edit or invent them.

## Interview practice

An `.interview` div sets up an interview that the reader *conducts*: their own AI assistant
plays the person being interviewed (a client, a witness, a historical figure), the way
[epic.availabooks.com](https://epic.availabooks.com) practice scenes work. Add
`_$_import: interview` to the chapter's front matter. The reader copies the prompt, runs the
interview in their assistant (typed or by voice), types `(OOC) Debrief`, and pastes the
debrief card back. The block shows a score per criterion plus what they did well, what to
work on, the facts they never drew out, claims to check, and questions to be ready for, and
keeps past attempts in synced storage. Like `.conversation`, it makes no server or AI calls.
The Business Law book's chapter 6 (*Lucy v. Zehmer* napkin deal) is a full example.

```markdown
::: {.interview #napkin-deal interviewee="Dale Pruitt, a small-business owner" learner-role="A business student interning at a law office" place="A law office conference room" date="October 28, 2026"}

::: situation
What is going on when the interview starts, in the third person. Shown and sent to the AI.
:::

::: interviewee
You are Dale Pruitt… Who the AI plays: history, views, worries, how they talk.
:::

::: reveal
- A fact the interviewee shares only when the reader asks about it.
:::

::: record
The case or source material. It overrides the assistant's own memory of it.
:::

::: prepare
Study notes for the reader: how to run the interview, what to watch out for.
:::

::: evaluate
- **Fact-gathering**: what to look for.
:::

::: debrief
What the debrief should pay most attention to.
:::

:::
```

- The `#id` is required and must be unique in the book. Saved debriefs are keyed by it.
- What the reader sees: the attributes, `situation`, `prepare`, and the `evaluate`
  criteria. `prepare` never goes into the prompt.
- `interviewee`, `reveal`, `record`, and `debrief` go only into the prompt, and `css.css`
  hides them until the script runs, so readers don't glimpse what the interviewee is
  holding back. (A reader who opens *See the prompt* can still read them.) Write
  `interviewee` to the assistant ("You are…").
- `reveal` is what makes it an interview: the assistant gives each fact only to a
  question aimed at it, and the debrief lists any the reader never drew out.
- Every part is optional. Without `evaluate`, the debrief scores Questioning, Listening,
  Explaining, Accuracy, and Closing.
- Don't put `#` headings inside the block: they would land in the chapter's table of
  contents. Use bold leads instead.

## Tutor lessons

A `.tutor` div turns a tool on the page into a narrated lesson. A cursor moves around
the tool, types and clicks for real, and a voice explains each step, while a movie bar
underneath lets the reader play, pause, scrub, change speed, and take over at any
point to try it themselves. The first tool that supports it is the code editor
(`_$_import: monaco`).

Put the div right after the block it teaches. The lesson is a YAML list of steps:

````markdown
```{.code environment="browser"}
// Write a function called add
```

::: {.tutor}
- say: "Let's write a function that adds two numbers."
- type: { text: "function add(a, b) {\n  return a + b;\n}" }
  say: "We start with the function keyword, then name it add."
- point: { line: 2 }
  say: "This line hands the sum back to whoever called add."
- type: { text: "console.log(add(2, 3))" }
  say: "Now call it."
- run: {}
  say: "Press Run and watch the console."
:::
````

- Every step needs a `say`: the line that is spoken and shown as a caption. A step
  has at most one action besides it, and that action is optional.
- `wait: 1500` pauses for that many milliseconds. Every other action belongs to the
  tool, so what is available depends on the tool.
- The lesson belongs to the block just before it. To attach it elsewhere, write
  `::: {.tutor target="#some-id"}`. A tool can have only one lesson.
- Several tools on a page can each have a lesson. Each gets its own movie bar, and
  starting one pauses any other.
- The reader can pause at any time and edit the tool. **Undo my work** puts it back
  the way the lesson has it at that point, so the lesson can carry on cleanly.

**Code editor actions**

| Action | What it does |
| --- | --- |
| `type: {at, text}` | Types `text` where `at` says. Left out (or `newline`), it starts a fresh line at the end of the code. Other places: `end` (the very end, continuing the last line), `start`, `{line: 3, col: 5}`, or `{after: "some text"}`. |
| `point: {line, col}` | Moves the pointer to a spot in the code without changing it. |
| `select: {lines: [2, 4]}` | Selects lines (or `{from, to}` positions). |
| `replace: {find, text}` | Selects `find`, then types `text` over it. |
| `run: {}` | Presses the block's real Run button and waits for the output. |
| `pickFunction: name` | Chooses the function the Run button calls. |
| `reset: {}` | Presses Reset, which puts the starting code back. |

**Narration.** Each `say` is voiced when you build the book, using the
`en-US-AndrewMultilingualNeural` voice, and uploaded to the book's audio. Set
`narration.tutorVoice` in `config.json` to use another edge-tts voice (`narration.rate`
sets the speed). This needs edge-tts installed (`pip install edge-tts`) and you signed
in to publish. A line is only voiced again when its wording changes. Without audio the
lesson still plays, silently, with the same timeline, and the movie bar shows a "no
narration" badge.

**Adding a new tool** takes an adapter: the tool's module calls
`window.availaTutor.registerAdapter(name, { match, attach })` (see the comment at the
top of `tutor.js`, and the end of `monaco.js` for a worked example). The adapter says
how to point at things, what its actions do, and how to save and restore the tool's
state. If the page loads the tool before `tutor.js`, push `[name, adapter]` onto
`window.availaTutorQueue` instead.

## Cross-chapter references

```markdown
[Building a Persona from the Ground Up](building-the-persona){.book-link}
```

The link text is whatever you want displayed; the href is a bare chapter **id**
(matching `config.json`'s `versions.<name>.chapters[].id`), not a URL, tagged with
`.book-link`. At build time this gets rewritten to that chapter's real filename plus
an anchor, prefixed with "Chapter N. Title" — and if the link text already equals the
target's title, the redundant repeat is dropped automatically. A `.book-link` whose
href doesn't match any declared chapter id is left untouched (silently broken), so
double-check the id against `config.json` after adding one by hand.

## Images and figures

A plain, uncaptioned image:

```markdown
![](images/some-photo.jpg)
```

Give it visible alt text and it becomes a captioned (but unnumbered) figure —
Pandoc's `implicit_figures` extension wraps any image that's alone in its own
paragraph, with non-empty alt text, in a `<figure>/<figcaption>`:

```markdown
![A short caption for this image.](images/some-photo.jpg)
```

### Formal (numbered, cross-referenced) figures

Add a `#fig:<id>` attribute right after the image to make it a **numbered** figure,
built via the [pandoc-crossref](https://github.com/lierdakil/pandoc-crossref) filter:

```markdown
![The old ledger, showing double-entry accounts.](images/ledger.png){#fig:a1b2}
```

Pandoc-crossref itself numbers this "Figure 1" (restarting at 1 every chapter, same
as section numbers — each chapter is its own separate pandoc invocation), but the
static-site build then prefixes that number with the chapter it's in, so it actually
renders as "Figure 6.1: The old ledger..." in chapter 6, "Figure 1.1" in chapter 1,
and so on. Reference it from anywhere else in the *same* chapter with:

```markdown
As shown in [@fig:a1b2], double-entry bookkeeping was standard.
```

which renders as a real hyperlink reading "fig. 6.1" pointing back at the figure.

**Strongly prefer the chapter editor's Image tool for anything formal-figure
related**, rather than hand-typing `{#fig:...}`. The id must be a single token with
no whitespace or punctuation — `{#fig:Some FIle}` (a space) doesn't error, it
silently breaks: Pandoc rejects the *entire* attribute list as malformed and leaves
literal, broken text (`{#fig:Some FIle}` verbatim) in the built page, with the figure
reverting to a plain unnumbered image and any `[@fig:Some FIle]` reference resolving
to nothing. The editor auto-generates a safe 4-character id and lets you insert a
reference by picking the figure's caption from a list, rather than typing the id
anywhere. If you must hand-type one, keep it to lowercase letters, digits, and
hyphens only.

### Referencing a figure in another chapter

The "Figure ref" popover's chapter dropdown isn't limited to "This chapter" — pick
any other chapter first, then pick one of its figures, the same way you'd pick a
figure in the current chapter. This produces a real link that jumps to the target
chapter's page and lands on the right figure, reading "fig. 3.2" the same way a
same-chapter reference does. Don't hand-type this form: unlike a same-chapter
`[@fig:a1b2]`, it isn't pandoc-crossref citation syntax (pandoc-crossref can only
resolve a label within its own chapter's single pandoc invocation) — it's a plain
link tagged `{.figure-link}` that the static-site build resolves in a second pass,
once every chapter (including the target) has been built and its figures' real
numbers are known.

## Building and previewing

Use the "Availabooks" panel's **Build Preview** (or the Command Palette equivalent)
after saving chapter edits — it doesn't auto-rebuild on save. **pandoc-crossref must
be installed and on PATH, matching your pandoc version exactly** (release binaries
are pinned to a specific pandoc + pandoc-types version — see
[pandoc-crossref's releases](https://github.com/lierdakil/pandoc-crossref/releases)),
or *every* chapter build fails outright, not just ones with figures — the filter runs
unconditionally on every chapter.
