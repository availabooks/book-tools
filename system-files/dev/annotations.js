// Reader notes and highlights. Signed-in readers select text to highlight it
// or attach a note; annotations are saved to the Pro app (/api/annotations)
// in note sets, and painted back over the chapter as <mark class="ab-hl">.
//
// Anchoring after the book text changes is annotations-anchor.js's job (load
// it first). This module turns the live chapter into its text model, paints
// what was found, writes refreshed anchors back for annotations the reader
// may change, and lists what could not be found as "Detached notes" with the
// paragraph they were written against — nothing is ever deleted for them.
//
// Also adds to the menu: show/hide, which note sets are visible, which set new
// notes go into, and a "My notes" search scope (system.js searchBook).
(function () {
    "use strict"

    const COLORS = ["yellow", "green", "blue", "pink", "purple"]
    /** Page furniture inside the chapter body that is not book text. */
    const NOT_TEXT = "script, style, .ab-ui, .lp-marker"
    const WRITEBACK_MAX = 50

    const state = {
        slug: null,
        chapterId: null,
        chapterHash: null,
        version: "",
        user: null,
        sets: [],
        annotations: [],
        placed: new Map(),      // annotation id -> { start, end, status }
        model: null,
        prefs: null,
        otherChapters: null,    // Promise<{ chapter, model }[]>
    }

    // ---- app API ----

    async function api(path, init = {}) {
        const response = await fetch(globals.appUrl + "/api" + path, {
            credentials: "include",
            ...init,
            headers: { Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}) },
        })
        const payload = await response.json().catch(() => ({}))
        if (!response.ok) {
            const error = new Error(payload.error || "request_failed")
            error.status = response.status
            throw error
        }
        return payload
    }

    function send(method, path, body) {
        return api(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })
    }

    // ---- the live chapter as a text model ----

    function chapterBody() {
        return document.querySelector("div.post-body")
    }

    /**
     * The chapter's blocks in reading order, each with the nearest heading id
     * above it. Uses the build's data-block-id marks; pages built before those
     * existed fall back to the same top-level blocks feedback.js uses.
     * @param {Element} body - The chapter body.
     */
    function liveBlocks(body) {
        let elements = Array.from(body.querySelectorAll("[data-block-id]"))
        if (elements.length === 0) {
            for (const child of body.children) {
                if (child.classList.contains("footnotes") || child.matches(NOT_TEXT)) { continue }
                if (child.tagName === "UL" || child.tagName === "OL") {
                    elements.push(...Array.from(child.children).filter((li) => li.tagName === "LI"))
                } else {
                    elements.push(child)
                }
            }
        }
        let headingId = null
        return elements.map((element) => {
            if (/^H[1-4]$/.test(element.tagName) && element.id) { headingId = element.id }
            return { element, id: element.getAttribute("data-block-id"), headingId }
        })
    }

    /**
     * Collapses a block's text the way the build hashes it (whitespace runs to
     * one space, trimmed) and records, for each character, the DOM text node
     * and offset it came from.
     * @param {Element} element - One block.
     */
    function blockPoints(element) {
        let text = ""
        const points = []
        let pendingSpace = null
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
            acceptNode: (node) => (node.parentElement && node.parentElement.closest(NOT_TEXT)
                ? NodeFilter.FILTER_REJECT
                : NodeFilter.FILTER_ACCEPT),
        })
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const data = node.data
            for (let i = 0; i < data.length; i++) {
                if (/\s/.test(data[i])) {
                    if (text && !pendingSpace) { pendingSpace = { node, offset: i } }
                    continue
                }
                if (pendingSpace) {
                    text += " "
                    points.push(pendingSpace)
                    pendingSpace = null
                }
                text += data[i]
                points.push({ node, offset: i })
            }
        }
        return { text, points }
    }

    /** Builds state.model plus the char-to-DOM map painting needs. */
    function buildLiveModel() {
        const body = chapterBody()
        const blocks = []
        const points = []
        const elements = []
        for (const block of liveBlocks(body)) {
            const { text, points: blockPointList } = blockPoints(block.element)
            if (!text) { continue }
            if (points.length > 0) { points.push(null) }   // the "\n" between blocks
            points.push(...blockPointList)
            blocks.push({ id: block.id, headingId: block.headingId, text })
            elements.push(block.element)
        }
        const model = annotationAnchor.buildModel(blocks)
        model.points = points
        model.elements = elements
        state.model = model
        return model
    }

    /** Model offsets [start, end) covered by a DOM range, or null. */
    function rangeOffsets(model, range) {
        let start = null
        let end = null
        model.blocks.forEach((block, index) => {
            if (!range.intersectsNode(model.elements[index])) { return }
            for (let i = block.start; i < block.end; i++) {
                const point = model.points[i]
                const inside = range.comparePoint(point.node, point.offset) === 0 &&
                    range.comparePoint(point.node, Math.min(point.offset + 1, point.node.length)) === 0
                if (!inside) { continue }
                if (start === null) { start = i }
                end = i + 1
            }
        })
        return start === null ? null : { start, end }
    }

    // ---- painting ----

    function unpaint() {
        const parents = new Set()
        for (const mark of chapterBody().querySelectorAll("mark.ab-hl")) {
            const parent = mark.parentNode
            while (mark.firstChild) { parent.insertBefore(mark.firstChild, mark) }
            parent.removeChild(mark)
            parents.add(parent)
        }
        for (const parent of parents) { parent.normalize() }
    }

    /** Wraps characters [from, to) of a text node in a mark. */
    function wrap(node, from, to, className, ids) {
        if (to < node.length) { node.splitText(to) }
        const target = from > 0 ? node.splitText(from) : node
        const mark = document.createElement("mark")
        mark.className = className
        mark.setAttribute("data-anns", ids.join(" "))
        target.parentNode.insertBefore(mark, target)
        mark.appendChild(target)
    }

    function annotationById(id) {
        return state.annotations.find((annotation) => annotation.id === id) || null
    }

    /**
     * Repaints every placed annotation. Overlaps are split into segments, and
     * segments are wrapped from the end of the chapter backwards so splitting
     * a text node never invalidates the map entries still to be used.
     */
    function paint() {
        unpaint()
        const model = buildLiveModel()
        if (!state.prefs.get().show) { return }
        const placed = [...state.placed.entries()]
            .map(([id, at]) => ({ ...at, annotation: annotationById(id) }))
            .filter((entry) => entry.annotation)
        const bounds = [...new Set(placed.flatMap((entry) => [entry.start, entry.end]))].sort((a, b) => a - b)
        const segments = []
        for (let i = 0; i < bounds.length - 1; i++) {
            const [start, end] = [bounds[i], bounds[i + 1]]
            const covering = placed.filter((entry) => entry.start <= start && entry.end >= end)
            if (covering.length > 0) { segments.push({ start, end, covering }) }
        }
        for (const segment of segments.reverse()) {
            const top = segment.covering[segment.covering.length - 1].annotation
            const endsNote = segment.covering.some((entry) => entry.annotation.kind === "note" && entry.end === segment.end)
            const ids = segment.covering.map((entry) => entry.annotation.id)
            // Consecutive characters in the same text node become one wrap.
            const groups = []
            for (let i = segment.start; i < segment.end; i++) {
                const point = model.points[i]
                if (!point) { continue }
                const last = groups[groups.length - 1]
                if (last && last.node === point.node && last.to === point.offset) {
                    last.to = point.offset + 1
                } else {
                    groups.push({ node: point.node, from: point.offset, to: point.offset + 1 })
                }
            }
            groups.reverse().forEach((group, index) => {
                const classes = ["ab-hl", `ab-hl-${top.color}`]
                if (endsNote && index === 0) { classes.push("ab-hl-note-end") }
                if (segment.covering.some((entry) => entry.status === "reanchored")) { classes.push("ab-hl-changed") }
                wrap(group.node, group.from, group.to, classes.join(" "), ids)
            })
        }
        // The map now points into split nodes; rebuild so selections are measured correctly.
        buildLiveModel()
    }

    // ---- placing annotations and writing refreshed anchors back ----

    function setOf(annotation) {
        return state.sets.find((set) => set.id === annotation.setId) || null
    }

    function canChange(annotation) {
        const set = setOf(annotation)
        if (!set) { return false }
        if (set.role === "owner" || set.role === "editor") { return true }
        return set.role === "contributor" && state.user && annotation.authorId === state.user.id
    }

    function detached() {
        return state.annotations.filter((annotation) =>
            !state.placed.has(annotation.id) && annotation.anchorStatus !== "chapter")
    }

    function chapterNotes() {
        return state.annotations.filter((annotation) => annotation.anchorStatus === "chapter")
    }

    function replaceAnnotation(updated) {
        state.annotations = state.annotations.map((annotation) => (annotation.id === updated.id ? updated : annotation))
    }

    /** Finds every annotation in the chapter and queues anchor refreshes. */
    function placeAll() {
        const model = buildLiveModel()
        state.placed.clear()
        const writes = []
        for (const annotation of state.annotations) {
            if (annotation.anchorStatus === "chapter") { continue }
            const found = annotationAnchor.locate(model, annotation, state.chapterHash)
            if (!found) {
                if (annotation.anchorStatus !== "orphaned" && canChange(annotation)) {
                    writes.push(() => findElsewhereOrOrphan(annotation))
                }
                continue
            }
            // Once the text changed under a note it stays flagged until the reader confirms it.
            const status = annotation.anchorStatus === "reanchored" ? "reanchored" : found.status
            state.placed.set(annotation.id, { start: found.start, end: found.end, status })
            const stale = annotation.anchor.chapterHash !== state.chapterHash || status !== annotation.anchorStatus
            if (stale && canChange(annotation)) {
                writes.push(() => writeAnchor(annotation, model, found, status, state.chapterId, state.chapterHash))
            }
        }
        void runWrites(writes.slice(0, WRITEBACK_MAX))
    }

    async function runWrites(writes) {
        for (const write of writes) {
            try {
                await write()
            } catch (error) {
                console.warn("annotations: could not update an anchor", error)
            }
        }
    }

    async function writeAnchor(annotation, model, found, status, chapterId, chapterHash) {
        const { quote, anchor } = annotationAnchor.describe(model, found.start, found.end)
        const { annotation: updated } = await send("PATCH", `/annotations/${annotation.id}/anchor`, {
            status,
            quote,
            chapterId,
            anchor: { ...anchor, chapterHash },
        })
        replaceAnnotation(updated)
    }

    /** Text from other chapters, for passages an author moved between chapters. */
    function otherChapterModels() {
        if (!state.otherChapters) {
            const chapters = (globals.bookInfo.chapters || []).filter((chapter) => chapter.id !== state.chapterId)
            state.otherChapters = Promise.all(chapters.map(async (chapter) => {
                try {
                    const response = await fetch(new URL(chapter.href, location.href))
                    const doc = new DOMParser().parseFromString(await response.text(), "text/html")
                    const blocks = Array.from(doc.querySelectorAll("div.post-body [data-block-id]")).map((element) => ({
                        id: element.getAttribute("data-block-id"),
                        text: element.textContent.replace(/\s+/g, " ").trim(),
                        headingId: null,
                    }))
                    return { chapter, model: annotationAnchor.buildModel(blocks) }
                } catch (error) {
                    return null
                }
            })).then((models) => models.filter(Boolean))
        }
        return state.otherChapters
    }

    async function findElsewhereOrOrphan(annotation) {
        for (const { chapter, model } of await otherChapterModels()) {
            const found = annotationAnchor.locate(model, annotation, chapter.contentHash)
            if (found) {
                await writeAnchor(annotation, model, found, "reanchored", chapter.id, chapter.contentHash || null)
                state.annotations = state.annotations.filter((entry) => entry.id !== annotation.id)
                renderPanelIfOpen()
                return
            }
        }
        const { annotation: updated } = await send("PATCH", `/annotations/${annotation.id}/anchor`, {
            status: "orphaned",
            quote: annotation.quote,
            anchor: annotation.anchor,
        })
        replaceAnnotation(updated)
        renderPanelIfOpen()
    }

    // ---- loading ----

    function visibleSetIds() {
        const prefs = state.prefs.get()
        return state.sets.filter((set) => !prefs.hidden.includes(set.id)).map((set) => set.id)
    }

    async function reload() {
        const { sets } = await api(`/notesets?book=${encodeURIComponent(state.slug)}`)
        state.sets = sets
        const ids = visibleSetIds()
        state.annotations = ids.length === 0 ? [] : (await api(
            `/annotations?book=${encodeURIComponent(state.slug)}&chapter=${encodeURIComponent(state.chapterId)}&sets=${ids.map(encodeURIComponent).join(",")}`,
        )).annotations
        placeAll()
        paint()
        renderMenu()
        renderPanelIfOpen()
        const lost = detached().length
        if (lost > 0 && typeof showToast === "function") {
            showToast(`${lost} note${lost === 1 ? " was" : "s were"} detached because the book text changed. See Notes in the menu.`)
        }
    }

    /** The set new annotations go into, creating "My notes" for this book on first use. */
    async function writeSet() {
        const prefs = state.prefs.get()
        const writable = state.sets.filter((set) => set.role !== "reader")
        const chosen = writable.find((set) => set.id === prefs.writeTo) || writable.find((set) => set.role === "owner")
        if (chosen) { return chosen }
        const { set } = await send("POST", "/notesets", { bookSlug: state.slug, title: "My notes" })
        state.sets.push(set)
        state.prefs.set({ ...prefs, writeTo: set.id })
        renderMenu()
        return set
    }

    // ---- creating annotations from a selection ----

    function currentSelectionOffsets() {
        const selection = window.getSelection()
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) { return null }
        const range = selection.getRangeAt(0)
        if (!chapterBody().contains(range.commonAncestorContainer)) { return null }
        const offsets = rangeOffsets(state.model || buildLiveModel(), range)
        if (!offsets || !state.model.text.slice(offsets.start, offsets.end).trim()) { return null }
        return offsets
    }

    async function createAnnotation(offsets, kind, color, body) {
        const set = await writeSet()
        const { quote, anchor } = annotationAnchor.describe(state.model, offsets.start, offsets.end)
        const { annotation } = await send("POST", "/annotations", {
            setId: set.id,
            bookSlug: state.slug,
            bookVersion: state.version,
            chapterId: state.chapterId,
            kind,
            color,
            body,
            quote,
            anchor: { ...anchor, chapterHash: state.chapterHash },
        })
        if (!visibleSetIds().includes(set.id)) {
            const prefs = state.prefs.get()
            state.prefs.set({ ...prefs, hidden: prefs.hidden.filter((id) => id !== set.id) })
        }
        state.annotations.push(annotation)
        state.placed.set(annotation.id, { start: offsets.start, end: offsets.end, status: "anchored" })
        window.getSelection().removeAllRanges()
        paint()
        return annotation
    }

    function reportError(error) {
        console.warn("annotations:", error)
        const text = error && error.status === 402
            ? "Notes need an Availabooks account."
            : "Could not save that. Check your connection and try again."
        if (typeof showToast === "function") { showToast(text, "error") }
    }

    // ---- selection toolbar ----

    let toolbar = null
    let pendingOffsets = null

    function element(tagName, attributes = {}, children = []) {
        const node = document.createElement(tagName)
        for (const [name, value] of Object.entries(attributes)) {
            if (name === "text") {
                node.textContent = value
            } else if (name.startsWith("on")) {
                node.addEventListener(name.slice(2), value)
            } else {
                node.setAttribute(name, value)
            }
        }
        for (const child of children) { if (child) { node.appendChild(child) } }
        return node
    }

    function hideToolbar() {
        if (toolbar) { toolbar.hidden = true }
    }

    function showToolbar() {
        const selection = window.getSelection()
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) { hideToolbar(); return }
        const range = selection.getRangeAt(0)
        const body = chapterBody()
        if (!body || !body.contains(range.commonAncestorContainer)) { hideToolbar(); return }
        if (!toolbar) {
            toolbar = element("div", { class: "ab-ui ab-toolbar", role: "toolbar", "aria-label": "Highlight and note" })
            toolbar.addEventListener("mousedown", (event) => event.preventDefault())   // keep the selection
            document.body.appendChild(toolbar)
        }
        toolbar.replaceChildren()
        if (!state.user) {
            toolbar.appendChild(element("button", {
                type: "button",
                text: "Sign in to highlight and take notes",
                onclick: () => handleLogin(),
            }))
        } else {
            pendingOffsets = currentSelectionOffsets()
            if (!pendingOffsets) { hideToolbar(); return }
            for (const color of COLORS) {
                toolbar.appendChild(element("button", {
                    type: "button",
                    class: `ab-swatch ab-hl-${color}`,
                    "aria-label": `Highlight ${color}`,
                    title: `Highlight ${color}`,
                    onclick: () => {
                        const offsets = pendingOffsets
                        hideToolbar()
                        createAnnotation(offsets, "highlight", color, "").catch(reportError)
                    },
                }))
            }
            toolbar.appendChild(element("button", {
                type: "button",
                class: "ab-note-button",
                title: "Add a note",
                onclick: () => {
                    const offsets = pendingOffsets
                    hideToolbar()
                    openPanel({ draft: offsets })
                },
            }, [element("span", { class: "material-symbols-outlined", text: "edit_note" }), element("span", { text: "Note" })]))
        }
        const rect = range.getBoundingClientRect()
        toolbar.hidden = false
        const top = window.scrollY + rect.top - toolbar.offsetHeight - 8
        const left = window.scrollX + rect.left + rect.width / 2 - toolbar.offsetWidth / 2
        toolbar.style.top = `${Math.max(window.scrollY + 4, top)}px`
        toolbar.style.left = `${Math.max(4, Math.min(left, document.documentElement.clientWidth - toolbar.offsetWidth - 4))}px`
    }

    function bindSelection() {
        const later = () => setTimeout(showToolbar, 0)
        document.addEventListener("mouseup", later)
        document.addEventListener("keyup", (event) => { if (event.shiftKey || event.key === "Shift") { later() } })
        document.addEventListener("touchend", later)
        document.addEventListener("mousedown", (event) => {
            if (toolbar && !toolbar.contains(event.target)) { hideToolbar() }
        })
        chapterBody().addEventListener("click", (event) => {
            const mark = event.target.closest && event.target.closest("mark.ab-hl")
            if (!mark || !window.getSelection().isCollapsed) { return }
            openPanel({ focus: mark.getAttribute("data-anns").split(" ").reverse() })
        })
    }

    // ---- notes panel ----

    let panel = null
    let panelView = null

    function renderPanelIfOpen() {
        if (panel && !panel.hidden) { renderPanel() }
    }

    function openPanel(view) {
        panelView = view || {}
        if (!panel) {
            panel = element("aside", { class: "ab-ui ab-panel", "aria-label": "Notes" })
            document.body.appendChild(panel)
        }
        panel.hidden = false
        renderPanel()
    }

    function closePanel() {
        if (panel) { panel.hidden = true }
        panelView = null
    }

    function quoteBlock(text) {
        return element("blockquote", { class: "ab-quote", text })
    }

    function colorPicker(current, onPick) {
        return element("div", { class: "ab-colors" }, COLORS.map((color) => element("button", {
            type: "button",
            class: `ab-swatch ab-hl-${color}${color === current ? " ab-swatch-on" : ""}`,
            "aria-label": color,
            "aria-pressed": String(color === current),
            onclick: () => onPick(color),
        })))
    }

    function setLabel(annotation) {
        const set = setOf(annotation)
        return set && state.sets.length > 1 ? element("p", { class: "ab-set-label", text: set.title }) : null
    }

    async function saveEdit(annotation, changes) {
        const { annotation: updated } = await send("PATCH", `/annotations/${annotation.id}`, changes)
        replaceAnnotation(updated)
        paint()
        renderPanel()
    }

    async function removeAnnotation(annotation) {
        if (!window.confirm("Delete this note?")) { return }
        await send("DELETE", `/annotations/${annotation.id}`)
        state.annotations = state.annotations.filter((entry) => entry.id !== annotation.id)
        state.placed.delete(annotation.id)
        paint()
        renderPanel()
    }

    async function setStatus(annotation, status, offsets) {
        const model = state.model
        const found = offsets || state.placed.get(annotation.id)
        const fields = found
            ? annotationAnchor.describe(model, found.start, found.end)
            : { quote: annotation.quote, anchor: annotation.anchor }
        const { annotation: updated } = await send("PATCH", `/annotations/${annotation.id}/anchor`, {
            status,
            quote: fields.quote,
            chapterId: state.chapterId,
            anchor: { ...fields.anchor, chapterHash: state.chapterHash },
        })
        replaceAnnotation(updated)
        if (found && status !== "chapter") {
            state.placed.set(annotation.id, { start: found.start, end: found.end, status })
        } else {
            state.placed.delete(annotation.id)
        }
        paint()
        renderPanel()
    }

    function annotationCard(annotation) {
        const editable = canChange(annotation)
        const at = state.placed.get(annotation.id)
        const card = element("section", { class: "ab-card" }, [setLabel(annotation)])
        if (at && at.status === "reanchored") {
            card.appendChild(element("div", { class: "ab-changed" }, [
                element("p", { text: "The book's text changed here since this was written. Originally:" }),
                quoteBlock(annotation.originalQuote),
                editable ? element("button", {
                    type: "button",
                    text: "Looks right",
                    onclick: () => setStatus(annotation, "anchored").catch(reportError),
                }) : null,
            ]))
        }
        card.appendChild(quoteBlock(annotation.quote))
        if (!editable) {
            if (annotation.body) { card.appendChild(element("p", { class: "ab-body", text: annotation.body })) }
            return card
        }
        const textarea = element("textarea", { rows: "4", placeholder: "Add a note…" })
        textarea.value = annotation.body
        card.appendChild(textarea)
        card.appendChild(colorPicker(annotation.color, (color) => saveEdit(annotation, { color }).catch(reportError)))
        card.appendChild(element("div", { class: "ab-actions" }, [
            element("button", {
                type: "button",
                text: "Save",
                onclick: () => saveEdit(annotation, { body: textarea.value }).catch(reportError),
            }),
            element("button", {
                type: "button",
                class: "ab-danger",
                text: "Delete",
                onclick: () => removeAnnotation(annotation).catch(reportError),
            }),
        ]))
        return card
    }

    function detachedCard(annotation) {
        const editable = canChange(annotation)
        const card = element("section", { class: "ab-card ab-card-detached" }, [setLabel(annotation)])
        if (annotation.anchorStatus !== "chapter" && annotation.anchor.blockText) {
            card.appendChild(element("p", { class: "ab-was", text: "Written about this passage:" }))
            card.appendChild(element("blockquote", { class: "ab-quote ab-quote-block", text: annotation.anchor.blockText }))
        }
        card.appendChild(quoteBlock(annotation.originalQuote || annotation.quote))
        if (annotation.body) { card.appendChild(element("p", { class: "ab-body", text: annotation.body })) }
        if (!editable) { return card }
        card.appendChild(element("div", { class: "ab-actions" }, [
            element("button", {
                type: "button",
                text: "Re-attach to selected text",
                title: "Select the passage in the chapter first",
                onclick: () => {
                    const offsets = currentSelectionOffsets()
                    if (!offsets) {
                        if (typeof showToast === "function") { showToast("Select the passage in the chapter first.") }
                        return
                    }
                    setStatus(annotation, "anchored", offsets).catch(reportError)
                },
            }),
            annotation.anchorStatus !== "chapter" ? element("button", {
                type: "button",
                text: "Keep as chapter note",
                onclick: () => setStatus(annotation, "chapter").catch(reportError),
            }) : null,
            element("button", {
                type: "button",
                class: "ab-danger",
                text: "Delete",
                onclick: () => removeAnnotation(annotation).catch(reportError),
            }),
        ]))
        return card
    }

    function draftCard(offsets) {
        const card = element("section", { class: "ab-card" })
        card.appendChild(quoteBlock(state.model.text.slice(offsets.start, offsets.end)))
        const textarea = element("textarea", { rows: "5", placeholder: "Write your note…" })
        let color = "yellow"
        card.appendChild(textarea)
        const picker = colorPicker(color, (picked) => {
            color = picked
            picker.querySelectorAll(".ab-swatch").forEach((swatch) => {
                const on = swatch.classList.contains(`ab-hl-${picked}`)
                swatch.classList.toggle("ab-swatch-on", on)
                swatch.setAttribute("aria-pressed", String(on))
            })
        })
        card.appendChild(picker)
        card.appendChild(element("div", { class: "ab-actions" }, [
            element("button", {
                type: "button",
                text: "Save note",
                onclick: () => {
                    if (!textarea.value.trim()) { textarea.focus(); return }
                    createAnnotation(offsets, "note", color, textarea.value)
                        .then((annotation) => openPanel({ focus: [annotation.id] }))
                        .catch(reportError)
                },
            }),
            element("button", { type: "button", text: "Cancel", onclick: () => openPanel({}) }),
        ]))
        setTimeout(() => textarea.focus(), 0)
        return card
    }

    function renderPanel() {
        const view = panelView || {}
        panel.replaceChildren(element("header", { class: "ab-panel-head" }, [
            element("h2", { text: "Notes" }),
            element("button", { type: "button", class: "material-symbols-outlined", "aria-label": "Close notes", text: "close", onclick: closePanel }),
        ]))
        if (view.draft) {
            panel.appendChild(draftCard(view.draft))
        }
        for (const id of view.focus || []) {
            const annotation = annotationById(id)
            if (annotation) { panel.appendChild(annotationCard(annotation)) }
        }
        if (!view.draft && !(view.focus || []).length) {
            const notes = state.annotations.filter((annotation) => annotation.kind === "note" && state.placed.has(annotation.id))
            panel.appendChild(element("p", {
                class: "ab-hint",
                text: notes.length > 0
                    ? "Click a highlight in the chapter to see its note."
                    : "Select text in the chapter to highlight it or add a note.",
            }))
        }
        const lost = detached()
        if (lost.length > 0) {
            panel.appendChild(element("h3", { text: `Detached notes (${lost.length})` }))
            panel.appendChild(element("p", {
                class: "ab-hint",
                text: "The passages these were attached to were changed or removed. Re-attach them, keep them as chapter notes, or delete them.",
            }))
            lost.forEach((annotation) => panel.appendChild(detachedCard(annotation)))
        }
        const general = chapterNotes()
        if (general.length > 0) {
            panel.appendChild(element("h3", { text: "Chapter notes" }))
            general.forEach((annotation) => panel.appendChild(detachedCard(annotation)))
        }
    }

    // ---- menu: show/hide, sets, write target, search scope ----

    function renderMenu() {
        const searchDiv = document.getElementById("search-div")
        if (!searchDiv) { return }
        let section = document.getElementById("ab-menu")
        if (!section) {
            section = element("div", { id: "ab-menu", class: "ab-ui" })
            searchDiv.parentNode.insertBefore(section, searchDiv)
        }
        const prefs = state.prefs.get()
        const showBox = element("input", { type: "checkbox", id: "ab-show" })
        showBox.checked = prefs.show
        showBox.addEventListener("change", () => {
            state.prefs.set({ ...state.prefs.get(), show: showBox.checked })
            paint()
        })
        const list = element("div", { class: "ab-set-list" })
        for (const set of state.sets) {
            const visible = element("input", { type: "checkbox", "aria-label": `Show ${set.title}` })
            visible.checked = !prefs.hidden.includes(set.id)
            visible.addEventListener("change", () => {
                const current = state.prefs.get()
                const hidden = current.hidden.filter((id) => id !== set.id)
                if (!visible.checked) { hidden.push(set.id) }
                state.prefs.set({ ...current, hidden })
                reload().catch(reportError)
            })
            const target = set.role === "reader" ? null : element("input", {
                type: "radio",
                name: "ab-write-to",
                title: "New notes go here",
                "aria-label": `Write new notes to ${set.title}`,
            })
            if (target) {
                target.checked = prefs.writeTo === set.id || (!prefs.writeTo && set.role === "owner" && set === state.sets.find((s) => s.role === "owner"))
                target.addEventListener("change", () => state.prefs.set({ ...state.prefs.get(), writeTo: set.id }))
            }
            list.appendChild(element("div", { class: "ab-set-row" }, [
                visible,
                element("span", { class: "ab-set-title", text: `${set.title} (${set.annotationCount})` }),
                target,
            ]))
        }
        section.replaceChildren(...[
            element("h6", { text: "Notes and highlights" }),
            element("label", { class: "ab-row" }, [showBox, element("span", { text: " Show notes and highlights" })]),
            state.sets.length > 0 ? element("p", { class: "ab-hint", text: "Note sets for this book (● = where new notes go)" }) : null,
            list,
            element("div", { class: "ab-actions" }, [
                element("button", { type: "button", text: "Notes panel", onclick: () => { hideMenuIfOpen(); openPanel({}) } }),
                element("button", {
                    type: "button",
                    text: "New note set",
                    onclick: () => {
                        const title = window.prompt("Name the new note set")
                        if (!title || !title.trim()) { return }
                        send("POST", "/notesets", { bookSlug: state.slug, title: title.trim() })
                            .then(({ set }) => {
                                state.prefs.set({ ...state.prefs.get(), writeTo: set.id })
                                return reload()
                            })
                            .catch(reportError)
                    },
                }),
            ]),
        ].filter(Boolean))
        renderSearchScope(searchDiv)
    }

    function hideMenuIfOpen() {
        if (typeof hideMenu === "function") { hideMenu() }
    }

    function renderSearchScope(searchDiv) {
        if (document.getElementById("ab-search-scope")) { return }
        const option = (value, label, checked) => {
            const input = element("input", { type: "radio", name: "search-scope", value })
            input.checked = checked
            return element("label", {}, [input, element("span", { text: ` ${label}` })])
        }
        searchDiv.appendChild(element("div", { id: "ab-search-scope", class: "ab-ui ab-row" }, [
            option("book", "Book text", true),
            option("notes", "My notes", false),
        ]))
    }

    // ---- notes search (called by system.js searchBook) ----

    /** Escapes snippet text, then turns the app's \u0002…\u0003 match markers into <mark>. */
    function snippetHtml(snippet) {
        return String(snippet)
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll("\"", "&quot;")
            .replaceAll("\u0002", "<mark>")
            .replaceAll("\u0003", "</mark>")
    }

    async function searchNotes(query, container) {
        let results
        try {
            ({ results } = await api(`/annotations/search?book=${encodeURIComponent(state.slug)}&q=${encodeURIComponent(query)}`))
        } catch (error) {
            container.appendChild(element("div", { text: "Notes search isn't available right now." }))
            return
        }
        if (results.length === 0) {
            container.appendChild(element("div", { text: "No notes found" }))
            return
        }
        const chapters = globals.bookInfo.chapters || []
        for (const result of results) {
            const chapter = chapters.find((entry) => entry.id === result.chapterId)
            const set = state.sets.find((entry) => entry.id === result.setId)
            const link = element("a", {
                class: "search-result-line",
                href: `${chapter ? chapter.href : ""}?note=${encodeURIComponent(result.id)}`,
            })
            const title = [chapter ? `${chapter.label}: ${chapter.text}` : "Unknown chapter", set ? set.title : null]
                .filter(Boolean).join(" · ")
            link.appendChild(element("span", { class: "search-result-title", text: title }))
            const quote = element("span", { class: "ab-search-quote" })
            quote.innerHTML = snippetHtml(result.quoteSnippet)
            link.appendChild(quote)
            if (result.bodySnippet) {
                const body = element("span", { class: "ab-search-body" })
                body.innerHTML = snippetHtml(result.bodySnippet)
                link.appendChild(body)
            }
            container.appendChild(element("div", { class: "search-result" }, [link]))
        }
    }

    /** Scrolls to and flashes the note named by ?note= (links from notes search). */
    function revealLinkedNote() {
        const id = new URLSearchParams(location.search).get("note")
        if (!id) { return }
        const mark = Array.from(chapterBody().querySelectorAll("mark.ab-hl"))
            .find((candidate) => candidate.getAttribute("data-anns").split(" ").includes(id))
        if (mark) {
            mark.scrollIntoView({ block: "center" })
            mark.classList.add("ab-flash")
            setTimeout(() => mark.classList.remove("ab-flash"), 2500)
        }
        openPanel({ focus: [id] })
    }

    // ---- start ----

    /** Waits until system.js has loaded book.json and built the menu. */
    async function bookReady() {
        for (let tries = 0; tries < 100; tries++) {
            if (window.globals && globals.bookInfo && globals.bookInfo.currentChapter && document.getElementById("search-div")) {
                return true
            }
            await new Promise((resolve) => setTimeout(resolve, 100))
        }
        return false
    }

    async function start() {
        if (!chapterBody() || !window.annotationAnchor || !window.syncedStorage) { return }
        if (!(await bookReady())) { return }
        state.slug = globals.bookInfo.appSlug || currentBookSlug()
        state.chapterId = String(globals.bookInfo.currentChapter)
        state.version = globals.bookInfo.currentVersion || ""
        const chapter = (globals.bookInfo.chapters || []).find((entry) => String(entry.id) === state.chapterId)
        state.chapterHash = (chapter && chapter.contentHash) || null
        if (!state.slug) { return }
        state.prefs = syncedStorage.define(`annotations:${state.slug}`, {
            initial: () => ({ show: true, hidden: [], writeTo: null }),
            merge: "newest",
        })
        const user = await globals.userReady
        // Course-launch (LTI) sessions without an Availabooks account get no notes UI at all.
        if (user && user.id && !(user.entitlements || []).includes("accounts")) { return }
        state.user = user && user.id ? user : null
        bindSelection()
        if (!state.user) { return }
        window.searchNotes = searchNotes
        await reload()
        revealLinkedNote()
    }

    start().catch((error) => console.warn("annotations: could not start", error))
})()
