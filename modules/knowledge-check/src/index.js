// Knowledge check: a voice conversation with a tutor that checks understanding of the chapter
// the reader just finished. The chapter (with `_$_import: knowledge-check` in its front matter)
// holds a block like
//
//     ::: {.knowledge-check #ch3-check questions="6"}
//     ::: focus
//     Probe the loop bug with var and setTimeout.
//     :::
//     :::
//
// The reader needs an Availabooks account: the tutor runs on the platform's AI (see
// app/src/knowledge-check). Source: tools/modules/knowledge-check.
import { VoiceClient } from "agents/voice/client"
import { STYLE_ID, CSS } from "./styles.js"
import { withPageVolume } from "./volume.js"
import { mount, startMounted } from "./widget.js"

function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return
    const style = document.createElement("style")
    style.id = STYLE_ID
    style.textContent = CSS
    document.head.append(style)
}

/**
 * Lets a chapter act start the check: `start: { on: "#the-check" }`.
 * Skipping ahead does not open a call.
 */
function registerTutorAdapter() {
    const adapter = {
        match(el) {
            return Boolean(el && el.classList && el.classList.contains("knowledge-check"))
        },
        attach(el) {
            return {
                root: el,
                actions: {
                    /**
                     * Moves the cursor to Start and opens the voice check.
                     * @param {object} args - Unused. `on` is stripped before this runs.
                     * @param {{ turbo: boolean, moveTo: function, press: function }} ctx
                     */
                    async start(args, ctx) {
                        document.querySelectorAll(".availatutor-focus").forEach((node) => {
                            node.classList.remove("availatutor-focus")
                        })
                        if (ctx.turbo) return
                        const button = el.querySelector("button.kc-primary")
                        if (!button || button.textContent === "End call") return
                        const box = button.getBoundingClientRect()
                        if (box.width || box.height) {
                            await ctx.moveTo({ x: box.left + box.width / 2, y: box.top + box.height / 2 })
                            await ctx.press()
                        }
                        await startMounted(el)
                    },
                },
                nominalMs() { return 1200 },
            }
        },
    }
    if (window.availaTutor) window.availaTutor.registerAdapter("knowledge-check", adapter)
    else (window.availaTutorQueue = window.availaTutorQueue || []).push(["knowledge-check", adapter])
}

function start() {
    const blocks = document.querySelectorAll("div.knowledge-check")
    if (!blocks.length) return
    ensureStyles()
    // The tutor's volume is the page's: show the volume-only bar when there is no narration bar.
    if (window.availaVolume) window.availaVolume.ensurePanel()
    const deps = {
        fetch: window.fetch.bind(window),
        appUrl: () => (window.globals && window.globals.appUrl) || "https://app.availabooks.com",
        createClient: (options) => withPageVolume(new VoiceClient(options)),
        location: window.location,
    }
    registerTutorAdapter()
    for (const block of blocks) {
        mount(block, deps).catch((error) => console.error("knowledge-check: couldn't set up a block", error))
    }
}

// exposed for testing in the console
window.knowledgeCheck = { start }

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start)
} else {
    start()
}
