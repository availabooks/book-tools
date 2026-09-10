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
