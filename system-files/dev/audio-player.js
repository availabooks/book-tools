// Chapter audio narration: plays per-paragraph clips declared in the page's
// #audio-manifest script tag (see tools/author-tools/html.js's
// injectChapterAudio), highlighting whichever paragraph is currently playing
// and auto-advancing to the next clip. The manifest lists every narratable
// paragraph in the chapter, not just narrated ones — clips are uploaded
// directly to /audio/<slug>/<id>.mp3 by an external tool at any time, so
// whether a given one actually exists yet is a runtime question this script
// answers itself (a load check before showing the bar at all, and skipping
// forward past any clip that 404s during playback), not something baked in
// at build time. No-ops entirely when the page has no manifest.
(async function () {
    const manifestEl = document.getElementById("audio-manifest")
    if (!manifestEl) { return }

    /** @type {{id: string, src: string}[]} */
    let clips
    try {
        clips = JSON.parse(manifestEl.textContent)
    } catch (err) {
        console.warn("audio-player: could not parse #audio-manifest", err)
        return
    }
    if (!Array.isArray(clips) || clips.length === 0) { return }

    // Clips live only on the app. Preview hosts (including local.availabooks.com)
    // do not proxy /audio, and a plain <audio> element needs no CORS, so every
    // page loads them from production.
    const CLIP_ORIGIN = "https://app.availabooks.com"
    clips = clips.map((clip) => ({ ...clip, src: clip.src.startsWith("/") ? CLIP_ORIGIN + clip.src : clip.src }))

    /**
     * Whether src loads as playable audio. Uses a throwaway <audio> element
     * rather than fetch HEAD: it needs no CORS on a cross-origin clip, and a
     * 200 HTML fallback page fails it instead of passing for a clip.
     * @param {string} src - A clip URL.
     * @returns {Promise<boolean>}
     */
    function clipLoads(src) {
        return new Promise((resolve) => {
            const probe = new Audio()
            probe.preload = "metadata"
            const done = (ok) => {
                probe.removeAttribute("src")
                resolve(ok)
            }
            probe.addEventListener("loadedmetadata", () => done(true), { once: true })
            probe.addEventListener("error", () => done(false), { once: true })
            probe.src = src
        })
    }

    // Narration is authored front-to-back, but the very first manifest
    // entry is now often something nobody will ever record (e.g. every
    // chapter's own title heading, now that headings are narratable too) —
    // so "is clip 1 there" is no longer a safe stand-in for "has this
    // chapter been started." Instead, probe leading clips (bounded and in
    // parallel — cheap, but not unbounded on a long chapter) until one
    // actually exists, and start there. No hit within the bound means no
    // bar, rather than one that does nothing.
    const PROBE_LIMIT = Math.min(8, clips.length)
    const found = await Promise.all(clips.slice(0, PROBE_LIMIT).map((clip) => clipLoads(clip.src)))
    const startIndex = found.indexOf(true)
    if (startIndex === -1) { return }

    /**
     * The element narrating clip id — a dedicated data-audio-id attribute,
     * not the plain id (some narratable elements, e.g. headings, already
     * carry a real id for anchor navigation).
     * @param {string} id - A manifest entry's id.
     */
    function narrationEl(id) {
        return document.querySelector(`[data-audio-id="${CSS.escape(id)}"]`)
    }

    const SPEEDS = [1, 1.25, 1.5, 1.75, 2, 0.75]

    let index = 0
    let playing = false
    let consecutiveErrors = 0
    let speedIndex = 0
    const MAX_CONSECUTIVE_ERRORS = 3
    const audio = new Audio()

    const bar = document.createElement("div")
    bar.id = "audio-player"
    bar.innerHTML = `
        <button type="button" class="audio-player-prev material-symbols-outlined" aria-label="Previous paragraph">skip_previous</button>
        <button type="button" class="audio-player-toggle material-symbols-outlined" aria-pressed="false" aria-label="Play chapter narration">play_arrow</button>
        <button type="button" class="audio-player-next material-symbols-outlined" aria-label="Next paragraph">skip_next</button>
        <span class="audio-player-status"></span>
        <button type="button" class="audio-player-speed" aria-label="Playback speed">1&times;</button>
        <button type="button" class="audio-player-volume material-symbols-outlined" aria-pressed="false" aria-label="Mute">volume_up</button>
        <input type="range" class="audio-player-volume-slider" min="0" max="1" step="0.05" value="1" aria-label="Volume" />
        <button type="button" class="audio-player-close material-symbols-outlined" aria-label="Hide narration player">close</button>
    `
    document.body.appendChild(bar)

    const reopenButton = document.createElement("button")
    reopenButton.type = "button"
    reopenButton.id = "audio-player-reopen"
    reopenButton.className = "material-symbols-outlined"
    reopenButton.setAttribute("aria-label", "Show narration player")
    reopenButton.textContent = "headphones"
    reopenButton.hidden = true
    document.body.appendChild(reopenButton)

    const prevButton = bar.querySelector(".audio-player-prev")
    const toggleButton = bar.querySelector(".audio-player-toggle")
    const nextButton = bar.querySelector(".audio-player-next")
    const statusEl = bar.querySelector(".audio-player-status")
    const speedButton = bar.querySelector(".audio-player-speed")
    const volumeButton = bar.querySelector(".audio-player-volume")
    const volumeSlider = bar.querySelector(".audio-player-volume-slider")
    const closeButton = bar.querySelector(".audio-player-close")

    /**
     * Loads clip i: moves the "now-reading" highlight, updates the status
     * text, and points audio.src at the new clip (without starting playback).
     * @param {number} i - Clip index to make current.
     */
    function loadClip(i) {
        const previous = clips[index]
        if (previous) {
            const previousEl = narrationEl(previous.id)
            if (previousEl) { previousEl.classList.remove("now-reading") }
        }
        index = i
        const clip = clips[index]
        statusEl.textContent = `${index + 1} of ${clips.length}`
        // Not just index === 0: anything before startIndex is the leading
        // gap of un-narrated clips (e.g. the chapter's own title heading)
        // this player already skipped past on load — "previous" shouldn't
        // walk back into it and get stuck on a clip that 404s.
        prevButton.disabled = index <= startIndex
        nextButton.disabled = index === clips.length - 1
        audio.src = clip.src
        audio.playbackRate = SPEEDS[speedIndex]
        const currentEl = narrationEl(clip.id)
        if (currentEl) {
            currentEl.classList.add("now-reading")
            const rect = currentEl.getBoundingClientRect()
            const inView = rect.top >= 0 && rect.bottom <= window.innerHeight
            if (!inView) {
                currentEl.scrollIntoView({ behavior: "smooth", block: "center" })
            }
        }
    }

    function setPlaying(next) {
        playing = next
        toggleButton.textContent = playing ? "pause" : "play_arrow"
        toggleButton.setAttribute("aria-pressed", String(playing))
        toggleButton.setAttribute("aria-label", playing ? "Pause chapter narration" : "Play chapter narration")
    }

    function play() {
        setPlaying(true)
        // Only one voice at a time: a playing tutor lesson (tutor.js) stops talking.
        document.dispatchEvent(new CustomEvent("availatutor:pause-request"))
        audio.play().catch((err) => {
            console.warn("audio-player: could not play", err)
            setPlaying(false)
            statusEl.textContent = `${index + 1} of ${clips.length} · couldn't play this clip`
        })
    }

    function pause() {
        setPlaying(false)
        audio.pause()
    }

    /**
     * Jumps directly to clip i (a manual paragraph skip, as opposed to
     * advance()'s "ran off the end of a clip" progression) — keeps playing
     * if already playing, otherwise leaves it loaded and paused.
     * @param {number} i - Clip index to jump to.
     */
    function skipTo(i) {
        if (i < 0 || i >= clips.length) { return }
        consecutiveErrors = 0
        loadClip(i)
        if (playing) { play() }
    }

    /**
     * Advances to the next clip and keeps playing, or stops at the end of
     * the chapter.
     */
    function advance() {
        if (index + 1 >= clips.length) {
            pause()
            return
        }
        loadClip(index + 1)
        play()
    }

    // ...and the other way round: a tutor lesson starting stops chapter narration.
    document.addEventListener("availatutor:play", () => { if (playing) { pause() } })

    audio.addEventListener("ended", () => {
        consecutiveErrors = 0
        advance()
    })

    // A clip that hasn't been uploaded yet (or was removed) 404s here —
    // skip it rather than getting stuck, but give up after a run of
    // failures instead of racing silently through the rest of the chapter.
    audio.addEventListener("error", () => {
        if (!playing) { return }
        consecutiveErrors += 1
        if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
            pause()
            statusEl.textContent = `${index + 1} of ${clips.length} · no audio for the next paragraphs yet`
            return
        }
        advance()
    })

    toggleButton.addEventListener("click", () => {
        if (playing) { pause() } else { play() }
    })

    prevButton.addEventListener("click", () => { skipTo(index - 1) })
    nextButton.addEventListener("click", () => { skipTo(index + 1) })

    speedButton.addEventListener("click", () => {
        speedIndex = (speedIndex + 1) % SPEEDS.length
        const speed = SPEEDS[speedIndex]
        audio.playbackRate = speed
        speedButton.textContent = `${speed}×`
        speedButton.setAttribute("aria-label", `Playback speed: ${speed} times. Tap to change.`)
    })

    /** Reflects audio.muted / audio.volume onto the volume button's icon and label. */
    function updateVolumeIcon() {
        const silent = audio.muted || audio.volume === 0
        volumeButton.textContent = silent ? "volume_off" : (audio.volume < 0.5 ? "volume_down" : "volume_up")
        volumeButton.setAttribute("aria-pressed", String(audio.muted))
        volumeButton.setAttribute("aria-label", audio.muted ? "Unmute" : "Mute")
    }

    volumeSlider.addEventListener("input", () => {
        audio.volume = Number(volumeSlider.value)
        audio.muted = false
        updateVolumeIcon()
    })

    volumeButton.addEventListener("click", () => {
        audio.muted = !audio.muted
        updateVolumeIcon()
    })

    closeButton.addEventListener("click", () => {
        bar.hidden = true
        reopenButton.hidden = false
    })

    reopenButton.addEventListener("click", () => {
        reopenButton.hidden = true
        bar.hidden = false
    })

    // Callouts whose label is an inline ::before on their first paragraph
    // (see css.css) — .objectives' label is a block ::before on the div itself.
    const INLINE_LABEL_CALLOUTS = ["note", "tip", "term", "caution", "review"]

    /**
     * The narratable element a click should make current, or null: a
     * heading via its section number, or a callout via its label. The
     * labels are CSS ::before content with no DOM node of their own (a click
     * on one lands on its owner element), so they're hit-tested by position.
     * @param {MouseEvent} event - A document click.
     */
    function narrationTarget(event) {
        const target = event.target
        if (!(target instanceof Element)) { return null }

        const sectionNumber = target.closest(".header-section-number")
        if (sectionNumber) { return sectionNumber.closest("[data-audio-id]") }

        if (target.matches(".objectives[data-audio-id]")) {
            const first = target.firstElementChild
            if (!first || event.clientY < first.getBoundingClientRect().top) { return target }
            return null
        }

        const paragraph = target.closest("blockquote p:first-child")
        const callout = paragraph && paragraph.closest("[data-audio-id]")
        if (!callout || !INLINE_LABEL_CALLOUTS.some((name) => callout.classList.contains(name))) { return null }
        // The label sits on the same line as, and left of, the paragraph's
        // first real character.
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
        let text = walker.nextNode()
        while (text && !text.textContent.trim()) { text = walker.nextNode() }
        if (!text) { return null }
        const offset = text.textContent.search(/\S/)
        const range = document.createRange()
        range.setStart(text, offset)
        range.setEnd(text, offset + 1)
        const rect = range.getClientRects()[0]
        if (!rect) { return null }
        const onLabel = event.clientY >= rect.top && event.clientY <= rect.bottom && event.clientX < rect.left
        return onLabel ? callout : null
    }

    // Same as the skip buttons (skipTo keeps playing only if already playing).
    document.addEventListener("click", (event) => {
        const el = narrationTarget(event)
        if (!el) { return }
        const i = clips.findIndex((clip) => clip.id === el.dataset.audioId)
        if (i === -1) { return }
        if (bar.hidden) {
            bar.hidden = false
            reopenButton.hidden = true
        }
        skipTo(i)
    })

    // Lets css.css show section numbers and callout labels as clickable
    // only on pages that actually have narration.
    document.body.classList.add("has-narration")

    updateVolumeIcon()
    loadClip(startIndex)
})()
