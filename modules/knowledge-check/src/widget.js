// One mounted knowledge check: a card with a voice call, a typed fallback and a transcript.
// Everything the tutor knows comes from the server (it reads the published chapter), so
// this only says which block on which page, then shows the conversation.
import {
    bookSlug as findBookSlug, chapterPath, checkQuery, clientOptions, describeStatus,
    loginUrl, micMessage, statusUrl,
} from "./logic.js"
import { DEFAULT_VOICE, VOICES, voiceDetail, voiceGroups, voiceLabel } from "./voices.js"

const VOICE_KEY = "knowledge-check-voice"
// Names this widget in its requests to the narration bar, so the bar carries on only when
// the check that asked it to wait is done, not when something else finishes.
const NARRATION_REQUEST = Object.freeze({ by: "knowledge-check" })
const CONNECT_TIMEOUT_MS = 10000
// Only one call can use the microphone, so starting one check ends any other on the page.
let endActiveCall = null
// start() for each mounted block, so a chapter act can begin the check.
const starters = new WeakMap()

/**
 * Starts the voice check on a mounted block. Resolves true when the call is up.
 * @param {HTMLElement} div - A div.knowledge-check that mount() has set up.
 */
export function startMounted(div) {
    const start = starters.get(div)
    return start ? start() : Promise.resolve(false)
}

const STATUS_LABELS = { idle: "Ready", listening: "Listening", thinking: "Thinking…", speaking: "Speaking" }

/**
 * Builds an element with attributes and children in one call.
 * @param {string} tag - Element name.
 * @param {Record<string, string>} [attributes] - Attributes; `text` sets textContent.
 * @param {...(Node | string)} children - Appended in order.
 */
function el(tag, attributes = {}, ...children) {
    const node = document.createElement(tag)
    for (const [name, value] of Object.entries(attributes)) {
        if (name === "text") node.textContent = value
        else node.setAttribute(name, value)
    }
    node.append(...children)
    return node
}

function readSavedVoice() {
    try {
        const saved = localStorage.getItem(VOICE_KEY)
        if (saved && VOICES[saved]) return saved
    } catch {}
    return DEFAULT_VOICE
}

function saveVoice(name) {
    try { localStorage.setItem(VOICE_KEY, name) } catch {}
}

/**
 * Resolves with the book's slug, using book.json when the book has one.
 * @param {typeof fetch} fetcher - fetch.
 * @param {{ hostname: string, pathname: string }} location - The page's location.
 */
async function resolveSlug(fetcher, location) {
    let info = null
    try {
        const response = await fetcher("book.json")
        if (response.ok) info = await response.json()
    } catch {}
    return findBookSlug(info, location)
}

/**
 * Sets up one voice check inside an element. RECAP (system-files/dev/recap.js) mounts it
 * into its "AvailaBooks tutor" tab, naming the chapter's block with `options.blockId`.
 * @param {HTMLElement} div - Where the card goes.
 * @param {object} deps - Browser pieces, passed in so tests can fake them.
 * @param {typeof fetch} deps.fetch - fetch.
 * @param {() => string} deps.appUrl - The Availabooks app's origin (globals.appUrl).
 * @param {(options: object) => object} deps.createClient - Makes the voice client.
 * @param {{ hostname: string, pathname: string, href: string }} deps.location - The page's location.
 * @param {{ blockId?: string, onResults?: (card: string) => void }} [options] - The chapter block's id, when
 *   `div` isn't the block itself, and where the RECAP results card goes once the tutor has written it.
 */
