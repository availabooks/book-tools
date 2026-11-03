const vscode = require("vscode");
const https = require("https");
const { URL } = require("url");

const APP_BASE_URL = "https://app.availabooks.com";
const SESSION_SECRET_KEY = "availabooks.session";
const SESSION_EMAIL_KEY = "availabooks.sessionEmail";
const SESSION_NAME_KEY = "availabooks.sessionName";
const SESSION_SUPERUSER_KEY = "availabooks.sessionSuperuser";
const REQUEST_TIMEOUT_MS = 30000;

// `app`'s completeSignIn (app/src/auth/complete.ts) writes the sealed
// session under one of two cookie names depending on whether the signed-in
// user has an organization membership WorkOS auto-selected (see
// setSessionCookie/sessionCookieNameForCourse in app/src/auth/session.ts):
// the plain legacy name for an identity with no org, or a per-course name
// when one was selected. This extension has no notion of "which course" —
// book-publish access is independent of course orgs — so it must accept
// whichever name the server actually issued rather than assuming one.
const LEGACY_SESSION_COOKIE = "availabooks-app-session";
const COURSE_COOKIE_PREFIX = "availabook-course-";

let extensionContext;

/**
 * Stores the extension context so the rest of this module can reach
 * SecretStorage/globalState without every call site threading it through —
 * mirrors extension.js's own module-level `outputChannel`/`selectedBookPath`.
 * @param {vscode.ExtensionContext} context
 */
function init(context) {
  extensionContext = context;
}

/**
 * Posts/gets JSON against `app` using Node's `https` module directly rather
 * than the global `fetch` — deliberately, not out of habit: WHATWG fetch's
 * Set-Cookie handling is inconsistent across runtimes (some hide it like a
 * browser, some collapse several Set-Cookie headers into one ambiguous
 * comma-joined string), and `app`'s setSessionCookie (app/src/auth/session.ts)
 * always sends *multiple* Set-Cookie headers for the same cookie name (it
 * clears old variants before writing the real one). Node's raw
 * `IncomingMessage.headers["set-cookie"]` is always a plain array of the
 * literal header lines, with no such ambiguity.
 * @param {string} path
 * A Buffer `body` is sent as-is with `contentType` (e.g. an MP3 clip); any
 * other body is sent as JSON.
 * @param {{ method?: string, body?: object | Buffer, contentType?: string, cookiePair?: { name: string, value: string } }} [options]
 * @returns {Promise<{ status: number, json: object, setCookie: string[] }>}
 */
