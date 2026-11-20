import assert from "node:assert/strict"
import { afterEach, beforeEach, describe, it } from "node:test"
import { JSDOM } from "jsdom"

import { mount, startMounted } from "../src/widget.js"

const tick = () => new Promise((resolve) => setImmediate(resolve))
async function until(test, label = "condition") {
    for (let i = 0; i < 500; i += 1) {
        if (test()) return
        await tick()
    }
    assert.fail(`timed out waiting for ${label}`)
}

/** A stand-in for the SDK's VoiceClient that records what the widget asks of it. */
function fakeClient(options) {
    const listeners = {}
    const client = {
        options, connected: false, sent: [], texts: [], calls: [],
        addEventListener(name, listener) { (listeners[name] ||= []).push(listener) },
        emit(name, value) { (listeners[name] || []).forEach((listener) => listener(value)) },
        // like the real client: not connected until the socket opens
        connect() { tick().then(() => { client.connected = true; client.emit("connectionchange", true) }) },
        disconnect() { client.connected = false },
        async startCall() { client.calls.push("start"); if (client.micError) throw client.micError },
        endCall() { client.calls.push("end") },
        toggleMute() { client.calls.push("mute") },
        sendJSON(message) { client.sent.push(message) },
        sendText(text) { client.texts.push(text) },
    }
    return client
}

let dom, clients, requests, response

function deps(overrides = {}) {
    return {
        fetch: async (url, init) => {
            requests.push({ url: String(url), init })
            if (String(url) === "book.json") return { ok: true, json: async () => ({ appSlug: "js" }) }
            return { status: response.status, json: async () => response.body }
        },
        appUrl: () => "https://app.availabooks.com",
        createClient: (options) => { const client = fakeClient(options); clients.push(client); return client },
        location: { hostname: "js.availabooks.com", pathname: "/3.html", href: "https://js.availabooks.com/3.html" },
        ...overrides,
    }
}

function block(attributes = 'id="ch3"') {
    document.body.innerHTML = `<div class="knowledge-check" ${attributes}><div class="focus">secret notes</div></div>`
    return document.querySelector("div.knowledge-check")
}

beforeEach(() => {
    dom = new JSDOM("<!doctype html><body></body>", { url: "https://js.availabooks.com/3.html" })
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage })
    clients = []
    requests = []
    response = { status: 200, body: { ok: true, turnsLeft: 100 } }
})
afterEach(() => {
    delete globalThis.window
    delete globalThis.document
    delete globalThis.localStorage
    dom.window.close()
})

const click = (node) => node.dispatchEvent(new dom.window.Event("click", { bubbles: true }))

describe("mounting", () => {
    it("builds the card once and leaves the author's notes in place", async () => {
        const div = block()
        await mount(div, deps())
        await mount(div, deps())
        assert.equal(div.querySelectorAll(".kc-card").length, 1)
        assert.ok(div.querySelector(".focus"))
        assert.equal(div.querySelector(".kc-status").textContent, "Ready")
    })

    it("needs an id", async () => {
        const div = block('data-x="1"')
        const original = console.error
        const logged = []
        console.error = (...args) => logged.push(args.join(" "))
        try { await mount(div, deps()) } finally { console.error = original }
        assert.equal(div.querySelector(".kc-card"), null)
        assert.match(logged[0], /needs an id/)
    })

    it("offers every voice, grouped, with the saved one selected", async () => {
        dom.window.localStorage.setItem("knowledge-check-voice", "orion")
        const div = block()
        await mount(div, deps())
        const select = div.querySelector("select")
        assert.equal(select.querySelectorAll("option").length, 40)
        assert.equal(select.querySelectorAll("optgroup").length, 2)
        assert.equal(select.value, "orion")
        assert.match(div.querySelector(".kc-voice-info").textContent, /Masculine · American/)
    })
})

