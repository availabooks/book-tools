/**
 * Book embed for signing in to the Pro app.
 * Replaces each `<pre class="auth">` with a sign-in panel.
 * Needs `window.van` (the book template loads van.js before this script).
 */
(function (api) {
    "use strict"

    const MOUNTED = "data-auth-mounted"
    const STYLES_ATTR = "data-auth-styles"
    const PUBLISHED_APP_URL = "https://app.availabooks.com"

    const STYLES = `
@layer availabooks-auth {
  .auth {
    --auth-font: var(--font-sans, "Alegreya Sans", "Segoe UI", system-ui, sans-serif);
    --auth-heading-font: var(--font-serif, "Alegreya", Georgia, serif);
    --auth-page-bg: var(--page-bg, #f8fafc);
    --auth-surface: var(--surface, #ffffff);
    --auth-surface-soft: var(--surface-soft, #f1f5f9);
    --auth-text: var(--text, #172033);
    --auth-muted: var(--text-muted, #64748b);
    --auth-heading: var(--heading, #0f172a);
    --auth-accent: var(--accent, #2563eb);
    --auth-accent-strong: var(--accent-strong, #1d4ed8);
    --auth-accent-soft: var(--accent-soft, #dbeafe);
    --auth-danger: var(--danger, #dc2626);
    --auth-border: var(--border, #dbe3ee);
    --auth-shadow-sm: var(--shadow-sm, 0 1px 2px rgba(15, 23, 42, 0.06));
    --auth-shadow-md: var(--shadow-md, 0 12px 30px rgba(15, 23, 42, 0.12));
    --auth-radius-sm: var(--radius-sm, 0.5rem);
    --auth-radius-md: var(--radius-md, 0.85rem);
    display: block;
    max-width: 26rem;
    margin: 1.5rem 0;
    font-family: var(--auth-font);
    font-size: 1rem;
    line-height: 1.55;
    color: var(--auth-text);
    -webkit-font-smoothing: antialiased;
  }

  .auth .panel {
    display: grid;
    gap: 1.15rem;
    padding: 1.35rem 1.4rem 1.25rem;
    border: 1px solid var(--auth-border);
    border-radius: var(--auth-radius-md);
    background: var(--auth-surface);
    box-shadow: var(--auth-shadow-md);
  }

  .auth .heading {
    margin: 0;
    font-family: var(--auth-heading-font);
    font-size: clamp(1.35rem, 3.5vw, 1.65rem);
    font-weight: 700;
    line-height: 1.2;
    letter-spacing: -0.015em;
    color: var(--auth-heading);
  }

  .auth .lead {
    margin: 0;
    color: var(--auth-muted);
    font-size: 0.95rem;
  }

  .auth .status {
    margin: 0;
    padding: 0.65rem 0.85rem;
    border-radius: var(--auth-radius-sm);
    background: var(--auth-surface-soft);
    border: 1px solid var(--auth-border);
    color: var(--auth-muted);
    font-size: 0.92rem;
  }

  .auth .status.is-error {
    color: var(--auth-danger);
    background: #fef2f2;
    border-color: #fecaca;
  }

  .auth .login,
  .auth .profile {
    display: grid;
    gap: 1rem;
  }

  .auth .login[hidden],
  .auth .profile[hidden],
  .auth .status[hidden],
  .auth .raw[hidden] {
    display: none !important;
  }

  .auth .login-header,
  .auth .profile-header {
    display: grid;
    gap: 0.35rem;
  }

  .auth .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.55rem;
    align-items: center;
  }

  .auth button {
    font: inherit;
    cursor: pointer;
  }

  .auth .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0.65rem 1rem;
    border-radius: var(--auth-radius-sm);
    border: 1px solid transparent;
    font-weight: 600;
    transition: background 0.18s ease, color 0.18s ease, border-color 0.18s ease,
      transform 0.18s ease, box-shadow 0.18s ease;
  }

  .auth .btn:hover:not(:disabled) {
    transform: translateY(-1px);
  }

  .auth .btn-primary {
    background: var(--auth-accent);
    color: #fff;
    box-shadow: var(--auth-shadow-sm);
  }

  .auth .btn-primary:hover:not(:disabled) {
    background: var(--auth-accent-strong);
  }

  .auth .btn-secondary {
    background: var(--auth-surface);
    color: var(--auth-accent);
    border-color: var(--auth-border);
    box-shadow: var(--auth-shadow-sm);
  }

  .auth .btn-secondary:hover:not(:disabled) {
    background: var(--auth-accent-soft);
    border-color: #bfdbfe;
    color: var(--auth-accent-strong);
  }

  .auth button:disabled {
    cursor: not-allowed;
    opacity: 0.6;
    transform: none;
  }

  .auth .profile-identity {
    display: flex;
    align-items: center;
    gap: 0.95rem;
  }

  .auth .avatar {
    display: grid;
    place-items: center;
    width: 3.5rem;
    height: 3.5rem;
    flex-shrink: 0;
    border-radius: 999px;
    background: var(--auth-accent-soft);
    color: var(--auth-accent-strong);
    font-family: var(--auth-heading-font);
    font-size: 1.35rem;
    font-weight: 700;
  }

  .auth .profile-name {
    margin: 0;
    font-size: 1.15rem;
    font-weight: 600;
    color: var(--auth-heading);
  }

  .auth .profile-email {
    margin: 0.2rem 0 0;
    color: var(--auth-muted);
    word-break: break-word;
  }

  .auth .details {
    margin: 0;
    display: grid;
    gap: 0;
  }

  .auth .details > div {
    display: grid;
    gap: 0.2rem;
    padding: 0.85rem 0;
    border-bottom: 1px solid var(--auth-border);
  }

  .auth .details > div:first-child {
    padding-top: 0;
  }

  .auth .details > div:last-child {
    border-bottom: 0;
    padding-bottom: 0;
  }

  .auth .details dt {
    margin: 0;
    color: var(--auth-muted);
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .auth .details dd {
    margin: 0;
    word-break: break-word;
  }

  .auth .chip-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
  }

  .auth .chip {
    display: inline-flex;
    align-items: center;
    padding: 0.2rem 0.55rem;
    border-radius: 999px;
    background: var(--auth-accent-soft);
    color: var(--auth-accent-strong);
    font-size: 0.82rem;
    font-weight: 600;
  }

  .auth .tools {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
    padding-top: 0.35rem;
    border-top: 1px solid var(--auth-border);
  }

  .auth .tools .btn {
    padding: 0.4rem 0.75rem;
    font-size: 0.85rem;
    font-weight: 500;
  }

  .auth .origin-hint {
    margin-left: auto;
    font-size: 0.78rem;
    color: var(--auth-muted);
  }

  .auth .raw {
    margin: 0;
    padding: 0.75rem 0.85rem;
    overflow: auto;
    border: 1px solid rgba(148, 163, 184, 0.28);
    border-radius: var(--auth-radius-md);
    background: #0f172a;
    color: #dbeafe;
    box-shadow: var(--auth-shadow-sm);
    font: 0.82rem/1.4 "SFMono-Regular", Consolas, "Liberation Mono", Menlo,
      monospace;
    white-space: pre-wrap;
    word-break: break-word;
  }
}
`

    /**
     * Inserts the auth stylesheet once.
     */
    function ensureStyles() {
        if (typeof document === "undefined" || document.head.querySelector(`style[${STYLES_ATTR}]`)) {
            return
        }
        const style = document.createElement("style")
        style.setAttribute(STYLES_ATTR, "")
        style.textContent = STYLES
        document.head.append(style)
    }

    /**
     * First non-empty attribute value from the element.
     * @param {HTMLElement} element - Element to read.
     * @param {string[]} names - Attribute names, in preference order.
     */
    function readAttribute(element, names) {
        for (const name of names) {
            const value = element.getAttribute(name)
            if (value != null && value.trim() !== "") {
                return value.trim()
            }
        }
        return null
    }

    /**
     * Resolves the Pro origin for an auth block.
     * Uses data-origin or origin when set, otherwise the book page's globals.appUrl,
     * otherwise the published app.
     * @param {HTMLElement} element - The pre.auth element being mounted.
     */
    function readOrigin(element) {
        const explicit = readAttribute(element, ["data-origin", "origin"])
        if (explicit) {
            return explicit.replace(/\/$/, "")
        }
        const fromBook = typeof window !== "undefined" && window.globals && window.globals.appUrl
        const origin = typeof fromBook === "string" && fromBook.trim()
            ? fromBook
            : PUBLISHED_APP_URL
        return origin.replace(/\/$/, "")
    }

    /**
     * Absolute URL for a path on the Pro origin. A missing origin stays relative.
     * @param {string} origin - Pro origin, without a trailing slash.
     * @param {string} path - Path beginning with `/`.
     */
    function apiUrl(origin, path) {
        return origin ? new URL(path, `${origin}/`).toString() : path
    }

    /**
     * Name shown for a signed-in user.
     * @param {{ firstName?: string, lastName?: string, email?: string, id?: string }} user - Auth user.
     */
    function displayName(user) {
        const parts = [user.firstName, user.lastName].filter(Boolean)
        return parts.length > 0 ? parts.join(" ") : user.email || user.id
    }

    /**
     * Role labels on a user, from `roles` or a single `role`.
     * @param {{ roles?: string[], role?: string }} user - Auth user.
     */
    function roleList(user) {
        if (user.roles && user.roles.length) {
            return user.roles
        }
        return user.role ? [user.role] : []
    }

    /**
     * Login URL that returns to this page after sign-in.
     * @param {string} origin - Pro origin, without a trailing slash.
     */
    function loginUrl(origin) {
        const url = new URL("/login", `${origin || window.location.origin}/`)
        url.searchParams.set("next", window.location.href)
        return url.toString()
    }

    /**
     * Builds the sign-in panel and starts the session check.
     * @param {typeof window.van} van - van.js API from the book page.
     * @param {string} origin - Pro origin, without a trailing slash.
     */
    function renderPanel(van, origin) {
        const { button, dd, div, dl, dt, h2, p, pre, span } = van.tags
        const kind = van.state("loading")
        const statusText = van.state("Checking…")
        const user = van.state(null)
        const raw = van.state(null)

        /**
         * Updates the panel to a loading, signed-out, signed-in, or error view.
         * @param {{ kind: string, user?: object, message?: string }} view - Next view.
         * @param {unknown} [body] - Optional JSON to show in the raw panel.
         */
        function show(view, body) {
            kind.val = view.kind
            if (view.kind === "loading") {
                statusText.val = "Checking…"
                user.val = null
            } else if (view.kind === "signed-out") {
                statusText.val = "Signed out"
                user.val = null
            } else if (view.kind === "signed-in") {
                statusText.val = `Signed in as ${displayName(view.user)}`
                user.val = view.user
            } else {
                statusText.val = view.message
                user.val = null
            }
            raw.val = body === undefined ? null : JSON.stringify(body, null, 2)
        }

        /**
         * Loads `/api/auth/me` and updates the panel.
         */
        async function refresh() {
            show({ kind: "loading" })
            const url = apiUrl(origin, "/api/auth/me")
            try {
                const response = await fetch(url, { credentials: "include" })
                const body = await response.json().catch(() => null)
                if (!response.ok) {
                    show({ kind: "error", message: `auth/me failed: HTTP ${response.status}` }, body)
                    return
                }
                const signedIn = body == null ? undefined : body.user
                if (!signedIn) {
                    show({ kind: "signed-out" }, body)
                    return
                }
                show({ kind: "signed-in", user: signedIn }, body)
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                show({
                    kind: "error",
                    message: `Could not reach Pro auth (${message}). Is the Pro server running at this origin? Books must be on *.availabooks.com (or localhost) so the session cookie is sent.`,
                })
            }
        }

        /**
         * Calls `/api/auth/protected` and prints the response.
         */
        async function testProtected() {
            const url = apiUrl(origin, "/api/auth/protected")
            try {
                const response = await fetch(url, { credentials: "include" })
                const body = await response.json().catch(() => null)
                raw.val = JSON.stringify({ status: response.status, body }, null, 2)
                if (!response.ok) {
                    kind.val = "error"
                    statusText.val = `Protected route: HTTP ${response.status}`
                }
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                raw.val = message
                kind.val = "error"
                statusText.val = "Protected route request failed"
            }
        }

        const originLabel = origin || "(same origin)"

        /**
         * Sends the browser to the Pro login page.
         */
        function signIn() {
            window.location.assign(loginUrl(origin))
        }

        /**
         * Signs out, then reloads the session.
         */
        async function signOut() {
            try {
                await fetch(apiUrl(origin, "/api/auth/logout"), {
                    method: "POST",
                    credentials: "include",
                    headers: { Accept: "application/json" },
                })
            } catch {
                // A failed logout still falls through to a session refresh.
            }
            await refresh()
        }

        refresh()

        return div(
            { class: "panel" },
            p(
                {
                    class: () => kind.val === "error" ? "status is-error" : "status",
                    hidden: () => kind.val === "signed-in" || kind.val === "signed-out",
                },
                statusText,
            ),
            div(
                {
                    class: "profile",
                    hidden: () => kind.val !== "signed-in" || user.val == null,
                },
                div(
                    { class: "profile-header" },
                    h2({ class: "heading" }, "Profile"),
                    p({ class: "lead" }, "You are signed in to Pro."),
                ),
                div(
                    { class: "profile-identity" },
                    div(
                        { class: "avatar", "aria-hidden": "true" },
                        () => (user.val ? displayName(user.val) : "?").slice(0, 1).toUpperCase(),
                    ),
                    div(
                        p({ class: "profile-name" }, () => user.val ? displayName(user.val) : ""),
                        p({ class: "profile-email" }, () => (user.val && user.val.email) || ""),
                    ),
                ),
                dl(
                    { class: "details" },
                    div(
                        dt("User ID"),
                        dd(() => (user.val && user.val.id) || "—"),
                    ),
                    div(
                        dt("Organization"),
                        dd(() => (user.val && user.val.organizationId) || "—"),
                    ),
                    div(
                        dt("Role"),
                        dd(() => {
                            const current = user.val
                            if (!current) {
                                return "—"
                            }
                            const roles = roleList(current)
                            return roles.length
                                ? span({ class: "chip-row" }, ...roles.map((role) => span({ class: "chip" }, role)))
                                : "—"
                        }),
                    ),
                    div(
                        dt("Permissions"),
                        dd(() => {
                            const permissions = (user.val && user.val.permissions) || []
                            return permissions.length
                                ? span({ class: "chip-row" }, ...permissions.map((permission) => span({ class: "chip" }, permission)))
                                : "—"
                        }),
                    ),
                ),
                div(
                    { class: "actions" },
                    button({ type: "button", class: "btn btn-secondary", onclick: () => void signOut() }, "Sign out"),
                ),
            ),
            div(
                {
                    class: "login",
                    hidden: () => kind.val === "signed-in" || kind.val === "loading",
                },
                div(
                    { class: "login-header" },
                    h2({ class: "heading" }, "Sign in"),
                    p({ class: "lead" }, "Continue to Pro to sign in with a one-time email code. You will return here afterward."),
                ),
                div(
                    { class: "actions" },
                    button({ type: "button", class: "btn btn-primary", onclick: signIn }, "Sign in with Pro"),
                ),
            ),
            div(
                { class: "tools" },
                button({ type: "button", class: "btn btn-secondary", onclick: () => void refresh() }, "Refresh"),
                button({ type: "button", class: "btn btn-secondary", onclick: () => void testProtected() }, "Test protected"),
                span({ class: "origin-hint", title: originLabel }, () => `Origin: ${originLabel}`),
            ),
            pre({ class: "raw", hidden: () => raw.val == null }, () => raw.val ?? ""),
        )
    }

    /**
     * Empty root that replaces the `<pre class="auth">` marker.
     */
    function createRoot() {
        const root = document.createElement("div")
        root.className = "auth"
        root.setAttribute(MOUNTED, "")
        return root
    }

    /**
     * Replaces one `<pre class="auth">` with the sign-in panel.
     * @param {HTMLElement} element - Marker element to mount.
     */
    function mountAuth(element) {
        if (!(element instanceof HTMLElement) || element.getAttribute(MOUNTED) != null) {
            return null
        }
        const van = window.van
        if (!van || !van.tags || typeof van.state !== "function" || typeof van.add !== "function") {
            console.error("auth.js: van.js is not on this page")
            return null
        }
        ensureStyles()
        const origin = readOrigin(element)
        const root = createRoot()
        if (origin) {
            root.setAttribute("data-origin", origin)
        }
        element.replaceWith(root)
        van.add(root, renderPanel(van, origin))
        return root
    }

    /**
     * Mounts every `<pre class="auth">` under `root` (or the document).
     * @param {ParentNode} [root] - Subtree to scan. Defaults to the document.
     */
    function scanAndMountAuths(root) {
        const scope = root || document
        if (!scope || !("querySelectorAll" in scope)) {
            return []
        }
        const nodes = scope.querySelectorAll("pre.auth")
        const mounted = []
        for (const node of nodes) {
            if (!(node instanceof HTMLElement)) {
                continue
            }
            const result = mountAuth(node)
            if (result) {
                mounted.push(result)
            }
        }
        return mounted
    }

    if (typeof document !== "undefined") {
        scanAndMountAuths()
    }

    api.mountAuth = mountAuth
    api.scanAndMountAuths = scanAndMountAuths
    Object.defineProperty(api, Symbol.toStringTag, { value: "Module" })
})(this.auth = this.auth || {})