export async function mount(div, deps, options = {}) {
    if (div.hasAttribute("data-knowledge-check-mounted")) return
    div.setAttribute("data-knowledge-check-mounted", "")
    const blockId = options.blockId || div.id
    if (!blockId) {
        console.error("knowledge-check: a .recap block needs an id, like {.recap #ch3-recap}", div)
        return
    }

    let client = null
    let connecting = null
    let inCall = false

    const status = el("span", { class: "kc-status", "data-state": "idle", text: STATUS_LABELS.idle })
    const note = el("p", { class: "kc-note", role: "status" })
    const level = el("div")
    const transcript = el("div", { class: "kc-transcript", role: "log", "aria-live": "polite" })
    const interim = el("div", { class: "kc-interim", "aria-hidden": "true" })
    const callButton = el("button", { type: "button", class: "kc-primary", text: "Start voice check" })
    const muteButton = el("button", { type: "button", text: "Mute mic", hidden: "" })
    const voiceSelect = el("select", { id: `${blockId}-kc-voice`, "aria-label": "Tutor voice" })
    const voiceInfo = el("small", { class: "kc-voice-info" })
    const input = el("input", { type: "text", placeholder: "Or type here. Say or type “ready” to begin.", "aria-label": "Type your answer" })
    const sendButton = el("button", { type: "submit", text: "Send" })
    // After a call ends without the tutor's own finish, the reader can still ask for results.
    const resultsButton = el("button", { type: "button", text: "Get my results", hidden: "" })
    const tip = el("small", { class: "kc-tip", text: "Headphones work best, so the tutor doesn't hear itself. You can talk over the tutor to interrupt." })

    for (const group of voiceGroups()) {
        voiceSelect.append(el("optgroup", { label: group.label },
            ...group.names.map((name) => el("option", { value: name, text: voiceLabel(name) }))))
    }
    voiceSelect.value = readSavedVoice()
    voiceInfo.textContent = voiceDetail(voiceSelect.value)

    const card = el("div", { class: "kc-card" },
        el("div", { class: "kc-head" }, el("p", { class: "kc-title", text: "Check your understanding" }), status),
        el("p", { class: "kc-intro", text: "Talk through this chapter with a tutor. It asks questions, listens to your answers and tells you what to review." }),
        el("div", { class: "kc-controls" }, callButton, muteButton, resultsButton,
            el("label", { class: "kc-voice" }, "Voice", voiceSelect)),
        voiceInfo,
        el("div", { class: "kc-level" }, level),
        note, transcript, interim,
        el("form", { class: "kc-text" }, input, sendButton),
        tip)
    div.append(card)

    function say(message, kind = "info", link) {
        note.textContent = message
        note.setAttribute("data-kind", kind)
        if (link) note.append(" ", el("a", { href: link.href, text: link.text }))
    }

    function setStatus(state) {
        status.setAttribute("data-state", state)
        status.textContent = STATUS_LABELS[state] || state
    }

    function setBlocked(kind, message) {
        const link = kind === "signin" ? { href: loginUrl(deps.appUrl(), deps.location.href), text: "Sign in" } : null
        say(message, kind === "limit" || kind === "error" ? kind : "info", link)
    }

    function render(messages) {
        transcript.replaceChildren(...messages.map((message) => el("div", { class: "kc-msg", "data-role": message.role },
            el("b", { text: message.role === "user" ? "You" : "Tutor" }),
            message.text)))
        transcript.scrollTop = transcript.scrollHeight
    }

    function listen(voice) {
        voice.addEventListener("statuschange", setStatus)
        voice.addEventListener("statuschange", chapterMayContinue)
        voice.addEventListener("custommessage", (message) => {
            if (!message) return
            if (message.type === "check_complete") {
                checkDone = true
                resultsButton.hidden = true
                chapterMayContinue()
            } else if (message.type === "recap_results_pending") {
                resultsButton.hidden = true
                say("Writing your results…")
            } else if (message.type === "recap_results" && typeof message.card === "string") {
                resultsButton.hidden = true
                say(options.onResults ? "Your results are saved below." : "Your results are ready.")
                if (options.onResults) options.onResults(message.card)
            } else if (message.type === "recap_results_failed") {
                const empty = message.reason === "empty"
                resultsButton.hidden = empty
                say(empty ? "Answer a few questions first, then ask for your results." : "Couldn't write your results just now. Please try again.", empty ? "info" : "error")
            }
        })
        voice.addEventListener("transcriptchange", render)
        voice.addEventListener("interimtranscript", (text) => { interim.textContent = text || "" })
        voice.addEventListener("audiolevelchange", (value) => { level.style.width = `${Math.min(100, value * 400)}%` })
        voice.addEventListener("mutechange", (muted) => { muteButton.textContent = muted ? "Unmute mic" : "Mute mic" })
        voice.addEventListener("error", (message) => { if (message) say(message, "error") })
        // Where each turn spent its time (speech to transcript, model to first text, text-to-speech
        // to first audio). Shown in the browser console to diagnose lag.
        voice.addEventListener("turnmetrics", (turn) => console.debug("[knowledge-check] turn", turn))
        voice.addEventListener("connectionchange", (connected) => {
            if (connected) voice.sendJSON({ type: "set_voice", speaker: voiceSelect.value })
        })
    }

    // Preflight, then open the WebSocket. Sign-in and limit problems come back from the
    // preflight as readable messages; a refused WebSocket tells the browser nothing.
    async function connect() {
        if (client) return client
        if (connecting) return connecting
        connecting = (async () => {
            const slug = await resolveSlug(deps.fetch, deps.location)
            const query = checkQuery({ book: slug, chapter: chapterPath(slug, deps.location.pathname), block: blockId })
            let response
            try {
                response = await deps.fetch(statusUrl(deps.appUrl(), query), { credentials: "include" })
            } catch {
                setBlocked("error", describeStatus(0, null).message)
                return null
            }
            const body = await response.json().catch(() => null)
            const result = describeStatus(response.status, body)
            if (result.kind !== "ready") {
                setBlocked(result.kind, result.message)
                return null
            }
            // Barge-in is on unless the server says it was turned off.
            if (body && body.bargeIn === false) tip.textContent = "Headphones work best, so the tutor doesn't hear itself. Wait for the tutor to finish before you answer."
            const voice = deps.createClient(clientOptions(deps.appUrl(), query))
            listen(voice)
            voice.connect()
            await new Promise((resolve, reject) => {
                if (voice.connected) return resolve()
                const timer = setTimeout(() => reject(new Error("timeout")), CONNECT_TIMEOUT_MS)
                voice.addEventListener("connectionchange", (connected) => {
                    if (connected) { clearTimeout(timer); resolve() }
                })
            }).catch(() => {
                voice.disconnect()
                setBlocked("error", "Couldn't connect to the tutor. Please try again.")
                throw new Error("connect")
            })
            client = voice
            return voice
        })().catch(() => null).finally(() => { connecting = null })
        return connecting
    }

    function setCall(active) {
        inCall = active
        if (active) {
            if (endActiveCall && endActiveCall !== endThisCall) endActiveCall()
            endActiveCall = endThisCall
        } else if (endActiveCall === endThisCall) {
            endActiveCall = null
        }
        callButton.textContent = active ? "End call" : "Start voice check"
        callButton.classList.toggle("kc-primary", !active)
        muteButton.hidden = !active
        if (active) resultsButton.hidden = true
        if (!active) {
            setStatus("idle")
            level.style.width = "0"
            // ended before the tutor's summary: offer results for what was covered
            if (!checkDone) resultsButton.hidden = false
        }
    }

    function endThisCall() {
        if (!inCall) return
        client.endCall()
        setCall(false)
    }

    let checkDone = false
    let resumed = false
    /**
     * Lets chapter narration continue, once. The narration bar ignores this
     * unless it was playing when the check began.
     */
    function continueChapter() {
        if (resumed) return
        resumed = true
        document.dispatchEvent(new window.CustomEvent("availaaudio:resume", { detail: NARRATION_REQUEST }))
    }

    /**
     * After the closing summary has been spoken, ends the call and lets the
     * chapter narration continue. Waits out a summary that is still playing.
     */
    function chapterMayContinue() {
        if (!checkDone || resumed || !inCall) return
        const state = status.getAttribute("data-state")
        if (state === "speaking" || state === "thinking") return
        endThisCall()
        continueChapter()
    }

    let starting = null
    /**
     * Opens the call. A second request while one is opening joins the first.
     */
    function beginCall() {
        if (inCall) return Promise.resolve(true)
        if (starting) return starting
        starting = (async () => {
            say("")
            callButton.disabled = true
            try {
                const voice = await connect()
                if (!voice) return false
                await voice.startCall()
                setCall(true)
                // Each run of the check is its own: a finished earlier run must not end this one,
                // and this one must be able to let the chapter continue when it ends.
                checkDone = false
                resumed = false
                // The chapter narrator and this tutor should not talk at once.
                document.dispatchEvent(new window.CustomEvent("availaaudio:pause-request", { detail: NARRATION_REQUEST }))
                return true
            } catch (error) {
                say(micMessage(error), "error")
                return false
            } finally {
                callButton.disabled = false
                starting = null
            }
        })()
        return starting
    }
    starters.set(div, beginCall)

    callButton.addEventListener("click", () => {
        if (!inCall) {
            beginCall()
            return
        }
        endThisCall()
        continueChapter()
    })

    muteButton.addEventListener("click", () => client && client.toggleMute())

    resultsButton.addEventListener("click", async () => {
        const voice = await connect()
        if (!voice) return
        resultsButton.hidden = true
        say("Writing your results…")
        voice.sendJSON({ type: "request_results" })
    })

    voiceSelect.addEventListener("change", () => {
        saveVoice(voiceSelect.value)
        voiceInfo.textContent = voiceDetail(voiceSelect.value)
        if (client && client.connected) client.sendJSON({ type: "set_voice", speaker: voiceSelect.value, preview: inCall })
    })

    card.querySelector("form").addEventListener("submit", async (event) => {
        event.preventDefault()
        const text = input.value.trim()
        if (!text) return
        const voice = await connect()
        if (!voice) return
        input.value = ""
        voice.sendText(text)
    })

    window.addEventListener("pagehide", () => { if (client) client.disconnect() })
}