describe("starting a check", () => {
    it("asks the server first, naming only the book, chapter and block", async () => {
        const div = block()
        await mount(div, deps())
        click(div.querySelector("button.kc-primary"))
        await until(() => clients.length === 1, "client")
        const status = requests.find((request) => request.url.includes("/api/knowledge-check/status"))
        assert.equal(status.url, "https://app.availabooks.com/api/knowledge-check/status?book=js&chapter=%2F3.html&block=ch3")
        assert.equal(status.init.credentials, "include")
        assert.deepEqual(clients[0].options, {
            agent: "KnowledgeCheckAgent", name: "session", host: "app.availabooks.com",
            query: { book: "js", chapter: "/3.html", block: "ch3" }, interruptThreshold: 2,
        })
    })

    it("never interrupts from loudness, and tells the reader they can talk over the tutor", async () => {
        const div = block()
        await mount(div, deps())
        click(div.querySelector("button.kc-primary"))
        await until(() => clients.length === 1, "client")
        assert.equal(clients[0].options.interruptThreshold, 2)
        assert.match(div.querySelector(".kc-tip").textContent, /talk over the tutor/)
    })

    it("tells the reader to wait their turn when the server has turned barge-in off", async () => {
        response = { status: 200, body: { ok: true, bargeIn: false } }
        const div = block()
        await mount(div, deps())
        click(div.querySelector("button.kc-primary"))
        await until(() => clients.length === 1, "client")
        assert.match(div.querySelector(".kc-tip").textContent, /Wait for the tutor to finish/)
        assert.doesNotMatch(div.querySelector(".kc-tip").textContent, /interrupt/)
    })

    it("starts the call and tells the server which voice to use", async () => {
        const div = block()
        await mount(div, deps())
        click(div.querySelector("button.kc-primary"))
        await until(() => clients[0] && clients[0].calls.includes("start"), "call")
        await until(() => div.querySelector(".kc-controls button").textContent === "End call", "button")
        assert.deepEqual(clients[0].sent[0], { type: "set_voice", speaker: "thalia" })
        assert.equal(div.querySelectorAll(".kc-controls button")[1].hidden, false)
    })

    it("ends the call from the same button", async () => {
        const div = block()
        await mount(div, deps())
        click(div.querySelector("button.kc-primary"))
        await until(() => div.querySelector(".kc-controls button").textContent === "End call", "call")
        click(div.querySelector(".kc-controls button"))
        assert.deepEqual(clients[0].calls, ["start", "end"])
        assert.equal(div.querySelector(".kc-controls button").textContent, "Start voice check")
    })

    it("explains a blocked microphone and keeps typing available", async () => {
        const div = block()
        await mount(div, deps({
            createClient: (options) => { const client = fakeClient(options); client.micError = { name: "NotAllowedError" }; clients.push(client); return client },
        }))
        click(div.querySelector("button.kc-primary"))
        await until(() => /microphone is blocked/.test(div.querySelector(".kc-note").textContent), "message")
        assert.equal(div.querySelector(".kc-controls button").textContent, "Start voice check")
        assert.equal(div.querySelector(".kc-controls button").disabled, false)
    })
})

describe("several checks on one page", () => {
    it("ends the other call when a new one starts, since there is one microphone", async () => {
        document.body.innerHTML = `<div class="knowledge-check" id="a"></div><div class="knowledge-check" id="b"></div>`
        const [first, second] = document.querySelectorAll("div.knowledge-check")
        await mount(first, deps())
        await mount(second, deps())
        click(first.querySelector("button.kc-primary"))
        await until(() => first.querySelector(".kc-controls button").textContent === "End call", "first call")
        click(second.querySelector("button.kc-primary"))
        await until(() => second.querySelector(".kc-controls button").textContent === "End call", "second call")
        assert.deepEqual(clients[0].calls, ["start", "end"])
        assert.equal(first.querySelector(".kc-controls button").textContent, "Start voice check")
        assert.deepEqual(clients[1].calls, ["start"])
    })

    it("leaves chapter narration paused when another check takes the microphone", async () => {
        document.body.innerHTML = `<div class="knowledge-check" id="a"></div><div class="knowledge-check" id="b"></div>`
        const [first, second] = document.querySelectorAll("div.knowledge-check")
        await mount(first, deps())
        await mount(second, deps())
        let resumed = 0
        document.addEventListener("availaaudio:resume", () => { resumed += 1 })
        click(first.querySelector("button.kc-primary"))
        await until(() => first.querySelector(".kc-controls button").textContent === "End call", "first call")
        click(second.querySelector("button.kc-primary"))
        await until(() => second.querySelector(".kc-controls button").textContent === "End call", "second call")
        await tick()
        assert.equal(resumed, 0)
    })
})