function requestJson(path, options = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${APP_BASE_URL}${path}`);
    const isRaw = Buffer.isBuffer(options.body);
    const payload = isRaw ? options.body : options.body ? JSON.stringify(options.body) : undefined;
    const headers = {
      Origin: "http://localhost",
      ...(payload
        ? {
          "Content-Type": isRaw ? options.contentType || "application/octet-stream" : "application/json",
          "Content-Length": Buffer.byteLength(payload),
        }
        : {}),
      ...(options.cookiePair
        ? { Cookie: `${options.cookiePair.name}=${options.cookiePair.value}` }
        : {}),
    };
    const req = https.request(
      {
        hostname: url.hostname,
        path: `${url.pathname}${url.search}`,
        method: options.method || "GET",
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json;
          try {
            json = text ? JSON.parse(text) : {};
          } catch {
            json = {};
          }
          const setCookieHeader = res.headers["set-cookie"];
          resolve({
            status: res.statusCode,
            json,
            setCookie: Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : [],
          });
        });
      },
    );
    req.setTimeout(REQUEST_TIMEOUT_MS, () => {
      req.destroy(new Error(`Availabooks API request timed out after ${REQUEST_TIMEOUT_MS / 1000}s: ${path}`));
    });
    req.on("error", reject);
    if (payload) {
      req.write(payload);
    }
    req.end();
  });
}

/**
 * Finds our session cookie (legacy or per-course name — see the constants'
 * doc comment above) among several Set-Cookie header lines, ignoring
 * attributes (Path/Domain/Secure/...) since this module only ever resends
 * the bare name=value pair, always against APP_BASE_URL. `app` clears older
 * cookie variants (empty value) *before* writing the real one, so several
 * headers can share the same name — the last one is the one that actually
 * took effect (RFC 6265 last-write-wins), so this keeps scanning rather than
 * returning on the first match.
 * @param {string[]} setCookieHeaders
 * @returns {{ name: string, value: string } | null}
 */
function findSessionCookie(setCookieHeaders) {
  let found = null;
  for (const entry of setCookieHeaders) {
    const [pair] = entry.split(";");
    const eq = pair.indexOf("=");
    if (eq === -1) {
      continue;
    }
    const name = pair.slice(0, eq).trim();
    if (name === LEGACY_SESSION_COOKIE || name.startsWith(COURSE_COOKIE_PREFIX)) {
      found = { name, value: pair.slice(eq + 1).trim() };
    }
  }
  return found;
}

/**
 * @returns {Promise<{ name: string, value: string } | null>}
 */
async function getStoredSession() {
  const raw = await extensionContext.secrets.get(SESSION_SECRET_KEY);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * @param {{ name: string, value: string }} cookiePair
 */
async function storeSession(cookiePair) {
  await extensionContext.secrets.store(SESSION_SECRET_KEY, JSON.stringify(cookiePair));
}

async function clearStoredSession() {
  await extensionContext.secrets.delete(SESSION_SECRET_KEY);
}

/**
 * Signed-in email for display (e.g. the sidebar panel), or null when signed out.
 */
function signedInEmail() {
  return extensionContext.globalState.get(SESSION_EMAIL_KEY) || null;
}

/**
 * Signed-in author's { firstName, lastName } (cached by getProfile), or null
 * when signed out or not yet fetched — used for draft-branch/folder naming
 * (see git.js's draftBranchNameFor).
 */
function signedInName() {
  return extensionContext.globalState.get(SESSION_NAME_KEY) || null;
}

/**
 * Whether the signed-in user has the app's "superuser" permission, as last
 * reported by `GET /api/auth/me` (see getProfile). Only decides whether the
 * sidebar shows its Admin Tools card — every admin action is still
 * authorized where it actually happens (GitHub, or the app API).
 */
function isSuperuser() {
  return Boolean(signedInEmail() && extensionContext.globalState.get(SESSION_SUPERUSER_KEY));
}

/**
 * Prompts email + emailed one-time code via VS Code's native input boxes and
 * exchanges them for a sealed WorkOS session (Magic Auth: two JSON POSTs, no
 * browser redirect needed — see app/src/routes/api/auth.ts). Stores the
 * resulting session cookie in SecretStorage. Loops on a wrong/expired code
 * rather than failing the whole flow on one typo.
 * @param {(text: string) => void} [log]
 */
async function signIn(log) {
  if (log) {
    log("Sign-in required — enter your email in the prompt at the top of the VS Code window.");
  }
  const email = await vscode.window.showInputBox({
    prompt: "Sign in to Availabooks — email address",
    placeHolder: "you@example.com",
    ignoreFocusOut: true,
    validateInput: (value) => (value && value.includes("@") ? null : "Enter a valid email address"),
  });
  if (!email) {
    throw new Error("Sign-in cancelled.");
  }

  const sendResult = await requestJson("/api/auth/magic/send", { method: "POST", body: { email } });
  if (sendResult.status < 200 || sendResult.status >= 300) {
    throw new Error(`Could not send a sign-in code: ${sendResult.json.error || `HTTP ${sendResult.status}`}`);
  }
  if (log) {
    log(`Sent a sign-in code to ${email}.`);
  }

  for (;;) {
    const code = await vscode.window.showInputBox({
      prompt: `Enter the sign-in code emailed to ${email}`,
      placeHolder: "123456",
      ignoreFocusOut: true,
    });
    if (!code) {
      throw new Error("Sign-in cancelled.");
    }

    const verifyResult = await requestJson("/api/auth/magic/verify", { method: "POST", body: { email, code } });
    if (verifyResult.status >= 200 && verifyResult.status < 300) {
      const session = findSessionCookie(verifyResult.setCookie);
      if (!session) {
        throw new Error("Signed in, but no session cookie was returned. Please try again.");
      }
      await storeSession(session);
      await extensionContext.globalState.update(SESSION_EMAIL_KEY, email);
      await getProfile(log);
      if (log) {
        log(`Signed in as ${email}.`);
      }
      return email;
    }

    const retry = await vscode.window.showErrorMessage(
      `Sign-in failed: ${verifyResult.json.error || `HTTP ${verifyResult.status}`}`,
      "Try Again",
    );
    if (retry !== "Try Again") {
      throw new Error("Sign-in cancelled.");
    }
  }
}

/**
 * Clears the stored session. Does not revoke it server-side (WorkOS sealed
 * sessions have no revocation endpoint used elsewhere in this codebase) —
 * it simply expires on its own and is no longer sent by this extension.
 */
async function signOut() {
  await clearStoredSession();
  await extensionContext.globalState.update(SESSION_EMAIL_KEY, undefined);
  await extensionContext.globalState.update(SESSION_NAME_KEY, undefined);
  await extensionContext.globalState.update(SESSION_SUPERUSER_KEY, undefined);
}

/**
 * Calls one `app` API endpoint with the stored session cookie, transparently
 * handling session rotation (refreshSealedSession issues a new cookie on an
 * expired-but-refreshable session) and a one-time sign-in retry on 401.
 * @param {string} path - e.g. "/api/books/js/publish-token".
 * @param {{ method?: string, body?: object | Buffer, contentType?: string }} [options]
 * @param {(text: string) => void} [log]
 */
async function apiRequest(path, options = {}, log) {
  let session = await getStoredSession();
  if (!session) {
    await signIn(log);
    session = await getStoredSession();
  }

  const doRequest = async () => {
    const result = await requestJson(path, { ...options, cookiePair: session });
    const rotated = findSessionCookie(result.setCookie);
    if (rotated) {
      await storeSession(rotated);
      session = rotated;
    }
    return result;
  };

  let result = await doRequest();

  if (result.status === 401) {
    await clearStoredSession();
    await signIn(log);
    session = await getStoredSession();
    result = await doRequest();
    if (result.status === 401) {
      throw new Error("Sign-in failed — please try the command again.");
    }
  }

  if (result.status === 403) {
    throw new Error(
      `You don't have publish access to this book (${result.json.error || "forbidden"}). Ask a superuser to grant you access.`,
    );
  }

  if (result.status < 200 || result.status >= 300) {
    throw new Error(result.json.error || `Availabooks API request failed: HTTP ${result.status}`);
  }

  return result.json;
}

