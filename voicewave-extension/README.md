# VoiceWave Narration for Availabooks (Chrome extension)

Narrates a **whole Availabooks book** with [VoiceWave](https://voicewave.ai) and uploads every clip straight to
Availabooks (`PUT /audio/<audioSlug>/<id>.mp3`), using **two voices**:

| Voice | Reads |
| --- | --- |
| Heading | Headings (H1–H6), note/tip/term/caution/review callouts, learning objectives |
| Body | Everything else, including figure captions |

The split matches edge-tts's `narrationRoleFor` in `tools/author/core/narration.js`, so all narration paths divide
the voices the same way. Voices are remembered per book.

This is a sister to `../narration-extension/` (Revoicer, one chapter at a time). They are separate extensions and can be
installed side by side.

## Status

Everything on the Availabooks side is copied from the Revoicer extension, which works end to end: reading chapters,
checking which clips exist, uploading and signing in.

VoiceWave's generate request was captured on 2026-11-14 and is the default (`background/settings.js`):
`POST https://space.voicewave.ai/tts` with a JSON body, and the `X-XSRF-TOKEN` header read from the `XSRF-TOKEN` cookie
(VoiceWave is a Laravel app). The response is the clip itself, except for long text: then it is
`{"async":true,"job_uuid":"…"}`, and the extension polls `/tts/history` (as VoiceWave's page does) until the entry
with that uuid has a `public_url`, and downloads the clip from there (`*.linodeobjects.com`). VoiceWave names its files `.wav`, but they are MP3, so
they upload unchanged; `background/audio.js` stops with a clear error if that ever changes.
To keep clips from sounding cut off (`generateClip` in `background/voicewave.js`):
- Text without closing punctuation, such as a heading, gets a period, because voices tend to swallow the last word
  otherwise. The clip id still comes from the page's text.
- The shared **pronunciation list** (the side panel's Pronunciations section) is applied first: each written form,
  such as `&c`, is sent as its spoken form, such as "et cetera". Matching is exact (capitals included), longest form
  first, and a form starting or ending with a letter or digit isn't matched inside a longer word. There is one list
  for every book and everyone, kept in the app's R2 (`GET`/`PUT /audio/<audioSlug>/pronunciations`; saving needs
  publish access to the loaded book). A run reloads it at most once a minute, so a saved change reaches the next clips.
  After changing a row, **Find** selects the clips that contain it; press **Start** to record them again.
- Years are sent as words ("1776" → "seventeen seventy-six", "1770s" → "seventeen seventies", "1776–1783" →
  "… to …"), because VoiceWave stumbles on them (`yearsAsWords`). Amounts such as `1,776`, `$1776` or `1776.5` are
  left alone.
- Half a second of silence is added to the end of every clip, because VoiceWave leaves only about 0.1 s after the last
  word and some players drop the final frame (`padMp3` in `background/audio.js`). A part of a long paragraph with
  another part after it (see below) gets a quarter of a second, the length of a pause between sentences.
- A paragraph longer than 120 words is narrated in parts, each a run of whole sentences in its own
  `<span class="audio-chunk" data-audio-id>` (`wrapAudioChunks` in `tools/author/core/html.js`; set
  `audioChunkWords` in the book's `config.json` to change the limit, or `0` to turn it off). Each part is its own clip.
- A clip with more than 5 words a second (at speed 1) is missing words. It is made once more, then marked failed.

The voice list is `GET https://space.voicewave.ai/voices`. Its response shape wasn't captured, so `listVoices` finds
the list and the id field (the one holding ids like `relaxed_fisherman_storyteller`) by itself. If that fails, the
error shows the start of the response, and the path and fields can be set on the Options page.

**Not yet tested in Chrome.**

## Install (unpacked)

1. `chrome://extensions` → **Developer mode** → **Load unpacked** → select this folder.
2. Copy the extension's id from its card.
3. **One-time server change:** add `chrome-extension://<id>` to the `app` Worker's `CORS_ORIGINS` environment variable
   (see `CHROME_EXTENSION_AUDIO_INTEGRATION.md` §5). This is a different id from the Revoicer extension's, so it needs
   its own entry.

## Capturing VoiceWave's requests

1. Log in to VoiceWave and open DevTools → **Network**. Tick **Preserve log** and filter to **Fetch/XHR**.
2. Generate one short clip.
3. Find the request that starts the generation, which is usually a POST containing your text. Right-click it → **Copy
   → Copy as fetch**. Also copy any request that then repeats while the clip is being made (polling), the request
   that downloads the audio, and the request that lists voices (it usually loads when the page opens).
4. Either fill those in on the extension's **Options** page, or give them to Claude to fill in the defaults in
   `background/settings.js`.

**The copies contain your session cookies or token.** Keep them out of the repo, and delete them once the settings are
filled in. The extension itself never stores them: it sends requests from your open VoiceWave tab, so your existing
login goes along. If the page sends a token from `localStorage` or a CSRF token from a `<meta>` tag in a header, use a
`{{localStorage.KEY}}` or `{{meta.NAME}}` placeholder instead of pasting the value.

## Use

1. Open any chapter of an audio-enabled book on availabooks.org, and keep that tab open (uploads go through it so
   your Availabooks sign-in goes along).
2. Open VoiceWave in another tab and log in. The extension finds that tab by itself.
3. Click the extension's toolbar icon to open the side panel, then **Load this book**. It reads `book.json` and every
   chapter, and checks which clips already exist. Clips that don't exist yet are selected.
4. Pick the **heading** and **body** voices. **Load VoiceWave's voices** fills the pickers when a voice-list request
   is set up, and **▶** plays a short sample in that voice (this uses VoiceWave credits). **Speed** (blank uses the
   Options page's) and **Notes** are also the book's own. All four are saved in the app's R2 for everyone narrating
   the book (`GET`/`PUT /audio/<audioSlug>/narration`, saving needs publish access) as soon as one changes, and Start
   saves first. Voices picked in this browser before this existed are shown for a book with nothing saved yet, and
   saved with the next change or Start.
5. Adjust the selection: **Missing / All / None / Headings / Body**, a chapter's checkbox, or individual items inside an
   expanded chapter. To change a voice for clips that already exist, select them (e.g. **Headings**) and Start.
   After fixing how a word is pronounced (for example `&c`, read "and-see" instead of "et cetera"), type it in the
   phrase box and click **Select clips with it**: only clips whose text contains it are selected (ignoring case,
   curly quotes and extra spaces), their chapters open, and each one shows its text around the match.
6. **Start.** It works through the book in order, one clip at a time, with the delay set on the Options page. The panel
   shows progress and an estimate of the time left, and beeps when a clip fails.

A whole-book run is resumable. Each item's status is saved as it changes, so if Chrome suspends the extension, or
you Pause, pressing **Start** again carries on from the next unfinished clip. The run stops by itself on errors the
next clip would hit too (logged out of VoiceWave or Availabooks, no publish access, no availabooks.org tab). Other
failures are marked and skipped. **Retry failed** re-queues them.

Text repeated in the book (e.g. a "Key Terms" heading in every chapter) has the same clip id, so it is generated once
per run and reused.

To delete clips no paragraph uses any more, use the Revoicer extension's Options page (**Prune orphaned audio**). It
works for any book.

## Files

- `background/bookNarration.js`: loads and saves one book's voices, speed and notes.
- `background/pronunciations.js`: loads, saves and applies the shared pronunciation list.
- `content/extractBook.js`: reads `book.json` and every chapter's `#audio-manifest`. The text rules are copied from
  `../narration-extension/content/extract.js`, and the voice rule from `narration.js`. Keep all three in sync.
- `background/worker.js`: loads the book, the queue, Start/Pause/Retry, selection.
- `background/voicewave.js`: sends VoiceWave's requests from its tab, with polling, download, retry and backoff.
- `background/settings.js`: the request templates (Options page) and each book's voices.
- `background/audio.js`: checks each clip is MP3 before upload.
- `background/appFetch.js`, `background/upload.js`: copied unchanged from the Revoicer extension.
- `background/state.js`: the saved job (one book).
- `sidepanel/`, `options/`: the UI.
