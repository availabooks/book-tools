// Pure helpers for the knowledge-check widget: no DOM, so tests can import them directly.

export const AGENT_NAME = "KnowledgeCheckAgent"
const SESSION_NAME = "session"
const DEFAULT_APP_URL = "https://app.availabooks.com"

/**
 * The book's slug: the book's own appSlug when it has one, else the subdomain
 * (js.availabooks.com), else the first path segment (availabooks.com/js/3).
 * @param {{ appSlug?: string } | null | undefined} bookInfo - Parsed book.json, if it loaded.
 * @param {{ hostname: string, pathname: string }} location - The page's location.
 */
export function bookSlug(bookInfo, location) {
    const fromBook = String((bookInfo && bookInfo.appSlug) || "").trim().toLowerCase()
    if (fromBook) return fromBook
    const host = /^([a-z0-9-]+)\.availabooks\.com$/.exec(location.hostname)
    if (host && !["app", "www", "dev", "local"].includes(host[1])) return host[1]
    return (location.pathname.split("/")[1] || "").toLowerCase()
}

/**
 * The chapter page's path inside its book, as the book's own site serves it. Everything up to
 * and including the book's own folder is dropped, so these all give "/3.html":
 * "/3.html" (a book's own domain), "/js/3.html" (availabooks.com/js/...), and
 * "/draft/someone/js/3.html" (an author's draft preview).
 * @param {string} slug - The book's slug.
 * @param {string} pathname - The page's location.pathname.
 */
export function chapterPath(slug, pathname) {
    const marker = `/${slug}/`
    const at = pathname.indexOf(marker)
    return at === -1 ? pathname : pathname.slice(at + marker.length - 1)
}

/**
 * Query parameters naming one check. The server builds the tutor from the published
 * page these point at, so the browser sends nothing else.
 * @param {{ book: string, chapter: string, block: string }} check - Which block on which page.
 */
export function checkQuery({ book, chapter, block }) {
    return { book, chapter, block }
}

/**
 * @param {string} appUrl - Origin of the Availabooks app (globals.appUrl).
 * @param {Record<string, string>} query - From checkQuery.
 */
export function statusUrl(appUrl, query) {
    return `${appOrigin(appUrl)}/api/knowledge-check/status?${new URLSearchParams(query)}`
}

/** @param {string} appUrl - Origin of the Availabooks app. */
export function appOrigin(appUrl) {
    try {
        return new URL(appUrl || DEFAULT_APP_URL).origin
    } catch {
        return DEFAULT_APP_URL
    }
}

/** @param {string} appUrl - Origin of the Availabooks app. */
export function appHost(appUrl) {
    return new URL(appOrigin(appUrl)).host
}

/**
 * Where to send a signed-out reader, returning them to this page afterwards.
 * @param {string} appUrl - Origin of the Availabooks app.
 * @param {string} pageHref - The current page's full URL.
 */
export function loginUrl(appUrl, pageHref) {
    return `${appOrigin(appUrl)}/login?${new URLSearchParams({ next: pageHref })}`
}

// The page never interrupts the tutor from how loud the microphone is: loudness can't tell the
// learner from the tutor's own voice coming out of speakers. The server decides from the words
// the speech model hears (app/src/knowledge-check/echo-guard.ts) and tells the page to stop
// playing. The client's level runs 0 to 1, so a threshold above 1 can never be crossed.
const NEVER_INTERRUPT = 2

/**
 * Options for the voice client that opens the WebSocket.
 * @param {string} appUrl - Origin of the Availabooks app.
 * @param {Record<string, string>} query - From checkQuery.
 */
export function clientOptions(appUrl, query) {
    return { agent: AGENT_NAME, name: SESSION_NAME, host: appHost(appUrl), query, interruptThreshold: NEVER_INTERRUPT }
}

/**
 * What the status preflight means for the reader.
 * @param {number} status - HTTP status of /api/knowledge-check/status.
 * @param {{ error?: string, turnsLeft?: number } | null} body - Parsed JSON, if any.
 * @returns {{ kind: "ready" | "signin" | "limit" | "paid" | "unavailable" | "error", message: string }}
 */
export function describeStatus(status, body) {
    const error = body && body.error
    if (status === 200) return { kind: "ready", message: "" }
    if (status === 401) return { kind: "signin", message: "Sign in to your Availabooks account to use the knowledge check." }
    if (status === 429) return { kind: "limit", message: "You've reached today's limit for voice practice. Come back tomorrow." }
    if (status === 404 || error === "unknown_book") {
        return { kind: "unavailable", message: "The knowledge check isn't available for this book yet." }
    }
    if (status === 400) return { kind: "unavailable", message: "This knowledge check isn't set up correctly. Please tell the author." }
    if (status === 403 && error === "paid_account_required") {
        return { kind: "paid", message: "The AvailaBooks voice tutor comes with a paid AvailaBooks account. You can still run RECAP with your own AI." }
    }
    if (status === 403) return { kind: "unavailable", message: "This page isn't allowed to start a knowledge check." }
    return { kind: "error", message: "Something went wrong starting the knowledge check. Please try again." }
}

/**
 * A readable message for a microphone failure.
 * @param {{ name?: string } | null | undefined} error - From getUserMedia, or a voice client error.
 */
export function micMessage(error) {
    const name = error && error.name
    if (name === "NotAllowedError" || name === "SecurityError") {
        return "The microphone is blocked. Allow it in your browser, or type your answers instead."
    }
    if (name === "NotFoundError" || name === "OverconstrainedError") {
        return "No microphone was found. You can type your answers instead."
    }
    return "Couldn't start the microphone. You can type your answers instead."
}
