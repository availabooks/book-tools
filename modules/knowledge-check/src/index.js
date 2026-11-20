// The AvailaBooks voice tutor: a voice conversation with a tutor that checks understanding of the
// chapter the reader just finished. It is the paid tab of RECAP (system-files/dev/recap.js): the
// chapter holds a block like
//
//     ::: {.recap #ch3-recap questions="6"}
//     ::: focus
//     Probe the loop bug with var and setTimeout.
//     :::
//     :::
//
// recap.js runs RECAP with the reader's own AI, which costs the platform nothing. For a paid
// AvailaBooks account (the app's `hosted_ai` entitlement) it adds an "AvailaBooks tutor" tab and
// loads this bundle on demand, then calls window.knowledgeCheck.mountInto(). The tutor runs on the
// platform's AI (see app/src/knowledge-check). Source: tools/modules/knowledge-check.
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

function deps() {
    return {
        fetch: window.fetch.bind(window),
        appUrl: () => (window.globals && window.globals.appUrl) || "https://app.availabooks.com",
        createClient: (options) => withPageVolume(new VoiceClient(options)),
        location: window.location,
    }
}

/**
 * Puts the voice tutor's card into an element.
 * @param {HTMLElement} container - Where the card goes (RECAP's tutor tab).
 * @param {string} blockId - The chapter's .recap block id, which names the check to the server.
 * @param {{ onResults?: (card: string) => void }} [options] - Gets the RECAP results card the tutor writes at the end.
 */
function mountInto(container, blockId, options = {}) {
    ensureStyles()
    // The tutor's volume is the page's: show the volume-only bar when there is no narration bar.
    if (window.availaVolume) window.availaVolume.ensurePanel()
    return mount(container, deps(), { blockId, onResults: options.onResults })
}

window.knowledgeCheck = { mountInto, startMounted }
