// Finds `div.simulator` blocks from the chapter and puts a phone in each one.
import { resolveSetup } from "./setups.js"
import { registerTutorAdapter } from "./tutor.js"

const STYLE_ID = "muse-simulator-host-styles"
const CSS = `
div.simulator { margin: 1.5rem 0; }
div.simulator > muse-simulator { margin-top: .75rem; }
`

/**
 * Reads an attribute pandoc may have written as data-*.
 * @param {Element} el
 * @param {string} name
 */
function attr(el, name) {
    return el.getAttribute(name) || el.getAttribute("data-" + name) || ""
}

/**
 * Puts a phone in one chapter block and drops the "appears here" fallback.
 * @param {Element} block
 */
export function mountBlock(block) {
    if (block.querySelector("muse-simulator")) return
    const requested = attr(block, "setup")
    const setup = resolveSetup(requested)
    if (!block.id && requested) block.id = "simulator-" + requested
    for (const p of [...block.querySelectorAll(":scope > p")]) {
        if (/interactive simulator appears here/i.test(p.textContent || "")) p.remove()
        else block.before(p)
    }
    const el = document.createElement("muse-simulator")
    el.setAttribute("setup", setup)
    const guide = attr(block, "guide")
    const mode = attr(block, "mode")
    const theme = attr(block, "theme")
    if (guide) el.setAttribute("guide", guide)
    if (mode) el.setAttribute("mode", mode)
    if (theme) el.setAttribute("theme", theme)
    block.append(el)
}

/**
 * Mounts every simulator block in the document.
 * @param {Document} [doc]
 */
export function mountAll(doc = document) {
    if (!doc.getElementById(STYLE_ID) && doc.head) {
        const style = doc.createElement("style")
        style.id = STYLE_ID
        style.textContent = CSS
        doc.head.append(style)
    }
    doc.querySelectorAll("div.simulator").forEach(mountBlock)
}

/**
 * Registers the tutor adapter and mounts the phones on the page.
 */
export function start() {
    registerTutorAdapter()
    mountAll(document)
}
