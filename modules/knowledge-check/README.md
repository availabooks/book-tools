# knowledge-check

The AvailaBooks voice tutor: a tutor that asks the reader questions about the chapter they
just finished, by voice or by typing. It is the paid tab of RECAP
([`system-files/dev/recap.js`](../../system-files/dev/recap.js)). RECAP runs with the reader's
own AI for everyone. For readers holding the app's `hosted_ai` entitlement (paid AvailaBooks
accounts), or in a course on its own Cloudflare account, it adds an "AvailaBooks tutor" tab.
That tab loads this bundle and calls `window.knowledgeCheck.mountInto(tab, blockId)`. The
bundle no longer mounts anything by itself.

**This project is the source.** It builds to
[`system-files/dev/knowledge-check.js`](../../system-files/dev/knowledge-check.js), which is
generated and committed. Edit here, never there.

```sh
cd tools/modules
npm install        # once, for every module
npm run build      # writes system-files/dev/knowledge-check.js (+ .map)
npm test           # unit tests, a jsdom mount test, and a check that the bundle isn't stale
```

Why the output is committed: book builds and the `dev` → `stable` promotion copy files out of
`system-files/` without running a build. `test/build.test.mjs` rebuilds in memory and fails if
the committed file differs, so a forgotten rebuild or a hand edit can't land.

## How it fits together

```
chapter page ── div.recap (recap.js) ──► src/widget.js  (UI, this project)
                                          │  1. GET  {app}/api/knowledge-check/status   (signed in? under the daily limit?)
                                          │  2. WSS  {app}/agents/knowledge-check-agent/session   (voice protocol)
                                          ▼
                       app/src/knowledge-check/   Durable Object agent: speech-to-text (Flux)
                       → tutor model → streaming text-to-speech (Aura-2), all on Workers AI
```

- The page sends only **book, chapter path and block id**. The server reads the published
  chapter and builds the tutor's prompt itself, so the endpoint can't be used as a free
  chatbot.
- `src/logic.js` and `src/voices.js` are DOM-free and unit tested. `src/widget.js` takes its
  browser pieces (`fetch`, the voice client, `location`) as arguments so tests can fake them.
- The voice client comes from the Cloudflare `agents` package (`agents/voice/client`) and is
  bundled in. The version is pinned in `tools/modules/package.json`; keep it matched to `agents` in
  `app/package.json`, because the two sides speak one protocol.
- Volume: the tutor follows the page volume from `system-files/dev/page-volume.js`, which the narration
  bar sets. `src/volume.js` does this by giving the voice client a wrapped `AudioContext` while a call
  starts; it depends on how that client builds its playback (see the comment at the top of the file).
- Authoring: see "Knowledge check" in `system-files/authoring-chapters.md`.
