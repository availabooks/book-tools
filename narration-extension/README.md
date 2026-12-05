# Availabooks Narration Assistant (Chrome extension)

Reads a published chapter's narratable paragraphs straight off
availabooks.org, drives Revoicer to generate one audio clip per paragraph,
and uploads each clip directly to Availabooks — no local file juggling, no
rebuild. Full server-side contract this implements against:
`../../CHROME_EXTENSION_AUDIO_INTEGRATION.md`.

## Alternative: fully automated edge-tts narration (VS Code)

The Author Tools VS Code extension has a hands-off alternative to this
extension: **Availabooks: Generate Chapter Audio (edge-tts)…** (also the
"Generate Chapter Audio" button under Publish in the sidebar). It reads the
same published `#audio-manifest`, voices each element with the
[edge-tts](https://github.com/rany2/edge-tts) CLI and PUTs the clips to the
same `/audio/<slug>/<id>.mp3` endpoint. It doesn't need a browser, Revoicer
or a `CORS_ORIGINS` change.

- **Prerequisite:** `pip install edge-tts`. If the `edge-tts` executable
  isn't on PATH, the extension falls back to `python -m edge_tts` or
  `py -m edge_tts`.
- **Two voices per book**, saved in `config.json` as
  `"narration": { "headingVoice", "bodyVoice", "rate" }`:
  - **Heading voice:** headings, the note/tip/term/caution/review callouts
    and the learning objectives.
  - **Body voice:** everything else, including figure captions.
- **Modes:** "Only paragraphs without audio" (the default) or "Regenerate
  every paragraph". To re-voice clips that already exist after changing
  voices, use "Regenerate every paragraph".
- **Published or staged:** once a branch has been through **Stage Preview
  Online**, the command offers its `*.pages.dev` preview as well as the
  published site.
  - Clip ids are content hashes in one per-book folder, so clips made from
    the staged manuscript are used as-is when it's published. Paragraphs
    edited in between just need a "missing only" run.
  - The preview's player loads clips from the same place the published
    site does, so it works too.
  - Don't prune until you've published: prune only keeps clips that
    *published* chapters use.
- Source: `tools/author/core/narration.js`. Its text rules are a port of
  `content/extract.js`, so keep the two in sync.

## Status

Everything on the Availabooks side works end-to-end (extraction, upload,
auth). Revoicer's selectors are filled in from a saved copy of Revoicer's
own page (see `background/revoicerSettings.js`'s defaults) but have **not
yet been live-tested against a real generate → upload run** — confirm the
full loop works before relying on it for a real chapter.

## Install (unpacked, for development)

1. `chrome://extensions` → enable **Developer mode** → **Load unpacked** →
   select this folder.
2. Copy the extension's id shown on its card.
3. **One-time server config change, not code**: that id's origin
   (`chrome-extension://<id>`) must be added to the `app` Worker's
   `CORS_ORIGINS` environment variable before any upload will succeed — see
   `CHROME_EXTENSION_AUDIO_INTEGRATION.md` §5. This is the one step that
   isn't self-service from the extension; flag it to whoever manages the
   `app` Worker's env vars.

## Step 1: selector discovery (Revoicer) — done, needs live verification

These are already filled in as `background/revoicerSettings.js`'s defaults,
read from a saved copy of Revoicer's `/speak` page:

| Field | Value | Notes |
|---|---|---|
| Revoicer origin | `https://revoicer.app` | the app itself, not `revoicer.com` (marketing/purchase site) |
| Text input selector | `#quill-0 .ql-editor` | a Quill contenteditable, not a plain textarea — the automation uses `execCommand('insertText')` to type into it, since directly setting `textContent` doesn't reliably sync Quill's internal state |
| Generate button selector | `#generate_now` | an `<a href="">`, not a `<button>` — its own JS handler is expected to `preventDefault()` |
| Result mode | `download-href` | each new clip prepends a card to `#generated_row` |
| Result element selector | `#generated_row .download_voice_button` | that card's download link — its `href` is a directly-fetchable S3 MP3 URL, no auth needed |

Still to verify live (only confirmed against static HTML, not a real
generate → upload run):
- That `execCommand('insertText')` actually reaches Revoicer's own submit
  logic (i.e. Revoicer reads the paragraph text from the DOM at
  generate-time, not from an internal Quill Delta model that a raw DOM edit
  might not update).
- That clicking `#generate_now` doesn't fall through to a real page
  navigation (it's an anchor with `href=""`) if its click handler doesn't
  fire for some reason.
- Timing — `timeoutMs` defaults to 90s since some voices (Gemini-platform
  ones) render slower.

If you need to change any of this, it's all editable on the extension's
**Options** page. The default Revoicer origin (`https://revoicer.app`) and
audio host (`https://revoicer.s3.amazonaws.com`) are in the manifest's
`host_permissions`, so they need no grant. If you change either to a
different origin, click **Grant access to this origin** there (a one-time
permission prompt — Chrome requires it before the extension can run anything
on that origin).

## Use

The extension lives in Chrome's **side panel** (not a popup) since a batch
run means switching between the availabooks.org tab and the Revoicer tab —
a popup would close every time focus left it. Click the extension's toolbar
icon once to open the panel; it stays open across tab switches for the rest
of the browsing session.

1. Open a chapter page on an audio-enabled book (e.g.
   `https://availabooks.org/interpretation/1.html`).
2. Open a Revoicer tab, signed in, ready to accept text.
3. In the side panel, click **Extract this chapter** (reads
   `#audio-manifest`, one entry per narratable paragraph).
4. Switch to the Revoicer tab, click **Use this tab as Revoicer** (the
   panel is still open — no need to reopen anything).
5. Click **Start**. It runs unattended: generate → upload → next paragraph,
   with a configurable delay between them (Options page).
6. Watch progress live in the panel; **Pause**/**Retry failed** as needed.

Uploaded clips are live immediately — reopen the chapter page (or its
existing narration player) to hear them, no rebuild required.

## Pruning orphaned clips

Editing a paragraph's wording changes its id, orphaning its old clip in R2
forever unless something removes it. The Options page has a **Prune orphaned
audio** section for this — enter a book slug, click **Check for orphaned
clips**, review the list, then confirm the delete. See
`../../AUDIO_PRUNE_TOOL.md` for the full walkthrough and how it's wired up.

## Why it's structured this way

- **No local downloads.** Earlier design assumed downloading clips to
  `Downloads/` for manual copying into `books/<slug>/audio/<chapterId>/`.
  That's obsolete now that clips upload straight to R2 via
  `PUT /audio/<slug>/<id>.mp3` and appear immediately — see
  `background/upload.js`.
- **No chapter-id/paragraph-number bookkeeping.** Paragraph ids are stable
  content hashes already baked into the page (`#audio-manifest`,
  `tools/author/core/html.js`'s `paragraphHashId`), so the extension just
  reads and reuses them — no guessing at numbering or hostname→slug maps.
- **Auth is just the browser's existing cookie.** The app's session cookie
  is Partitioned, so Chrome only sends it when the top-level site is
  availabooks.org — never on a fetch from the extension's service worker.
  Uploads and prunes therefore run inside an open availabooks.org tab
  (`background/appFetch.js`, `credentials: "include"`), so keep a chapter
  tab open during a run. There's no sign-in flow to build into
  the extension (contrast `tools/author/core/authClient.js`'s VS Code
  magic-link flow, which exists only because a VS Code extension has no
  browser cookie jar to inherit from).
- **Resumability is just persisted per-item state**, not a scheduling
  system. MV3 service workers can be suspended mid-batch (e.g. during a long
  inter-paragraph delay); every item's status is written to
  `chrome.storage.local` as it changes, so if that happens the fix is
  "click Start again in the side panel" — it resumes at the first pending
  item rather than restarting the chapter.

## Files

- `content/extract.js` — reads `#audio-manifest` + paragraph text on an
  Availabooks chapter page.
- `background/worker.js` — job queue/orchestration (extract → generate →
  upload, one paragraph at a time).
- `background/revoicer.js` — the Revoicer automation, injected per-paragraph
  via `chrome.scripting.executeScript` (no persistent content script needed
  for an origin only granted at runtime).
- `background/upload.js` — the `PUT`/error-handling against
  `app.availabooks.org`.
- `background/prune.js` — finds a book's currently-referenced audio ids and
  calls the prune endpoint to remove orphaned clips (see
  `../../AUDIO_PRUNE_TOOL.md`).
- `background/revoicerSettings.js` / `options/` — the configurable selectors
  from Step 1, plus the prune-orphaned-audio UI.
- `sidepanel/` — extract/start/pause/retry UI, live progress. Runs as a
  Chrome side panel (not a popup) so it stays open while switching tabs.
