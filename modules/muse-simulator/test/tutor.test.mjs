import assert from "node:assert/strict"
import { before, describe, it } from "node:test"
import { JSDOM } from "jsdom"

const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
    url: "https://muse.availabooks.com/1.html",
})
const { window } = dom
globalThis.window = window
globalThis.document = window.document
globalThis.HTMLElement = window.HTMLElement
globalThis.customElements = window.customElements
globalThis.Event = window.Event
globalThis.CustomEvent = window.CustomEvent
globalThis.MouseEvent = window.MouseEvent
globalThis.PointerEvent = window.PointerEvent
globalThis.CSS = window.CSS

const { createAdapter, registerTutorAdapter } = await import("../src/tutor.js")
const { mountAll } = await import("../src/mount.js")

/**
 * A stand-in for the tutor's action context. Clicks are real.
 * @param {boolean} [turbo]
 */
function ctx(turbo = true) {
    return {
        turbo,
        sleep: async () => {},
        check() {},
        async moveTo() {},
        async press() {},
        async click(node) { node.click() },
    }
}

/**
 * A phone that skips the scripted pauses.
 * @param {string} setup
 */
async function phone(setup) {
    const el = document.createElement("muse-simulator")
    el._instant = true
    el.setAttribute("setup", setup)
    document.body.append(el)
    await el.whenIdle()
    return el
}

before(() => {
    document.body.innerHTML = ""
})

describe("tutor control", () => {
    it("does the move the setup is waiting for", async () => {
        const el = await phone("ch1-first-five-minutes")
        assert.equal(el.lessonState().step, 0)
        assert.equal(el.shadowRoot.querySelector(".chip"), null)
        assert.equal(el.shadowRoot.querySelector(".pulse"), null)
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().step, 1)
        assert.equal(el.lessonState().checks[0].done, true)
        assert.equal(el.lessonState().view, "chat")
        assert.match(el.shadowRoot.textContent, /Hello, Sam/)
        el.remove()
    })

    it("follows a script the lesson sets, including one the catalog does not have", async () => {
        const el = await phone("ch1-first-five-minutes")
        const inst = await createAdapter().attach(el)
        await inst.actions.script([
            { user: "Hello!", muse: "Hello from this lesson only." },
            { tab: "feed", muse: "This feed belongs to the other lesson." },
        ], ctx())
        await inst.actions.do({}, ctx())
        assert.match(el.shadowRoot.textContent, /Hello from this lesson only/)
        assert.equal(el.lessonState().step, 1)
        await inst.actions.script("connect-email", ctx())
        assert.equal(el.lessonState().setup, "ch2-connect-email")
        assert.equal(el.lessonState().step, 0)
        el.remove()
    })

    it("lets a reader open the sidebar without a prompt", async () => {
        const el = await phone("ch1-first-five-minutes")
        el.shadowRoot.querySelector('[data-action="open-drawer"]').click()
        assert.ok(el.shadowRoot.querySelector(".drawer"))
        el.remove()
    })

    it("rewinds to the snapshot from before the tap", async () => {
        const el = await phone("ch1-first-five-minutes")
        const inst = await createAdapter().attach(el)
        const start = inst.snapshot()
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().step, 1)
        inst.restore(start)
        assert.equal(el.lessonState().step, 0)
        assert.equal(el.lessonState().checks[0].done, false)
        assert.equal(el.shadowRoot.querySelector(".chip"), null)
        el.remove()
    })

    it("denies the checkout that does not match the brief", async () => {
        const el = await phone("ch2-shopping-approval")
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        await inst.actions.tap({ label: "Deny" }, ctx())
        const state = el.lessonState()
        assert.equal(state.checks[0].done, true)
        assert.equal(state.checks[1].done, true)
        assert.equal(state.step, 2)
        el.remove()
    })

    it("turns off sharing chats from Data controls", async () => {
        const el = await phone("ch1-data-controls")
        const inst = await createAdapter().attach(el)
        assert.match(el.shadowRoot.textContent, /Data controls/)
        await inst.actions.do({}, ctx())
        assert.ok(el.shadowRoot.querySelector(".menusheet"))
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().view, "settings")
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().view, "data")
        const toggle = el.shadowRoot.querySelector('[data-action="toggle"]')
        assert.equal(toggle.getAttribute("aria-checked"), "true")
        assert.match(el.shadowRoot.textContent, /Help improve our AI models/)
        await inst.actions.do({}, ctx())
        assert.equal(el.shadowRoot.querySelector('[data-action="toggle"]').getAttribute("aria-checked"), "false")
        assert.equal(el.lessonState().done, true)
        assert.match(el._s.messages.map((m) => m.text || "").join("\n"), /will not be used to develop and improve AI at Meta/)
        const shot = inst.snapshot()
        el.shadowRoot.querySelector('[data-action="toggle"]').click()
        assert.equal(el.shadowRoot.querySelector('[data-action="toggle"]').getAttribute("aria-checked"), "true")
        inst.restore(shot)
        assert.equal(el.shadowRoot.querySelector('[data-action="toggle"]').getAttribute("aria-checked"), "false")
        el.shadowRoot.querySelector('[data-action="data-note"][data-id="reset"]').click()
        assert.match(el.shadowRoot.textContent, /does not delete anything/)
        el.remove()
    })

    it("loads a chapter setup name", async () => {
        const el = await phone("ch1-first-five-minutes")
        const inst = await createAdapter().attach(el)
        await inst.actions.setup({ id: "connect-email" }, ctx())
        assert.equal(el.lessonState().setup, "ch2-connect-email")
        assert.equal(el.lessonState().title, "Connect Email")
        el.remove()
    })
})

