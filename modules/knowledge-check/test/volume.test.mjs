import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { volumeContext, withPageVolume } from "../src/volume.js"

class FakeNode {
    constructor(kind) { this.kind = kind; this.connections = [] }
    connect(node) { this.connections.push(node) }
}
class FakeGain extends FakeNode {
    constructor() {
        super("gain")
        this.gain = { value: 1, eased: [], setTargetAtTime(level, time, constant) { this.eased.push({ level, time, constant }) } }
    }
}
/** The parts of AudioContext the voice client uses, recording what is connected to what. */
class FakeAudioContext {
    constructor(options) {
        this.options = options
        this.currentTime = 4
        this.closed = false
        this.realDestination = new FakeNode("destination")
    }
    get destination() { return this.realDestination }
    createGain() { return new FakeGain() }
    createMediaStreamDestination() {
        const node = new FakeNode("stream-destination")
        node.stream = { id: "the-stream" }
        return node
    }
    close() { this.closed = true; return Promise.resolve() }
}

/** A stand-in for page-volume.js. */
function fakeVolume(initial = { volume: 1, muted: false }) {
    let state = initial
    const listeners = new Set()
    return {
        subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener) },
        set(next) { state = { ...state, ...next }; listeners.forEach((listener) => listener(state)) },
        get listeners() { return listeners },
    }
}

describe("volumeContext", () => {
    it("puts a gain in front of the context's own destination, at the current volume", () => {
        const Context = volumeContext(FakeAudioContext, fakeVolume({ volume: 0.4, muted: false }))
        const ctx = new Context({ sampleRate: 48000 })
        assert.deepEqual(ctx.options, { sampleRate: 48000 }, "passes the voice client's own options through")
        assert.equal(ctx.destination.kind, "gain")
        assert.equal(ctx.destination.gain.value, 0.4)
        assert.deepEqual(ctx.destination.connections, [ctx.realDestination])
    })

    it("puts a gain in front of the stream destination the client plays through, and keeps its stream", () => {
        const Context = volumeContext(FakeAudioContext, fakeVolume({ volume: 0.7, muted: false }))
        const ctx = new Context()
        const destination = ctx.createMediaStreamDestination()
        assert.equal(destination.kind, "gain")
        assert.equal(destination.gain.value, 0.7)
        assert.deepEqual(destination.stream, { id: "the-stream" })
        assert.equal(destination.connections[0].kind, "stream-destination")
        assert.equal(destination.connections[0].stream, destination.stream)
    })

    it("follows later changes smoothly, and goes silent when muted", () => {
        const volume = fakeVolume()
        const ctx = new (volumeContext(FakeAudioContext, volume))()
        const stream = ctx.createMediaStreamDestination()
        volume.set({ volume: 0.5 })
        volume.set({ muted: true })
        volume.set({ muted: false })
        for (const node of [ctx.destination, stream]) {
            assert.deepEqual(node.gain.eased.map((step) => step.level), [0.5, 0, 0.5])
            assert.ok(node.gain.eased.every((step) => step.time === 4 && step.constant > 0))
        }
    })

    it("starts silent, not full, when the page is already muted", () => {
        const ctx = new (volumeContext(FakeAudioContext, fakeVolume({ volume: 0.8, muted: true })))()
        assert.equal(ctx.destination.gain.value, 0)
    })

    it("stops following when the context is closed", async () => {
        const volume = fakeVolume()
        const ctx = new (volumeContext(FakeAudioContext, volume))()
        ctx.createMediaStreamDestination()
        assert.equal(volume.listeners.size, 2)
        await ctx.close()
        assert.equal(ctx.closed, true)
        assert.equal(volume.listeners.size, 0)
    })
})

describe("withPageVolume", () => {
    function setup({ withVolume = true, withContext = true } = {}) {
        const win = {}
        if (withContext) win.AudioContext = FakeAudioContext
        if (withVolume) win.availaVolume = fakeVolume({ volume: 0.3, muted: false })
        const seen = []
        const client = {
            async startCall() {
                // What the voice client does while a call starts: build its audio context.
                seen.push(new win.AudioContext({ sampleRate: 48000 }))
                return "started"
            },
        }
        return { win, client: withPageVolume(client, win), seen }
    }

    it("gives the call a context that follows the page volume, then puts the browser's back", async () => {
        const { win, client, seen } = setup()
        assert.equal(await client.startCall(), "started")
        assert.equal(seen[0].destination.gain.value, 0.3)
        assert.equal(win.AudioContext, FakeAudioContext)
    })

    it("puts the browser's context back even when starting the call fails", async () => {
        const { win } = setup()
        const failing = withPageVolume({ startCall: async () => { throw new Error("no microphone") } }, win)
        await assert.rejects(() => failing.startCall(), /no microphone/)
        assert.equal(win.AudioContext, FakeAudioContext)
    })

    it("leaves the call alone on a page without the page volume", async () => {
        const { client, seen } = setup({ withVolume: false })
        await client.startCall()
        assert.equal(seen[0].kind, undefined)
        assert.equal(seen[0].destination.kind, "destination")
    })

    it("does nothing where the browser has no AudioContext", async () => {
        const { client } = setup({ withContext: false })
        await assert.rejects(() => client.startCall(), TypeError, "the client's own call, unchanged")
    })

    it("finds the page volume when the call starts, even if it loaded after the client was made", async () => {
        const { win, client, seen } = setup({ withVolume: false })
        win.availaVolume = fakeVolume({ volume: 0.6, muted: false })
        await client.startCall()
        assert.equal(seen[0].destination.gain.value, 0.6)
    })
})
