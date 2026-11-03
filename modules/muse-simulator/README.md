# muse-simulator

A practice Muse phone for **Hire Your First Agent**. The phone is free to use.
A tutor lesson sets the script Muse follows, then performs the moves. Two
lessons can hand the same phone two different scripts.

**This project is the source.** It builds to
[`system-files/dev/muse-simulator.js`](../../system-files/dev/muse-simulator.js),
which is generated and committed. Edit here, never there.

```sh
cd tools/modules
npm install
npm run build muse-simulator
npm test
```

The phone itself is `src/engine.js` (the setups and the screens). `src/control.js`
is how the tutor points, taps, and rewinds it. `src/tutor.js` registers that with
`availaTutor`. `src/setups.js` maps chapter names like `daily-watch` to catalog
ids like `ch2-daily-watch`. `src/mount.js` finds `div.simulator` on the page.

Authoring: see "Muse simulator" in `system-files/authoring-chapters.md`.

## Tutor actions

| Action | What it does |
| --- | --- |
| `script:` | Sets the script Muse follows. A catalog name, or a list of beats (`user`, `tab`, `button`, `allow`, `deny`, `idea`, `drawer`, `nav`, `row`, `toggle`, and `muse`). |
| `do: {}` | Performs the next line of that script, then waits for Muse's reply. |
| `point: { at }` | Moves the cursor to a control. `at` is `next`, a `data-target`, a button label, or `tab-feed`. |
| `tap: { at }` | Taps that control. Same `at` values as `point`. |
| `type: { text }` | Types into the composer and presses Send. A line that matches the current chip counts as that chip. |
| `tab: { id }` | Opens Chat, Feed, Ideas, Goals, or Library. |
| `goals: {}` | Opens the checklist above the phone. |
| `setup: { id }` | Loads another setup. Chapter names and catalog ids both work. |
| `reset: {}` | Starts the current setup over. |

`script` then `do` is how a lesson walks the phone. The say line is the teaching.
`do` types the next line or taps the real control. The phone does not show chips
or a highlighted next tap.