describe("phone behavior", () => {
    /**
     * Types a line in the composer and presses Send.
     * @param {HTMLElement} el
     * @param {string} text
     */
    async function send(el, text) {
        const before = el.lessonState().step
        el.shadowRoot.querySelector("#composer-input").value = text
        el.shadowRoot.querySelector('[data-action="send"]').click()
        await el.settled(before)
    }
    const said = (el) => el._s.messages.filter((m) => m.from === "user").map((m) => m.text)

    it("has the six bottom buttons of the real app and a Menu sheet", async () => {
        const el = await phone("ch1-first-five-minutes")
        assert.equal(el.shadowRoot.querySelectorAll("nav.tabbar button").length, 6)
        el.shadowRoot.querySelector('[data-action="open-menu"]').click()
        assert.match(el.shadowRoot.querySelector(".menusheet").textContent, /Create a space/)
        assert.ok(el.shadowRoot.querySelector('[data-action="drawer-nav"][data-id="settings"]'))
        el.remove()
    })

    it("does not turn a stray letter into the scripted hello", async () => {
        const el = await phone("ch1-first-five-minutes")
        await send(el, "e")
        assert.equal(el.lessonState().step, 0)
        assert.deepEqual(said(el), ["e"])
        el.remove()
    })

    it("posts a typed wrong answer and shows the step's hint", async () => {
        const el = await phone("ch3-scope-build")
        await send(el, "Build Pantry Planner")
        await send(el, "Anyone who cooks")
        assert.equal(el.lessonState().step, 1)
        assert.equal(said(el).length, 2)
        assert.equal(said(el)[1], "Anyone who cooks")
        assert.match(el._s.messages.map((m) => m.text || "").join("\n"), /Vague audiences make vague apps/)
        el.remove()
    })

    it("does not leave a permission card with no buttons when the wrong choice is tapped", async () => {
        const el = await phone("ch2-connect-email")
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        await inst.actions.do({}, ctx())
        el.shadowRoot.querySelector('[data-action="decision"][data-want="deny"]').click()
        assert.ok(el.shadowRoot.querySelector('[data-action="decision"][data-want="allow"]'))
        assert.equal(el.lessonState().step, 2)
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().done, true)
        el.remove()
    })

    it("keeps half-typed text when the phone redraws", async () => {
        const el = await phone("ch1-first-five-minutes")
        el.shadowRoot.querySelector("#composer-input").value = "half typed"
        el._render()
        assert.equal(el.shadowRoot.querySelector("#composer-input").value, "half typed")
        el.remove()
    })
})

describe("chapter blocks", () => {
    it("mounts a phone from the chapter's setup name and drops the fallback line", async () => {
        document.body.innerHTML = `
          <div class="simulator" data-setup="set-your-goal">
            <p><strong>Simulator: Set Your Goal.</strong> Create the course goal.</p>
            <p><em>The interactive simulator appears here.</em></p>
          </div>`
        mountAll(document)
        const block = document.querySelector(".simulator")
        const el = block.querySelector("muse-simulator")
        assert.equal(block.id, "simulator-set-your-goal")
        assert.equal(el.getAttribute("setup"), "ch1-set-your-goal")
        assert.equal(block.querySelectorAll("p").length, 0)
        assert.match(block.previousElementSibling.textContent, /Set Your Goal/)
        el._instant = true
        el.reset()
        await el.whenIdle()
        assert.equal(el.lessonState().ready, true)
    })

    it("queues the adapter until tutor.js loads", () => {
        delete window.availaTutor
        window.availaTutorQueue = undefined
        registerTutorAdapter()
        assert.equal(window.availaTutorQueue[0][0], "muse-simulator")
        assert.equal(typeof window.availaTutorQueue[0][1].match, "function")
    })
})
