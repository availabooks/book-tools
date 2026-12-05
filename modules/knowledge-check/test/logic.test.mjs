import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
    appHost, appOrigin, bookSlug, chapterPath, checkQuery, clientOptions, describeStatus,
    loginUrl, micMessage, statusUrl,
} from "../src/logic.js"
import { DEFAULT_VOICE, VOICES, voiceDetail, voiceGroups, voiceLabel } from "../src/voices.js"

describe("bookSlug", () => {
    it("prefers the book's own appSlug", () => {
        assert.equal(bookSlug({ appSlug: "JS" }, { hostname: "x.availabooks.org", pathname: "/3" }), "js")
    })
    it("falls back to the subdomain, ignoring platform hosts", () => {
        assert.equal(bookSlug(null, { hostname: "sql.availabooks.org", pathname: "/3" }), "sql")
        assert.equal(bookSlug({}, { hostname: "app.availabooks.org", pathname: "/js/3" }), "js")
        assert.equal(bookSlug({}, { hostname: "local.availabooks.org", pathname: "/blaw/2" }), "blaw")
    })
    it("then to the first path segment", () => {
        assert.equal(bookSlug(null, { hostname: "availabooks.org", pathname: "/Genai101/4.html" }), "genai101")
    })
})

describe("chapterPath", () => {
    it("keeps the path on a book's own subdomain", () => {
        assert.equal(chapterPath("js", "/3.html"), "/3.html")
        assert.equal(chapterPath("js", "/3"), "/3")
    })
    it("drops the slug when reached as availabooks.org/slug/...", () => {
        assert.equal(chapterPath("js", "/js/3.html"), "/3.html")
        assert.equal(chapterPath("js", "/js/part/3"), "/part/3")
    })
    it("drops an author's draft-preview prefix too", () => {
        assert.equal(chapterPath("blaw", "/draft/elijah-allen/blaw/6.html"), "/6.html")
    })
    it("only matches a whole segment", () => {
        assert.equal(chapterPath("js", "/json/3.html"), "/json/3.html")
        assert.equal(chapterPath("js", "/xjs/3.html"), "/xjs/3.html")
    })
})

describe("urls and options", () => {
    const query = checkQuery({ book: "js", chapter: "/3.html", block: "ch3" })

    it("names the check by book, chapter and block only", () => {
        assert.deepEqual(query, { book: "js", chapter: "/3.html", block: "ch3" })
    })
    it("builds the status url, encoding the chapter path", () => {
        assert.equal(
            statusUrl("https://app.availabooks.org", query),
            "https://app.availabooks.org/api/knowledge-check/status?book=js&chapter=%2F3.html&block=ch3",
        )
    })
    it("uses only the origin of the app url, with a default", () => {
        assert.equal(appOrigin("https://local.availabooks.org:2732/some/path"), "https://local.availabooks.org:2732")
        assert.equal(appOrigin(""), "https://app.availabooks.org")
        assert.equal(appOrigin("not a url"), "https://app.availabooks.org")
        assert.equal(appHost("https://local.availabooks.org:2732"), "local.availabooks.org:2732")
    })
    it("points the voice client at the app host", () => {
        const options = clientOptions("https://app.availabooks.org", query)
        assert.deepEqual(options, {
            agent: "KnowledgeCheckAgent", name: "session", host: "app.availabooks.org", query,
            interruptThreshold: 2,
        })
    })
    it("never lets microphone loudness interrupt the tutor, since it can't tell an echo from the learner", () => {
        // RMS levels run 0 to 1, so a threshold above 1 can't be crossed.
        assert.ok(clientOptions("https://app.availabooks.org", query).interruptThreshold > 1)
    })
    it("sends a signed-out reader to sign in and back", () => {
        const url = new URL(loginUrl("https://app.availabooks.org", "https://js.availabooks.org/3.html"))
        assert.equal(url.pathname, "/login")
        assert.equal(url.searchParams.get("next"), "https://js.availabooks.org/3.html")
    })
})

describe("describeStatus", () => {
    it("is ready on 200", () => assert.equal(describeStatus(200, { ok: true }).kind, "ready"))
    it("asks for sign-in on 401", () => assert.equal(describeStatus(401, { error: "unauthenticated" }).kind, "signin"))
    it("stops at the daily limit on 429", () => assert.equal(describeStatus(429, { error: "daily_limit" }).kind, "limit"))
    it("says unavailable for unknown books and setup mistakes", () => {
        assert.equal(describeStatus(404, { error: "unknown_book" }).kind, "unavailable")
        assert.equal(describeStatus(400, { error: "bad_request" }).kind, "unavailable")
        assert.equal(describeStatus(403, { error: "forbidden_origin" }).kind, "unavailable")
        assert.equal(describeStatus(403, { error: "paid_account_required" }).kind, "paid")
    })
    it("treats anything else as a retryable error", () => {
        assert.equal(describeStatus(500, null).kind, "error")
        assert.equal(describeStatus(0, null).kind, "error")
    })
})

describe("micMessage", () => {
    it("explains a blocked, missing or failed microphone and offers typing", () => {
        assert.match(micMessage({ name: "NotAllowedError" }), /blocked/)
        assert.match(micMessage({ name: "NotFoundError" }), /No microphone/)
        assert.match(micMessage(new Error("x")), /type your answers/)
        assert.match(micMessage(null), /type your answers/)
    })
})

describe("voices", () => {
    it("lists the 40 Aura-2 voices, each described", () => {
        const names = Object.keys(VOICES)
        assert.equal(names.length, 40)
        for (const name of names) {
            assert.match(VOICES[name].gender, /^[FM]$/)
            assert.ok(VOICES[name].accent && VOICES[name].traits, name)
        }
        assert.ok(VOICES[DEFAULT_VOICE])
    })
    it("groups every voice exactly once", () => {
        const grouped = voiceGroups().flatMap((group) => group.names)
        assert.equal(new Set(grouped).size, 40)
        assert.deepEqual(voiceGroups().map((group) => group.label), ["Feminine", "Masculine"])
    })
    it("labels and describes a voice", () => {
        assert.equal(voiceLabel("thalia"), "Thalia · American · clear, confident")
        assert.equal(voiceDetail("draco"), "Masculine · British · Warm, Approachable, Trustworthy, Baritone")
        assert.equal(voiceLabel("unknown"), "Unknown")
        assert.equal(voiceDetail("unknown"), "")
    })
})