/**
 * Caches the parts of a `GET /api/auth/me` user that this extension keeps
 * around — { firstName, lastName } and the superuser flag — and returns the
 * name.
 * @param {{ firstName?: string, lastName?: string, superuser?: boolean }} user
 */
async function cacheProfile(user) {
  const name = { firstName: user.firstName || null, lastName: user.lastName || null };
  await extensionContext.globalState.update(SESSION_NAME_KEY, name);
  await extensionContext.globalState.update(SESSION_SUPERUSER_KEY, Boolean(user.superuser));
  return name;
}

/**
 * Fetches the signed-in user's WorkOS profile (`GET /api/auth/me`, mounted
 * in app/src/routes/api/app.ts) and caches { firstName, lastName } in
 * globalState so branch/folder naming (see git.js) doesn't need a network
 * round trip on every use. Returns null when signed out.
 * @param {(text: string) => void} [log]
 */
async function getProfile(log) {
  const result = await apiRequest("/api/auth/me", {}, log);
  if (!result.user) {
    return null;
  }
  return cacheProfile(result.user);
}

/**
 * Re-reads `GET /api/auth/me` for an already-stored session, without ever
 * prompting — unlike getProfile, an expired session or network failure is
 * silently ignored instead of starting sign-in. Run at startup so the
 * superuser flag stays current (e.g. for sessions from before the server
 * reported it). Resolves true when the cached profile was updated.
 */
async function refreshProfileQuietly() {
  const session = await getStoredSession();
  if (!session) {
    return false;
  }
  try {
    const result = await requestJson("/api/auth/me", { cookiePair: session });
    const rotated = findSessionCookie(result.setCookie);
    if (rotated) {
      await storeSession(rotated);
    }
    if (result.status < 200 || result.status >= 300 || !result.json.user) {
      return false;
    }
    await cacheProfile(result.json.user);
    return true;
  } catch {
    return false;
  }
}

/**
 * Mints a short-lived Cloudflare Pages-deploy token for `slug`, gated by the
 * signed-in user's book-publish authorization (see app/src/book-access.ts).
 * @param {string} slug - The book's app-catalog slug (config.json's appSlug).
 * @param {(text: string) => void} [log]
 */
async function requestPublishToken(slug, log) {
  if (log) {
    log(`Requesting a publish token for '${slug}'...`);
  }
  return apiRequest(`/api/books/${slug}/publish-token`, { method: "POST" }, log);
}

/**
 * Asks for a short-lived grant to publish `slug`'s interview pages to EPIC
 * (see epicInterviews.js), gated the same way as requestPublishToken.
 * Resolves to { book, exp, sig }.
 * @param {string} slug - The book's app-catalog slug (config.json's appSlug).
 * @param {(text: string) => void} [log]
 */
