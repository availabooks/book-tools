// Synced storage: a small key/value store for reader state (skills a reader
// marked as known, font zoom, and whatever comes next). Signed-out readers keep
// it in this browser's localStorage. When a signed-in reader's account holds
// the "sync" entitlement, the same values mirror to an account copy so they
// follow the login to other browsers and devices:
//   - free (Google) accounts: their Teather folder, through the app's hidden
//     /teather-bridge iframe (app/public/teather-bridge.js), which is already
//     signed in to Teather. Values the app kept for them before (R2) are moved
//     over the first time, then removed from the app.
//   - AvailaBooks accounts, or when the bridge can't be used (a site outside
//     availabooks.com, or Teather signed in as someone else): the Pro app's
//     /api/state (R2: users/{id}/state/{key}.json).
//
//     const store = syncedStorage.define("learner-known:js", {
//         initial: () => [],
//         merge: "union",      // "union" | "newest" | "account" | (local, account) => merged
//     })
//     store.get()              // current value, synchronously
//     store.set(value)         // saves here now; queues the account write when syncing
//     store.subscribe(fn)      // fn(value) when the value changes under the page
//     await store.refresh()    // pulls the account copy now (another device may have changed it);
//                              // resolves { value, fromAccount }, rejects when the account can't be reached
//
// Keys look like "feature" or "feature:scope" (lowercase feature name, then
// letters, digits, "_" or "-"), matching app/src/r2/paths.ts's isValidStateKey.
//
// Each browser keeps two copies:
//   - the anonymous copy under the bare key ("learner-known:js"), always here;
//   - the signed-in copy under "u:<userId>:<key>", a cache of the account.
// On sign-in, whatever the reader did while signed out is merged into the
// account, so their free-tier work carries over. On sign-out, the signed-in
// copy is deleted, so a shared lab computer doesn't keep the last student's
// data, and the page goes back to the anonymous copy.
//
// Loaded by template.html before system.js, which calls setUser() whenever
// /api/auth/me answers (and settle() when it can't be reached).
(function () {
    "use strict"

    const META = "synced-storage:meta"          // per key: { updatedAt, etag?, dirty?, adoptedAt? }
    const LAST_USER = "synced-storage:user"     // last signed-in id, so a reload shows their copy at once
    const KEY_PATTERN = /^[a-z][a-z0-9-]*(:[_a-zA-Z0-9][_a-zA-Z0-9-]*)*$/
    const BATCH_MAX = 25                        // app/src/state/user-state.ts STATE_BATCH_MAX
    const MERGES = ["union", "newest", "account"]
    const BRIDGE = "availabooks-state"          // app/public/teather-bridge.js
    const BRIDGE_TIMEOUT_MS = 8000

    const stores = new Map()                    // key -> record
    let userId = null                           // whose copy is active, or null for anonymous
    let confirmed = false                       // true once /api/auth/me has said who this is
    let pushTimer = null
    const pullKeys = new Set()
    let pullScheduled = false
    let backend = Promise.resolve("http")       // where the account copy lives: "http" (the app) or "teather"
    let backendKind = "http"                    // the same, once known
    let bridge = null                           // the hidden /teather-bridge iframe, once opened
    const movingFromApp = new Set()             // keys just found in the app's copy, to be moved to Teather

    // ---- browser storage (every access guarded: private windows, blocked storage) ----

    function area(kind) {
        try {
            return kind === "session" ? window.sessionStorage : window.localStorage
        } catch (error) {
            return null
        }
    }

    function readJson(storage, name) {
        try {
            const raw = storage ? storage.getItem(name) : null
            return raw === null ? undefined : JSON.parse(raw)
        } catch (error) {
            return undefined
        }
    }

    function writeJson(storage, name, value) {
        try {
            if (!storage) return
            if (value === undefined) storage.removeItem(name)
            else storage.setItem(name, JSON.stringify(value))
        } catch (error) {
            // full or blocked: the in-memory value still lasts for this page
        }
    }

    function userPrefix(id) {
        return `u:${id}:`
    }

    /** Where a store's active copy lives: the signed-in copy only for local stores. */
    function localName(key, kind, id = userId) {
        return id && kind === "local" ? userPrefix(id) + key : key
    }

    function metaName(id = userId) {
        return id ? userPrefix(id) + META : META
    }

    function readMeta(id = userId) {
        const meta = readJson(area("local"), metaName(id))
        return meta && typeof meta === "object" ? meta : {}
    }

    function updateMeta(key, fields, id = userId) {
        const meta = readMeta(id)
        meta[key] = { ...meta[key], ...fields }
        writeJson(area("local"), metaName(id), meta)
        return meta[key]
    }

    // ---- merging ----

    function sameValue(a, b) {
        return JSON.stringify(a) === JSON.stringify(b)
    }

    /**
     * Merges two versions of a value. Each side is { value, updatedAt }, or
     * null when that side has nothing.
     */
    function merge(record, local, account) {
        if (!account) return local ? local.value : record.initial()
        if (!local) return account.value
        const rule = record.merge
        if (typeof rule === "function") return rule(local.value, account.value)
        if (rule === "account") return account.value
        if (rule === "union" && Array.isArray(local.value) && Array.isArray(account.value)) {
            const seen = new Set(account.value.map((item) => JSON.stringify(item)))
            return [...account.value, ...local.value.filter((item) => !seen.has(JSON.stringify(item)))]
        }
        // "newest" (and "union" over values that aren't arrays)
        return (local.updatedAt || "") > (account.updatedAt || "") ? local.value : account.value
    }

    // ---- stores ----

    function valid(record, value) {
        if (value === undefined) return false
        try {
            return record.validate ? Boolean(record.validate(value)) : true
        } catch (error) {
            return false
        }
    }

    function loadValue(record) {
        const stored = readJson(area(record.storage), localName(record.key, record.storage))
        return valid(record, stored) ? stored : record.initial()
    }

    /** True when this store's writes should reach the account copy. */
    function mirrored(record) {
        return userId !== null && record.storage === "local"
    }

    /** Sets the page's value and tells subscribers, when it actually changed. */
    function notify(record, value) {
        if (sameValue(value, record.value)) return
        record.value = value
        for (const listener of record.listeners) {
            try {
                listener(value)
            } catch (error) {
                console.error("synced-storage: subscriber failed", error)
            }
        }
    }

    /** Writes the active copy and its metadata; doesn't touch record.value. */
    function persist(record, value, fields) {
        writeJson(area(record.storage), localName(record.key, record.storage), value)
        if (record.storage === "local") updateMeta(record.key, fields)
    }

    function settle(record) {
        if (record.resolveReady) {
            record.resolveReady(record.value)
            record.resolveReady = null
        }
    }

    function define(key, options = {}) {
        if (stores.has(key)) return stores.get(key).handle
        if (!KEY_PATTERN.test(key) || key.length > 128) {
            throw new Error(`synced-storage: invalid key "${key}"`)
        }
        const mergeRule = options.merge ?? "newest"
        if (typeof mergeRule !== "function" && !MERGES.includes(mergeRule)) {
            throw new Error(`synced-storage: unknown merge "${mergeRule}" for "${key}"`)
        }
        const initial = typeof options.initial === "function" ? options.initial : () => options.initial ?? null

        const record = {
            key,
            initial,
            merge: mergeRule,
            validate: options.validate,
            storage: options.storage === "session" ? "session" : "local",
            debounceMs: options.debounceMs ?? 2000,
            listeners: new Set(),
            value: undefined,
            resolveReady: null,
        }
        record.value = loadValue(record)
        const ready = new Promise((resolve) => { record.resolveReady = resolve })

        record.handle = Object.freeze({
            key,
            ready,
            get: () => record.value,
            set: (value) => set(record, value),
            update: (fn) => set(record, fn(record.value)),
            refresh: () => refresh(record, ready),
            subscribe(listener) {
                record.listeners.add(listener)
                return () => record.listeners.delete(listener)
            },
        })
        stores.set(key, record)

        if (confirmed && mirrored(record)) queuePull(key)
        else if (confirmed || record.storage !== "local") settle(record)
        // otherwise ready waits for setUser()/settle()
        return record.handle
    }

    /**
     * Pulls one store's account copy now, for a page that knows another
     * device may have changed it. Signed out, it rereads this browser's copy.
     * @param {object} record - The store's record.
     * @param {Promise} ready - The store's ready promise.
     * @returns {Promise<{value: *, fromAccount: boolean}>} Rejects when the account copy can't be reached.
     */
    async function refresh(record, ready) {
        if (record.storage !== "local") return { value: record.value, fromAccount: false }
        // ready waits for /api/auth/me, which may never answer
        let timer
        await Promise.race([ready, new Promise((resolve) => { timer = setTimeout(resolve, BRIDGE_TIMEOUT_MS) })])
        clearTimeout(timer)
        if (!confirmed || !mirrored(record)) {
            notify(record, loadValue(record))
            return { value: record.value, fromAccount: false }
        }
        if (!(await pull([record.key], { fresh: true }))) {
            throw new Error("synced-storage: couldn't reach the account copy")
        }
        return { value: record.value, fromAccount: true }
    }

    function set(record, value) {
        if (!valid(record, value)) {
            console.warn(`synced-storage: ignored an invalid value for "${record.key}"`, value)
            return
        }
        record.value = value
        const updatedAt = new Date().toISOString()
        if (mirrored(record)) {
            // dirty even before /api/auth/me confirms the user; push() waits for that
            persist(record, value, { updatedAt, dirty: true })
            schedulePush(record.debounceMs)
        } else {
            persist(record, value, { updatedAt })
        }
    }

    // ---- talking to the Pro app ----

    function appUrl() {
        return (window.globals && window.globals.appUrl) || "https://app.availabooks.com"
    }

    function stateUrl(path = "") {
        return `${appUrl()}/api/state${path}`
    }

    /** fresh: skip caches, because another device may have just changed these keys. */
    async function fetchStates(keys, fresh = false) {
        return (await backend) === "teather" ? fetchFromTeather(keys, fresh) : fetchFromApp(keys, fresh)
    }

    async function postBatch(items, keepalive) {
        if ((await backend) !== "teather") return postToApp(items, keepalive)
        const reply = await askBridge("set", { items: items.map(({ key, value }) => ({ key, value })) })
        return reply.results || []
    }

    async function fetchFromApp(keys, fresh = false) {
        const response = await fetch(stateUrl(`?keys=${keys.map(encodeURIComponent).join(",")}`), {
            credentials: "include",
            cache: fresh ? "no-store" : "default",
            headers: { Accept: "application/json" },
        })
        if (!response.ok) throw new Error(`GET /api/state ${response.status}`)
        return (await response.json()).items || {}
    }

    // text/plain keeps this a CORS "simple" request: browsers won't reliably
    // preflight a keepalive fetch, and the server's Origin check still guards it.
    async function postToApp(items, keepalive) {
        const response = await fetch(stateUrl("/batch"), {
            method: "POST",
            credentials: "include",
            keepalive,
            headers: { "Content-Type": "text/plain;charset=UTF-8" },
            body: JSON.stringify({ items }),
        })
        if (!response.ok) throw new Error(`POST /api/state/batch ${response.status}`)
        return (await response.json()).results || []
    }

    /** Removes the app's copy of a key once it has moved to Teather. */
    function removeFromApp(key) {
        fetch(stateUrl(`/${encodeURIComponent(key)}`), { method: "DELETE", credentials: "include" })
            .catch(() => {}) // it stays in the app until a later move; nothing reads it there meanwhile
    }

    // ---- talking to Teather, through the app's bridge iframe ----

    function openBridge() {
        if (bridge) return bridge
        const url = `${appUrl()}/teather-bridge`
        const frame = document.createElement("iframe")
        frame.src = url
        frame.hidden = true
        frame.tabIndex = -1
        frame.title = "AvailaBooks sync"
        frame.setAttribute("aria-hidden", "true")
        const loaded = new Promise((resolve, reject) => {
            frame.addEventListener("load", resolve, { once: true })
            setTimeout(() => reject(new Error("synced-storage: the Teather bridge didn't load")), BRIDGE_TIMEOUT_MS)
        })
        loaded.catch(() => {})
        bridge = { frame, origin: new URL(url).origin, loaded, pending: new Map(), nextId: 1 }
        ;(document.body || document.documentElement).appendChild(frame)
        return bridge
    }

    async function askBridge(op, fields = {}) {
        const b = openBridge()
        await b.loaded
        return new Promise((resolve, reject) => {
            const id = b.nextId++
            const timer = setTimeout(() => {
                b.pending.delete(id)
                reject(new Error("synced-storage: the Teather bridge didn't answer"))
            }, BRIDGE_TIMEOUT_MS)
            b.pending.set(id, (reply) => {
                clearTimeout(timer)
                if (reply.ok) resolve(reply)
                else reject(new Error(`synced-storage: Teather bridge: ${reply.error}`))
            })
            b.frame.contentWindow.postMessage({ bridge: BRIDGE, id, op, ...fields }, b.origin)
        })
    }

    window.addEventListener("message", (event) => {
        const message = event.data
        if (!bridge || event.origin !== bridge.origin || !message || message.bridge !== BRIDGE) return
        if (message.type === "change") {
            // another device or tab changed a key in the reader's Teather folder
            const record = stores.get(message.key)
            if (record && mirrored(record) && backendKind === "teather") {
                const account = message.value === null ? null : { value: message.value, updatedAt: message.updatedAt }
                if (adopt(record, account)) schedulePush(record.debounceMs)
            }
            return
        }
        const done = bridge.pending.get(message.id)
        if (done) {
            bridge.pending.delete(message.id)
            done(message)
        }
    })

    /**
     * Where this reader's account copy lives: Teather for a free (Google) account whose Teather sign-in on the
     * app is the same person, otherwise the app.
     */
    async function chooseBackend(user) {
        if (user.accountType !== "google" || !user.email) return "http"
        // only availabooks.com pages share the app's Teather sign-in (and may frame the bridge)
        if (!/(^|\.)availabooks\.com$/.test(window.location.hostname)) return "http"
        try {
            const hello = await askBridge("hello")
            if (hello.email && hello.email === String(user.email).toLowerCase()) return "teather"
        } catch (error) {
            console.warn("synced-storage: keeping reader state in the app; Teather can't be reached here", error)
        }
        return "http"
    }

    /**
     * Loads keys from Teather. A key Teather doesn't have yet is looked up once in the app's copy (R2), so a
     * reader's earlier settings move over; pull() then sends those to Teather and removes them from the app.
     */
    async function fetchFromTeather(keys, fresh = false) {
        // fresh asks the bridge to pull the reader's Teather folder first (a bridge without it reads its copy)
        const items = (await askBridge("get", { keys, fresh })).items || {}
        const meta = readMeta()
        const unchecked = keys.filter((key) => !items[key] && !(meta[key] && meta[key].appChecked))
        if (unchecked.length) {
            try {
                const old = await fetchFromApp(unchecked)
                for (const key of unchecked) {
                    if (old[key]) {
                        items[key] = old[key]
                        movingFromApp.add(key)
                    }
                    updateMeta(key, { appChecked: true })
                }
            } catch (error) {
                // the app couldn't be reached: look again on a later page
            }
        }
        return items
    }

    // ---- pulling the account copy (sign-in, page load, stores defined later) ----

    function queuePull(key) {
        pullKeys.add(key)
        if (pullScheduled) return
        pullScheduled = true
        // one request for every store defined in the same tick
        queueMicrotask(() => {
            pullScheduled = false
            const keys = [...pullKeys]
            pullKeys.clear()
            for (let i = 0; i < keys.length; i += BATCH_MAX) pull(keys.slice(i, i + BATCH_MAX))
        })
    }

    /** Returns true when it reached the account copy. */
    async function pull(keys, { fresh = false } = {}) {
        const forUser = userId
        let items = null
        try {
            items = await fetchStates(keys, fresh)
        } catch (error) {
            console.warn("synced-storage: couldn't load the account copy; using this browser's", error)
        }
        let needsPush = false
        for (const key of keys) {
            const record = stores.get(key)
            if (!record) continue
            if (items && userId === forUser) {
                needsPush = adopt(record, items[key] || null) || needsPush
                if (movingFromApp.delete(key)) {
                    // the value came from the app's copy: send it to Teather, then remove it from the app
                    updateMeta(key, { dirty: true, moveFromApp: true })
                    needsPush = true
                }
            }
            settle(record)
        }
        if (needsPush) schedulePush(0)
        return Boolean(items) && userId === forUser
    }

    /**
     * Folds this browser's versions into the account's for one store and
     * makes the result the page's value. Returns true when it differs from
     * the account and needs pushing.
     */
    function adopt(record, account) {
        const meta = readMeta()[record.key] || {}
        const now = new Date().toISOString()

        // edits made while signed in that haven't reached the account yet
        let merged = account
        if (meta.dirty) {
            const pending = { value: record.value, updatedAt: meta.updatedAt }
            merged = { value: merge(record, pending, account), updatedAt: meta.updatedAt || now }
        }

        // work done while signed out that this account hasn't taken in yet
        let adoptedAt = meta.adoptedAt || ""
        const anonymous = readMeta(null)[record.key]
        if (anonymous && anonymous.updatedAt > adoptedAt) {
            const anonValue = readJson(area("local"), record.key)
            if (valid(record, anonValue)) {
                const signedOut = { value: anonValue, updatedAt: anonymous.updatedAt }
                merged = { value: merge(record, signedOut, merged), updatedAt: now }
            }
            adoptedAt = now
        }

        let value = merged ? merged.value : record.initial()
        if (!valid(record, value)) value = record.initial()
        const dirty = merged !== account && !sameValue(value, account ? account.value : undefined)

        persist(record, value, {
            updatedAt: dirty ? merged.updatedAt : (account ? account.updatedAt : now),
            etag: account ? account.etag : null,
            dirty,
            adoptedAt,
        })
        notify(record, value)
        return dirty
    }

    // ---- pushing local changes ----

    function schedulePush(delay) {
        clearTimeout(pushTimer)
        pushTimer = setTimeout(() => {
            pushTimer = null
            push(false)
        }, delay)
    }

    /**
     * Sends every dirty key of the signed-in copy, including keys whose store
     * isn't on this page (a change made in another book). A conflict on one of
     * those waits for a page that defines it, since only that page can merge.
     */
    async function push(keepalive, retry = true) {
        if (!confirmed || !userId) return
        const forUser = userId
        const items = Object.entries(readMeta(forUser))
            .filter(([, entry]) => entry && entry.dirty)
            .map(([key, entry]) => ({
                key,
                value: readJson(area("local"), localName(key, "local", forUser)),
                updatedAt: entry.updatedAt,
                ifMatch: entry.etag ?? null,
            }))
            .filter((item) => item.value !== undefined)

        let retryNeeded = false
        for (let i = 0; i < items.length; i += BATCH_MAX) {
            const chunk = items.slice(i, i + BATCH_MAX)
            let results
            try {
                results = await postBatch(chunk, keepalive)
            } catch (error) {
                if (!keepalive) console.warn("synced-storage: couldn't save to the account; will retry", error)
                return
            }
            if (userId !== forUser) return
            for (const result of results) {
                const sent = chunk.find((item) => item.key === result.key)
                if (sent) retryNeeded = handleResult(result, sent) || retryNeeded
            }
        }
        if (retryNeeded && retry && !keepalive) push(false, false)
    }

    /** Applies one batch result. Returns true when a merged value needs resending. */
    function handleResult(result, sent) {
        if (result.ok) {
            // edited again while the request was out: stays dirty for the next push
            const entry = readMeta()[result.key] || {}
            updateMeta(result.key, { etag: result.etag ?? null, dirty: entry.updatedAt !== sent.updatedAt })
            if (entry.moveFromApp && backendKind === "teather") {
                updateMeta(result.key, { moveFromApp: false })
                removeFromApp(result.key)
            }
            return false
        }
        if (result.conflict) {
            const record = stores.get(result.key)
            if (!record) return false
            const current = result.current
            const value = merge(record, { value: sent.value, updatedAt: sent.updatedAt }, current)
            const dirty = !sameValue(value, current ? current.value : undefined)
            persist(record, value, {
                updatedAt: dirty ? new Date().toISOString() : current.updatedAt,
                etag: current ? current.etag : null,
                dirty,
            })
            notify(record, value)
            return dirty
        }
        // value_too_large / too_many_keys won't succeed on a retry
        console.warn(`synced-storage: the account refused "${result.key}": ${result.error}`)
        updateMeta(result.key, { dirty: false })
        return false
    }

    function flushOnLeave() {
        if (!pushTimer) return
        clearTimeout(pushTimer)
        pushTimer = null
        push(true)
    }

    // ---- who is reading ----

    function removeUserCopy(id) {
        const storage = area("local")
        if (!storage) return
        const prefix = userPrefix(id)
        try {
            const doomed = []
            for (let i = 0; i < storage.length; i++) {
                const name = storage.key(i)
                if (name && name.startsWith(prefix)) doomed.push(name)
            }
            for (const name of doomed) storage.removeItem(name)
        } catch (error) {
            // blocked storage: nothing was kept to remove
        }
    }

    /**
     * Tells the store who is reading: the /api/auth/me user (with
     * `entitlements`), or null/{} when signed out. Only users entitled to
     * "sync" get an account copy; everyone else stays on this browser's.
     */
    function setUser(user) {
        const next = user && user.id && Array.isArray(user.entitlements) && user.entitlements.includes("sync")
            ? String(user.id)
            : null
        const previous = userId
        const firstAnswer = !confirmed
        confirmed = true

        try {
            if (next) window.localStorage.setItem(LAST_USER, next)
            else window.localStorage.removeItem(LAST_USER)
        } catch (error) {
            // blocked storage
        }

        if (previous !== next) {
            // signed out, or a different account: drop the old copy from this browser
            if (previous) removeUserCopy(previous)
            userId = next
            for (const record of stores.values()) notify(record, loadValue(record))
        }

        // pulls and pushes wait for this; it opens the Teather bridge only for free (Google) accounts
        backend = (next ? chooseBackend(user) : Promise.resolve("http")).then((kind) => {
            if (userId === next) backendKind = kind
            return kind
        })

        for (const record of stores.values()) {
            if (mirrored(record) && (previous !== next || firstAnswer)) queuePull(record.key)
            else settle(record)
        }
    }

    /** /api/auth/me couldn't be reached: stop waiting and keep this browser's copy. */
    function settleAll() {
        for (const record of stores.values()) settle(record)
    }

    // A reload while signed in shows the account copy right away; setUser()
    // confirms (or clears) it once /api/auth/me answers.
    try {
        userId = window.localStorage.getItem(LAST_USER) || null
    } catch (error) {
        userId = null
    }

    // another tab changed a value this page shows
    window.addEventListener("storage", (event) => {
        if (!event.key) return
        for (const record of stores.values()) {
            if (record.storage === "local" && event.key === localName(record.key, "local")) {
                notify(record, loadValue(record))
            }
        }
    })

    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flushOnLeave()
    })
    window.addEventListener("pagehide", flushOnLeave)

    window.syncedStorage = Object.freeze({ define, setUser, settle: settleAll, flush: () => push(false) })
})()
