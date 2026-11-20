// Runs the built bundle (the file books actually load) in a page. The other tests import
// source files one at a time, so they can't notice a name that the entry file uses but never
// imports; this one can, because starting a check goes through every piece of the bundle.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { afterEach, describe, it } from "node:test"
import { JSDOM } from "jsdom"

import { outFile } from "../../scripts/build.js"

const BUNDLE = readFileSync(outFile("knowledge-check"), "utf8")
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))
async function until(test, label) {
    for (let i = 0; i < 400; i += 1) {
        if (test()) return
        await tick()
    }
    assert.fail(`timed out waiting for ${label}`)
}

let dom

afterEach(() => dom && dom.window.close())

/**
 * A page with one RECAP block whose tutor tab recap.js has filled from the bundle, a signed-in
 * server answering the preflight, and a fake WebSocket.
 */
async function page({ status = 200 } = {}) {
    dom = new JSDOM('<!doctype html><body><div class="recap" id="check-one"><div class="recap-tutor"></div></div></body>', {
        url: "https://availabooks.com/blaw/6.html",
        runScripts: "outside-only",
        pretendToBeVisual: true,
    })
    const { window } = dom
    while (window.document.readyState === "loading") await tick()

    const requests = []
    const sockets = []
    window.fetch = async (url) => {
        requests.push(String(url))
        if (String(url) === "book.json") return { ok: true, json: async () => ({ appSlug: "blaw" }) }
        return { status, json: async () => (status === 200 ? { ok: true, turnsLeft: 100, bargeIn: true } : { error: "unauthenticated" }) }
    }
    window.WebSocket = class FakeWebSocket {
        static CONNECTING = 0
        static OPEN = 1
        static CLOSING = 2
        static CLOSED = 3
        constructor(url) {
            this.url = String(url)
            this.readyState = 0
            this.sent = []
            this.listeners = {}
            sockets.push(this)
        }
        addEventListener(name, listener) { (this.listeners[name] ||= []).push(listener) }
        removeEventListener() {}
        send(data) { this.sent.push(data) }
        close() { this.readyState = 3 }
    }
    const errors = []
    window.console.error = (...args) => errors.push(args.map(String).join(" "))
    window.eval(BUNDLE)
    await window.knowledgeCheck.mountInto(window.document.querySelector("#check-one .recap-tutor"), "check-one")
    return { window, requests, sockets, errors }
}

describe("the built bundle", () => {
    it("registers its API and mounts only when asked", async () => {
        const { window } = await page()
        assert.ok(window.document.querySelector("#check-one .recap-tutor .kc-card"))
        assert.equal(typeof window.knowledgeCheck.startMounted, "function")
    })

    it("opens the voice connection when Start is pressed, with nothing undefined along the way", async () => {
        const { window, requests, sockets, errors } = await page()
        window.document.querySelector("#check-one button.kc-primary").dispatchEvent(new window.Event("click", { bubbles: true }))
        await until(() => sockets.length > 0, "the voice WebSocket")
        const url = new URL(sockets[0].url)
        assert.equal(url.protocol, "wss:")
        assert.equal(url.host, "app.availabooks.com")
        assert.equal(url.pathname, "/agents/knowledge-check-agent/session")
        for (const [name, value] of Object.entries({ book: "blaw", chapter: "/6.html", block: "check-one" })) {
            assert.equal(url.searchParams.get(name), value, name)
        }
        assert.ok(requests.some((request) => request.includes("/api/knowledge-check/status")), "asked the server first")
        assert.deepEqual(errors, [])
    })

    it("sends a signed-out reader to sign in instead of connecting", async () => {
        const { window, sockets } = await page({ status: 401 })
        window.document.querySelector("#check-one button.kc-primary").dispatchEvent(new window.Event("click", { bubbles: true }))
        await until(() => window.document.querySelector("#check-one .kc-note a"), "the sign-in link")
        assert.equal(sockets.length, 0)
    })
})