describe("when the server says no", () => {
    it("links a signed-out reader to sign in, and opens no connection", async () => {
        response = { status: 401, body: { error: "unauthenticated" } }
        const div = block()
        await mount(div, deps())
        click(div.querySelector("button.kc-primary"))
        await until(() => div.querySelector(".kc-note a"), "sign-in link")
        const link = new URL(div.querySelector(".kc-note a").href)
        assert.equal(link.origin + link.pathname, "https://app.availabooks.com/login")
        assert.equal(link.searchParams.get("next"), "https://js.availabooks.com/3.html")
        assert.equal(clients.length, 0)
    })

    it("says so at the daily limit", async () => {
        response = { status: 429, body: { error: "daily_limit" } }
        const div = block()
        await mount(div, deps())
        click(div.querySelector("button.kc-primary"))
        await until(() => /today's limit/.test(div.querySelector(".kc-note").textContent), "limit message")
        assert.equal(div.querySelector(".kc-note").getAttribute("data-kind"), "limit")
        assert.equal(clients.length, 0)
    })

    it("recovers from a network failure", async () => {
        const div = block()
        await mount(div, deps({ fetch: async (url) => { if (String(url) === "book.json") return { ok: false }; throw new Error("offline") } }))
        click(div.querySelector("button.kc-primary"))
        await until(() => /Something went wrong/.test(div.querySelector(".kc-note").textContent), "error")
        assert.equal(div.querySelector(".kc-controls button").disabled, false)
    })
})

describe("starting from the chapter tutor", () => {
    it("opens the call without a second click", async () => {
        const div = block()
        await mount(div, deps())
        const started = startMounted(div)
        await until(() => div.querySelector(".kc-controls button").textContent === "End call", "call")
        assert.equal(await started, true)
        assert.equal(clients.length, 1)
        assert.deepEqual(clients[0].calls, ["start"])
    })
})

describe("when the reader ends the call", () => {
    it("continues the chapter without waiting for the summary", async () => {
        const div = block()
        await mount(div, deps())
        let resumed = 0
        document.addEventListener("availaaudio:resume", () => { resumed += 1 })
        click(div.querySelector("button.kc-primary"))
        await until(() => div.querySelector(".kc-controls button").textContent === "End call", "call")
        click(div.querySelector(".kc-controls button"))
        await until(() => div.querySelector(".kc-controls button").textContent === "Start voice check", "ended")
        const client = clients[0]
        client.emit("custommessage", { type: "check_complete" })
        client.emit("statuschange", "listening")
        await tick()
        assert.equal(resumed, 1)
        assert.deepEqual(client.calls, ["start", "end"])
    })
})

describe("when the check is complete", () => {
    it("waits until the summary is spoken, then continues the chapter", async () => {
        const div = block()
        await mount(div, deps())
        let resumed = false
        document.addEventListener("availaaudio:resume", () => { resumed = true })
        click(div.querySelector("button.kc-primary"))
        await until(() => div.querySelector(".kc-controls button").textContent === "End call", "call")
        const client = clients[0]
        client.emit("statuschange", "speaking")
        client.emit("custommessage", { type: "check_complete" })
        await tick()
        assert.equal(div.querySelector(".kc-controls button").textContent, "End call")
        assert.equal(resumed, false)
        client.emit("statuschange", "listening")
        await until(() => div.querySelector(".kc-controls button").textContent === "Start voice check", "ended")
        assert.equal(resumed, true)
        assert.deepEqual(client.calls, ["start", "end"])
    })
})

describe("asking the narration bar to wait", () => {
    it("names itself in the request and in the answer, so only this check's end resumes narration", async () => {
        const div = block()
        await mount(div, deps())
        const heard = []
        for (const name of ["pause-request", "resume"]) {
            document.addEventListener(`availaaudio:${name}`, (event) => heard.push([name, event.detail && event.detail.by]))
        }
        const button = () => div.querySelector(".kc-controls button")
        click(div.querySelector("button.kc-primary"))
        await until(() => button().textContent === "End call", "call")
        click(button())
        await until(() => button().textContent === "Start voice check", "ended")
        assert.deepEqual(heard, [["pause-request", "knowledge-check"], ["resume", "knowledge-check"]])
    })
})

describe("running the same check twice", () => {
    it("continues the chapter after each run, not only the first", async () => {
        const div = block()
        await mount(div, deps())
        let resumed = 0
        document.addEventListener("availaaudio:resume", () => { resumed += 1 })
        const button = () => div.querySelector(".kc-controls button")
        // First run: the reader ends it early.
        click(div.querySelector("button.kc-primary"))
        await until(() => button().textContent === "End call", "first call")
        click(button())
        await until(() => button().textContent === "Start voice check", "first call ended")
        assert.equal(resumed, 1)
        // Second run: the tutor finishes and the check completes.
        click(button())
        await until(() => button().textContent === "End call", "second call")
        clients[0].emit("custommessage", { type: "check_complete" })
        clients[0].emit("statuschange", "listening")
        await until(() => button().textContent === "Start voice check", "second call ended")
        assert.equal(resumed, 2, "narration was left paused after the second run")
    })

    it("does not let a first run's completion cut a second run short", async () => {
        const div = block()
        await mount(div, deps())
        const button = () => div.querySelector(".kc-controls button")
        click(div.querySelector("button.kc-primary"))
        await until(() => button().textContent === "End call", "first call")
        clients[0].emit("custommessage", { type: "check_complete" })
        clients[0].emit("statuschange", "listening")
        await until(() => button().textContent === "Start voice check", "first call ended")
        click(button())
        await until(() => button().textContent === "End call", "second call")
        clients[0].emit("statuschange", "listening")
        await tick()
        assert.equal(button().textContent, "End call", "the second call was ended by the first one's completion")
    })
})

describe("the conversation", () => {
    async function started() {
        const div = block()
        await mount(div, deps())
        click(div.querySelector("button.kc-primary"))
        await until(() => div.querySelector(".kc-controls button").textContent === "End call", "call")
        return { div, client: clients[0] }
    }

    it("shows the transcript, status and what the learner is saying", async () => {
        const { div, client } = await started()
        client.emit("statuschange", "thinking")
        client.emit("interimtranscript", "a closure is")
        client.emit("transcriptchange", [
            { role: "assistant", text: "What is a closure?" },
            { role: "user", text: "A function that remembers." },
        ])
        assert.equal(div.querySelector(".kc-status").textContent, "Thinking…")
        assert.equal(div.querySelector(".kc-interim").textContent, "a closure is")
        const messages = [...div.querySelectorAll(".kc-msg")]
        assert.deepEqual(messages.map((message) => message.dataset.role), ["assistant", "user"])
        assert.match(messages[0].textContent, /Tutor.*What is a closure\?/)
        assert.match(messages[1].textContent, /You.*A function that remembers\./)
    })

    it("sends typed answers through the same agent", async () => {
        const { div, client } = await started()
        const input = div.querySelector(".kc-text input")
        input.value = "  ready  "
        div.querySelector(".kc-text").dispatchEvent(new dom.window.Event("submit", { cancelable: true }))
        await until(() => client.texts.length === 1, "typed message")
        assert.deepEqual(client.texts, ["ready"])
        assert.equal(input.value, "")
    })

    it("ignores an empty typed message", async () => {
        const { div, client } = await started()
        div.querySelector(".kc-text").dispatchEvent(new dom.window.Event("submit", { cancelable: true }))
        await tick()
        assert.deepEqual(client.texts, [])
    })

    it("changes voice mid-call with a preview, and remembers the choice", async () => {
        const { div, client } = await started()
        const select = div.querySelector("select")
        select.value = "orion"
        select.dispatchEvent(new dom.window.Event("change"))
        assert.deepEqual(client.sent.at(-1), { type: "set_voice", speaker: "orion", preview: true })
        assert.equal(dom.window.localStorage.getItem("knowledge-check-voice"), "orion")
        assert.match(div.querySelector(".kc-voice-info").textContent, /Masculine/)
    })

    it("mutes and unmutes", async () => {
        const { div, client } = await started()
        const mute = div.querySelectorAll(".kc-controls button")[1]
        click(mute)
        client.emit("mutechange", true)
        assert.deepEqual(client.calls.at(-1), "mute")
        assert.equal(mute.textContent, "Unmute mic")
    })

    it("lets the learner type without starting a call, with no preview on voice change", async () => {
        const div = block()
        await mount(div, deps())
        const input = div.querySelector(".kc-text input")
        input.value = "hello"
        div.querySelector(".kc-text").dispatchEvent(new dom.window.Event("submit", { cancelable: true }))
        await until(() => clients[0] && clients[0].texts.length === 1, "typed message")
        const select = div.querySelector("select")
        select.value = "luna"
        select.dispatchEvent(new dom.window.Event("change"))
        assert.equal(clients[0].sent.at(-1).preview, false)
        assert.deepEqual(clients[0].calls, [])
    })
})

describe("the RECAP results card", () => {
    const CARD = "=== AVAILABOOKS RECAP v1 ===\nsession: K7Q2-M9XA\nreflect: 4/5 | Good.\n=== END ==="
    const resultsButton = (div) => [...div.querySelectorAll(".kc-controls button")].find((button) => button.textContent === "Get my results")

    it("hands the tutor's card to RECAP when the check is done", async () => {
        const div = block()
        const cards = []
        await mount(div, deps(), { onResults: (card) => cards.push(card) })
        click(div.querySelector("button.kc-primary"))
        await until(() => div.querySelector(".kc-controls button").textContent === "End call", "call")
        const client = clients[0]
        client.emit("custommessage", { type: "check_complete" })
        await until(() => div.querySelector(".kc-controls button").textContent === "Start voice check", "ended")
        assert.equal(resultsButton(div).hidden, true)
        client.emit("custommessage", { type: "recap_results_pending" })
        assert.equal(div.querySelector(".kc-note").textContent, "Writing your results…")
        client.emit("custommessage", { type: "recap_results", card: CARD })
        assert.deepEqual(cards, [CARD])
        assert.equal(div.querySelector(".kc-note").textContent, "Your results are saved below.")
    })

    it("offers results after a call the reader ended early, and asks the server for them", async () => {
        const div = block()
        await mount(div, deps(), { onResults: () => {} })
        click(div.querySelector("button.kc-primary"))
        await until(() => div.querySelector(".kc-controls button").textContent === "End call", "call")
        assert.equal(resultsButton(div).hidden, true)
        click(div.querySelector(".kc-controls button"))
        await until(() => resultsButton(div).hidden === false, "results button")
        click(resultsButton(div))
        await until(() => clients[0].sent.some((message) => message.type === "request_results"), "request")
        assert.equal(resultsButton(div).hidden, true)
        clients[0].emit("custommessage", { type: "recap_results_failed", reason: "empty" })
        assert.match(div.querySelector(".kc-note").textContent, /Answer a few questions first/)
        clients[0].emit("custommessage", { type: "recap_results_failed", reason: "model" })
        assert.equal(resultsButton(div).hidden, false)
    })
})
