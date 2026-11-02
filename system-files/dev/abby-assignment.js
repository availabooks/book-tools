// Chapter door for a graded AbilityBy oral: a Pandoc div
// `{.abby-assignment ref="sql/oral-debrief"}` becomes a link to that
// Availabooks assignment when this tab has a signed-in user. The public
// ```abby book=…``` embed stays in abby.js and does not post a grade.
(function () {
    "use strict"

    const MOUNTED = "data-abby-assignment-mounted"
    const COURSE_STORAGE_KEY = "availabooks-course-id"

    /**
     * Encodes an assessment ref for a URL path, keeping folder slashes.
     * Twin of `assignmentRefPath` in the app assignment component.
     * @param {string} ref - Assessment path (`sql/oral-debrief`).
     */
    function assignmentRefPath(ref) {
        return ref
            .split("/")
            .map((segment) => encodeURIComponent(segment))
            .join("/")
    }

    /**
     * Course-home path for an assignment, with folder slashes preserved.
     * @param {string} courseId - Selected course / organization id, if any.
     * @param {string} ref - Assessment path.
     */
    function assignmentWorkHref(courseId, ref) {
        const path = `/assignments/${assignmentRefPath(ref)}`
        if (!courseId) {
            return path
        }
        return `${path}?courseId=${encodeURIComponent(courseId)}`
    }

    /**
     * Signed-in user from `globals.user`, after `/api/auth/me` has settled.
     * The page starts with `{}` and replaces it with `null` or a user.
     */
    async function signedInUser() {
        const runtime = window.globals
        if (runtime && runtime.userReady) {
            try {
                await runtime.userReady
            } catch {
                // userReady rejects only if a caller does; the fetch itself settles the promise.
            }
        }
        const user = runtime && runtime.user
        if (!user || typeof user !== "object" || !user.id) {
            return null
        }
        return user
    }

    /**
     * This tab's selected course, the same id `courseFetch` sends as `X-Course-Id`.
     */
    function selectedCourseId() {
        const api = window.AvailabooksCourseSession
        if (api && typeof api.getSelectedCourseId === "function") {
            const fromApi = api.getSelectedCourseId()
            if (fromApi) {
                return String(fromApi).trim()
            }
        }
        try {
            return window.sessionStorage.getItem(COURSE_STORAGE_KEY)?.trim() || ""
        } catch {
            return ""
        }
    }

    /**
     * Pro app origin chapter scripts use for assignment links.
     */
    function appUrl() {
        const raw = window.globals && window.globals.appUrl
        return typeof raw === "string" && raw.trim() ? raw.replace(/\/$/, "") : "https://app.availabooks.com"
    }

    /**
     * Card chrome shared with interview practice: blue rail, title, then the note or link.
     */
    function ensureAbbyAssignmentStyles() {
        if (document.getElementById("abby-assignment-styles")) {
            return
        }
        const style = document.createElement("style")
        style.id = "abby-assignment-styles"
        style.textContent = `
            div.abby-assignment[data-abby-assignment-mounted] {
                background: #eff6ff;
                border: 1px solid #bfdbfe;
                border-left: .35rem solid #1d4ed8;
                border-radius: 4px;
                padding: .75rem 1rem;
                margin: 1.25rem 0;
            }
            p.abby-assignment-title {
                margin: 0 0 .5rem 0;
                font-weight: bold;
                color: #1e40af;
                text-transform: uppercase;
                letter-spacing: .04em;
                font-size: .85rem;
            }
            p.abby-assignment-note {
                margin: 0;
                color: #1e3a8a;
            }
            a.abby-assignment-link {
                display: inline-flex;
                align-items: center;
                gap: .35rem;
                font: inherit;
                font-size: .9rem;
                line-height: 1.2;
                padding: .35rem .8rem;
                border: 1px solid #1d4ed8;
                border-radius: 4px;
                background: #1d4ed8;
                color: white;
                text-decoration: none;
            }
            a.abby-assignment-link:hover { filter: brightness(.95); }
            a.abby-assignment-link:focus-visible { outline: 2px solid #1e3a8a; outline-offset: 2px; }
            a.abby-assignment-link .material-symbols-outlined {
                font-size: 1.1rem;
                line-height: 1;
            }
        `
        document.head.appendChild(style)
    }

    /**
     * Builds the mounted card shell with the "Abby" title.
     */
    function abbyAssignmentCard() {
        const wrap = document.createElement("div")
        wrap.className = "abby-assignment"
        wrap.setAttribute(MOUNTED, "")
        const title = document.createElement("p")
        title.className = "abby-assignment-title"
        title.textContent = "Abby"
        wrap.append(title)
        return wrap
    }

    /**
     * Adds the body line shown when no signed-in user is present.
     * @param {HTMLElement} wrap - Mounted assignment card.
     * @param {string} text - Note copy.
     */
    function appendAbbyAssignmentNote(wrap, text) {
        const note = document.createElement("p")
        note.className = "abby-assignment-note"
        note.textContent = text
        wrap.append(note)
    }

    /**
     * Replaces one `div.abby-assignment` with a link to the assignment page,
     * or a note that Abby needs an Availabooks account when no user is present.
     * @param {HTMLElement} element - Pandoc div with `data-ref`.
     */
    async function mountAbbyAssignment(element) {
        if (element.getAttribute(MOUNTED) != null) {
            return
        }
        element.setAttribute(MOUNTED, "")
        ensureAbbyAssignmentStyles()
        const ref = (element.getAttribute("data-ref") || "").trim()
        const wrap = abbyAssignmentCard()
        if (!ref) {
            appendAbbyAssignmentNote(wrap, "This assignment is missing its path.")
            element.replaceWith(wrap)
            return
        }
        const user = await signedInUser()
        if (!user) {
            appendAbbyAssignmentNote(wrap, "To use Abby, you need to be registered in an Availabooks course.")
            element.replaceWith(wrap)
            return
        }
        const courseId = (user.organizationId && String(user.organizationId).trim()) || selectedCourseId()
        const link = document.createElement("a")
        link.className = "abby-assignment-link"
        link.href = `${appUrl()}${assignmentWorkHref(courseId, ref)}`
        link.target = "_blank"
        link.rel = "noopener noreferrer"
        const label = document.createElement("span")
        label.textContent = "Open assignment"
        const icon = document.createElement("span")
        icon.className = "material-symbols-outlined"
        icon.setAttribute("aria-hidden", "true")
        icon.textContent = "open_in_new"
        link.append(label, icon)
        wrap.append(link)
        element.replaceWith(wrap)
    }

    /**
     * Mounts every `div.abby-assignment` under `root`.
     * @param {ParentNode} [root] - Document or subtree; defaults to `document`.
     */
    async function scanAbbyAssignments(root) {
        const scope = root || document
        if (!scope || !("querySelectorAll" in scope)) {
            return
        }
        const mounts = []
        for (const element of scope.querySelectorAll("div.abby-assignment")) {
            if (element instanceof HTMLElement) {
                mounts.push(mountAbbyAssignment(element))
            }
        }
        await Promise.all(mounts)
    }

    if (typeof document !== "undefined") {
        scanAbbyAssignments()
    }
})()