async function requestEpicGrant(slug, log) {
  if (log) {
    log(`Requesting an EPIC publishing grant for '${slug}'...`);
  }
  return apiRequest(`/api/books/${slug}/epic-grant`, { method: "POST" }, log);
}

/**
 * Lists a just-published book on availabooks.com — the router's allowlist
 * and landing-page catalog (see app/src/routes/api/books.ts's
 * updateCatalog). Resolves to { slug, status }, where status is "added",
 * "updated", or "unlisted" (the book isn't listed yet and only a superuser
 * can add it).
 * @param {string} slug
 * @param {{ title: string, authors?: string[], subject?: string, description?: string, chapters?: number, host?: string }} entry
 * @param {(text: string) => void} [log]
 * @returns {Promise<{ slug: string, status: "added" | "updated" | "unlisted" }>}
 */
async function updateBookCatalog(slug, entry, log) {
  if (log) {
    log(`Updating the availabooks.com listing for '${slug}'...`);
  }
  return apiRequest(`/api/books/${slug}/catalog`, { method: "POST", body: entry }, log);
}

/**
 * Lists current owners of a book, each as { id, label } — label is a
 * display name/email resolved server-side when available, falling back to
 * the bare WorkOS user id.
 * @param {string} slug
 * @param {(text: string) => void} [log]
 * @returns {Promise<{ slug: string, owners: { id: string, label: string }[] }>}
 */
async function getBookAccess(slug, log) {
  return apiRequest(`/api/books/${slug}/access`, {}, log);
}

/**
 * Grants publish access by email, returning the updated owner list.
 * @param {string} slug
 * @param {string} email
 * @param {(text: string) => void} [log]
 */
async function addBookOwner(slug, email, log) {
  return apiRequest(`/api/books/${slug}/access`, { method: "POST", body: { addOwnerEmail: email } }, log);
}

/**
 * Revokes publish access by WorkOS user id, returning the updated owner list.
 * @param {string} slug
 * @param {string} ownerId
 * @param {(text: string) => void} [log]
 */
async function removeBookOwner(slug, ownerId, log) {
  return apiRequest(`/api/books/${slug}/access`, { method: "POST", body: { removeOwnerId: ownerId } }, log);
}

/**
 * Registers a new book in the Availabooks catalog and grants `ownerEmail`
 * publish access to it, in one call (see app/src/routes/api/books.ts's
 * createBook) — the app-side half of initializing a new book, alongside the
 * locally-scaffolded config.json and first commit/push (see bookScaffold.js
 * and git.js's initializeManuscriptBranch).
 * @param {string} slug
 * @param {string} title
 * @param {string} ownerEmail
 * @param {(text: string) => void} [log]
 */
async function createBook(slug, title, ownerEmail, log) {
  return apiRequest("/api/books", { method: "POST", body: { slug, title, ownerEmail } }, log);
}

/**
 * Uploads one narration clip to `app`'s R2-backed audio route (see
 * app/src/routes/api/audio.ts) — the same PUT the Chrome narration extension
 * makes, overwriting any existing clip with that id.
 * @param {string} slug - The book's audio namespace (from a chapter's manifest src).
 * @param {string} id - The element's data-audio-id.
 * @param {Buffer} mp3 - Raw MP3 bytes (10 MB max server-side).
 * @param {(text: string) => void} [log]
 */
async function uploadAudioClip(slug, id, mp3, log) {
  return apiRequest(`/audio/${slug}/${id}.mp3`, { method: "PUT", body: mp3, contentType: "audio/mpeg" }, log);
}

/**
 * Deletes one narration clip (a no-op server-side when it's already gone).
 * @param {string} slug - See uploadAudioClip.
 * @param {string} id - The element's data-audio-id.
 * @param {(text: string) => void} [log]
 */
async function deleteAudioClip(slug, id, log) {
  return apiRequest(`/audio/${slug}/${id}.mp3`, { method: "DELETE" }, log);
}

module.exports = {
  init,
  signIn,
  signOut,
  signedInEmail,
  signedInName,
  isSuperuser,
  getProfile,
  refreshProfileQuietly,
  requestPublishToken,
  requestEpicGrant,
  updateBookCatalog,
  getBookAccess,
  addBookOwner,
  createBook,
  removeBookOwner,
  uploadAudioClip,
  deleteAudioClip,
};
