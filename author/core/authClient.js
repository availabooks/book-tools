const crypto = require("crypto");
const http = require("http");
const https = require("https");
const { URL } = require("url");

const APP_BASE_URL = "https://app.availabooks.org";
const SESSION_SECRET_KEY = "availabooks.session";
const SESSION_EMAIL_KEY = "availabooks.sessionEmail";
const SESSION_NAME_KEY = "availabooks.sessionName";
const SESSION_SUPERUSER_KEY = "availabooks.sessionSuperuser";
const REQUEST_TIMEOUT_MS = 30000;

// The account session cookie `app` sets after sign-in
// (ACCOUNT_SESSION_COOKIE in app/src/auth/account-session.ts). Sign-in happens
// in the browser; app/src/auth/cli-login.tsx hands the cookie back to
// the extension or CLI through a one-time code. Both take only an AvailaBooks
// account (email and password): that sign-in page offers no Google option,
// and the app refuses to hand over a Google account's session. The older names are still accepted so a
// stored session from before the switch is recognised (and then rejected by
// the server, which prompts a fresh sign-in).
const ACCOUNT_SESSION_COOKIE = "availabooks-session";
const LEGACY_SESSION_COOKIE = "availabooks-app-session";
const COURSE_COOKIE_PREFIX = "availabook-course-";
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Where the session lives and how sign-in reaches a browser, supplied by the
 * host (the VS Code extension or the CLI) through init(). `secrets` and
 * `state` have the same shapes as VS Code's SecretStorage and globalState, so
 * the extension can pass its own straight through.
 * @typedef {object} AuthHost
 * @property {{ get(key: string): Promise<string | undefined>, store(key: string, value: string): Promise<void>, delete(key: string): Promise<void> }} secrets
 * @property {{ get(key: string): any, update(key: string, value: any): Promise<void> }} state
 * @property {(url: string) => Promise<boolean>} openUrl - Opens the sign-in page; resolves false if it couldn't.
 * @property {string} [returnTo] - Where the "you can close this tab" page sends the user back to, e.g. "VS Code".
 * @property {boolean} [autoSignIn] - Whether an API call made while signed out
 *   starts a browser sign-in (true, the default) or throws NotSignedInError.
 */

/** @type {AuthHost} */
let host;

/** Thrown by API calls when signed out and the host disabled autoSignIn. */
class NotSignedInError extends Error {
  constructor(message = "Not signed in to Availabooks.") {
    super(message);
    this.name = "NotSignedInError";
  }
}

/**
 * Stores the host so the rest of this module can reach session storage
 * without every call site threading it through.
 * @param {AuthHost} authHost
 */
function init(authHost) {
  host = { returnTo: "the app", autoSignIn: true, ...authHost };
}

function requireHost() {
  if (!host) {
    throw new Error("authClient.init() must be called before using Availabooks sign-in.");
  }
  return host;
}

/**
 * Signs in when an API call finds no usable session, or throws when the host
 * turned that off.
 * @param {(text: string) => void} [log]
 */
async function signInForRequest(log) {
  if (!requireHost().autoSignIn) {
    throw new NotSignedInError();
  }
  await signIn(log);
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
    if (name === ACCOUNT_SESSION_COOKIE || name === LEGACY_SESSION_COOKIE || name.startsWith(COURSE_COOKIE_PREFIX)) {
      found = { name, value: pair.slice(eq + 1).trim() };
    }
  }
  return found;
}

/**
 * @returns {Promise<{ name: string, value: string } | null>}
 */
async function getStoredSession() {
  const raw = await requireHost().secrets.get(SESSION_SECRET_KEY);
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
  await requireHost().secrets.store(SESSION_SECRET_KEY, JSON.stringify(cookiePair));
}

async function clearStoredSession() {
  await requireHost().secrets.delete(SESSION_SECRET_KEY);
}

/**
 * Signed-in email for display (e.g. the sidebar panel), or null when signed out.
 */
function signedInEmail() {
  return requireHost().state.get(SESSION_EMAIL_KEY) || null;
}

/**
 * Signed-in author's { firstName, lastName } (cached by getProfile), or null
 * when signed out or not yet fetched — used for draft-branch/folder naming
 * (see git.js's draftBranchNameFor).
 */
function signedInName() {
  return requireHost().state.get(SESSION_NAME_KEY) || null;
}

/**
 * Whether the signed-in user has the app's "superuser" permission, as last
 * reported by `GET /api/auth/me` (see getProfile). Only decides whether the
 * sidebar shows its Admin Tools card — every admin action is still
 * authorized where it actually happens (GitHub, or the app API).
 */
function isSuperuser() {
  return Boolean(signedInEmail() && requireHost().state.get(SESSION_SUPERUSER_KEY));
}

/**
 * Waits on a loopback port for the browser to come back from `app`'s CLI sign-in
 * (`/api/auth/cli/login` → `/login` → AvailaBooks account sign-in → `/api/auth/cli/complete`),
 * which redirects to `http://127.0.0.1:<port>/callback?code=…&state=…`.
 * @param {string} state - Random value the callback must echo.
 * @returns {Promise<{ port: number, code: Promise<string>, close: () => void }>}
 */
function listenForCallback(state) {
  return new Promise((resolve, reject) => {
    let settle;
    let fail;
    const code = new Promise((res, rej) => {
      settle = res;
      fail = rej;
    });
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const ok = url.searchParams.get("state") === state && url.searchParams.get("code");
      const returnTo = requireHost().returnTo.replace(/[<>&"]/g, "");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        ok
          ? `<!doctype html><title>Signed in</title><p>Signed in to AvailaBooks. You can close this tab and return to ${returnTo}.</p>`
          : `<!doctype html><title>Sign-in failed</title><p>Sign-in didn't match this request. Try again from ${returnTo}.</p>`,
      );
      if (ok) {
        settle(url.searchParams.get("code"));
      } else {
        fail(new Error("Sign-in failed: the browser returned an unexpected response."));
      }
    });
    const timer = setTimeout(() => fail(new Error("Sign-in timed out. Please try again.")), SIGN_IN_TIMEOUT_MS);
    const close = () => {
      clearTimeout(timer);
      server.close();
    };
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({ port: server.address().port, code, close });
    });
  });
}

/**
 * Signs in through the browser: opens AvailaBooks' sign-in page (an
 * AvailaBooks account, email and password), waits for it to hand back a one-time code on a
 * loopback port, and exchanges that for the session cookie, which is stored in
 * the host's `secrets`.
 * @param {(text: string) => void} [log]
 */
async function signIn(log) {
  requireHost();
  const state = crypto.randomBytes(24).toString("base64url");
  const callback = await listenForCallback(state);
  try {
    const redirectUri = `http://127.0.0.1:${callback.port}/callback`;
    const loginUrl = new URL("/api/auth/cli/login", APP_BASE_URL);
    loginUrl.searchParams.set("redirect_uri", redirectUri);
    loginUrl.searchParams.set("state", state);
    if (log) {
      log("Opening AvailaBooks sign-in in your browser…");
    }
    const opened = await host.openUrl(loginUrl.toString());
    if (!opened) {
      throw new Error(`Couldn't open the browser. Open this address to sign in: ${loginUrl}`);
    }

    const code = await callback.code;
    const exchange = await requestJson("/api/auth/cli/exchange", { method: "POST", body: { code, state } });
    const cookie = exchange.json && exchange.json.cookie;
    if (exchange.status < 200 || exchange.status >= 300 || !cookie || !cookie.name || !cookie.value) {
      throw new Error(`Sign-in failed: ${(exchange.json && exchange.json.error) || `HTTP ${exchange.status}`}`);
    }
    await storeSession({ name: cookie.name, value: cookie.value });
    await getProfile(log);
    const email = signedInEmail() || "your account";
    if (log) {
      log(`Signed in as ${email}.`);
    }
    return email;
  } finally {
    callback.close();
  }
}

/**
 * Signs in without a browser on this computer (a cloud agent, a server, SSH):
 * asks `app` for a short code (POST /api/auth/cli/device), shows it with
 * where to enter it, and polls until the author approves it in any browser.
 * `app` then hands back a session of this CLI's own. See app's
 * src/auth/cli-device.tsx.
 * @param {(text: string) => void} [log]
 * @param {{ onCode?: (code: { userCode: string, url: string, completeUrl: string, expiresIn: number }) => void }} [options]
 */
async function signInWithDeviceCode(log, options = {}) {
  requireHost();
  const started = await requestJson("/api/auth/cli/device", { method: "POST" });
  const device = started.json || {};
  if (started.status !== 200 || !device.device_code || !device.user_code) {
    throw new Error(`Couldn't start sign-in: ${device.error || `HTTP ${started.status}`}`);
  }
  const code = {
    userCode: device.user_code,
    url: device.verification_uri,
    completeUrl: device.verification_uri_complete,
    expiresIn: device.expires_in,
  };
  if (options.onCode) {
    options.onCode(code);
  } else if (log) {
    log(`Open ${code.url} in any browser, sign in, and enter this code:\n\n    ${code.userCode}\n\n(or open ${code.completeUrl}). Waiting for approval...`);
  }

  let interval = (Number(device.interval) > 0 ? Number(device.interval) : 5) * 1000;
  const deadline = Date.now() + (Number(device.expires_in) || 600) * 1000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, interval));
    const polled = await requestJson("/api/auth/cli/device/token", { method: "POST", body: { device_code: device.device_code } });
    const body = polled.json || {};
    if (polled.status === 200 && body.cookie && body.cookie.name && body.cookie.value) {
      await storeSession({ name: body.cookie.name, value: body.cookie.value });
      await getProfile(log);
      const email = signedInEmail() || "your account";
      if (log) {
        log(`Signed in as ${email}.`);
      }
      return email;
    }
    if (body.error === "authorization_pending") {
      continue;
    }
    if (body.error === "slow_down") {
      interval += 5000;
      continue;
    }
    if (body.error === "access_denied") {
      throw new Error("Sign-in was denied in the browser.");
    }
    if (body.error === "expired_token") {
      break;
    }
    throw new Error(`Sign-in failed: ${body.error || `HTTP ${polled.status}`}`);
  }
  throw new Error("The code expired before it was approved. Run the sign-in again for a new one.");
}

/**
 * Clears the stored session. Does not end it server-side; it expires after
 * 60 days without use and is no longer sent by these tools.
 */
async function signOut() {
  await clearStoredSession();
  await requireHost().state.update(SESSION_EMAIL_KEY, undefined);
  await requireHost().state.update(SESSION_NAME_KEY, undefined);
  await requireHost().state.update(SESSION_SUPERUSER_KEY, undefined);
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
    await signInForRequest(log);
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
    if (!requireHost().autoSignIn) {
      throw new NotSignedInError("Your Availabooks session has expired.");
    }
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
 * Whether a `GET /api/auth/me` user is an AvailaBooks (email and password)
 * account — the only kind the author tools (extension and CLI) accept. Google
 * accounts and course-only (Voshi) sessions are not.
 * @param {{ accountType?: string }} user
 */
function isAvailabooksAccount(user) {
  return user.accountType === "availabooks";
}

/**
 * Caches the parts of a `GET /api/auth/me` user that these tools keep
 * around — { firstName, lastName } and the superuser flag — and returns the
 * name.
 * Signs out (and throws) when the account isn't an AvailaBooks account.
 * @param {{ firstName?: string, lastName?: string, superuser?: boolean, accountType?: string }} user
 */
async function cacheProfile(user) {
  if (!isAvailabooksAccount(user)) {
    await signOut();
    throw new Error(
      "AvailaBooks author tools need an AvailaBooks account (email and password), not a Google account. Sign in again with an AvailaBooks account.",
    );
  }
  const name = { firstName: user.firstName || null, lastName: user.lastName || null };
  if (user.email) {
    await requireHost().state.update(SESSION_EMAIL_KEY, user.email);
  }
  await requireHost().state.update(SESSION_NAME_KEY, name);
  await requireHost().state.update(SESSION_SUPERUSER_KEY, Boolean(user.superuser));
  return name;
}

/**
 * Fetches the signed-in user's profile (`GET /api/auth/me`, mounted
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
 * reported it). A session that isn't an AvailaBooks account is signed out.
 * Resolves true when the cached profile was updated or cleared.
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
    if (!isAvailabooksAccount(result.json.user)) {
      // A Google session stored before Author Tools required an AvailaBooks
      // account: drop it, so the next action asks for an AvailaBooks sign-in.
      await signOut();
      return true;
    }
    await cacheProfile(result.json.user);
    return true;
  } catch {
    return false;
  }
}

/**
 * The latest run of the shared publish workflow that GitHub Actions reported
 * for `branch` of `slug` (see app's /api/books/:slug/runs/:branch), or null.
 * Resolves to { slug, run: { branch, sha, status, url, runUrl, at } | null }.
 * @param {string} slug
 * @param {string} branch
 * @param {(text: string) => void} [log]
 */
async function getBookRun(slug, branch, log) {
  return apiRequest(`/api/books/${slug}/runs/${encodeURIComponent(branch)}`, {}, log);
}

/**
 * Asks for a short-lived grant to publish `slug`'s interview pages to EPIC
 * (see epicInterviews.js), gated by publish access to the book.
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
 * Lists a just-published book on availabooks.org — the router's allowlist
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
    log(`Updating the availabooks.org listing for '${slug}'...`);
  }
  return apiRequest(`/api/books/${slug}/catalog`, { method: "POST", body: entry }, log);
}

/**
 * The GitHub repository whose Actions runs publish `slug` through the shared
 * workflow (availabooks/book-ci), or null. Resolves to { slug, repository }.
 * @param {string} slug
 * @param {(text: string) => void} [log]
 */
async function getBookRepository(slug, log) {
  return apiRequest(`/api/books/${slug}/repository`, {}, log);
}

/**
 * Links (or, with null, unlinks) the repository that publishes `slug`.
 * Only a book owner can. Resolves to { slug, repository }.
 * @param {string} slug
 * @param {string | null} repository - "owner/name".
 * @param {(text: string) => void} [log]
 */
async function setBookRepository(slug, repository, log) {
  return apiRequest(`/api/books/${slug}/repository`, { method: "PUT", body: { repository } }, log);
}

/**
 * Lists current owners of a book, each as { id, label } — label is a
 * display name/email resolved server-side when available, falling back to
 * the bare account id.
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
 * Revokes publish access by account id, returning the updated owner list.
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

/**
 * Says where readers load a book's clips from: "r2" or "pages" (see
 * app/src/routes/api/audio.ts's /hosting routes). Version is what GET
 * /audio/<slug>/hosting returned; a stale one fails with version_conflict.
 * @param {string} slug - See uploadAudioClip.
 * @param {"r2" | "pages"} host
 * @param {string | null} version
 * @param {(text: string) => void} [log]
 * @returns {Promise<{ host: string, updatedAt: string, version: string }>}
 */
async function setAudioHosting(slug, host, version, log) {
  return apiRequest(`/audio/${slug}/hosting`, { method: "PUT", body: { host, version } }, log);
}

/**
 * Every clip the book has in R2, with sizes.
 * @param {string} slug - See uploadAudioClip.
 * @param {(text: string) => void} [log]
 * @returns {Promise<{ clips: { id: string, size: number }[], count: number, bytes: number }>}
 */
async function listAudioClips(slug, log) {
  return apiRequest(`/audio/${slug}/clips`, {}, log);
}

/**
 * Deletes every clip the book has in R2. The app refuses unless the book is
 * already served from Pages.
 * @param {string} slug - See uploadAudioClip.
 * @param {(text: string) => void} [log]
 * @returns {Promise<{ deleted: number }>}
 */
async function removeAllAudioClips(slug, log) {
  return apiRequest(`/audio/${slug}/remove-all`, { method: "POST", body: { confirm: slug } }, log);
}

module.exports = {
  init,
  setAudioHosting,
  listAudioClips,
  removeAllAudioClips,
  NotSignedInError,
  signIn,
  signInWithDeviceCode,
  signOut,
  signedInEmail,
  signedInName,
  isSuperuser,
  getProfile,
  refreshProfileQuietly,
  getBookRun,
  requestEpicGrant,
  updateBookCatalog,
  getBookAccess,
  getBookRepository,
  setBookRepository,
  addBookOwner,
  createBook,
  removeBookOwner,
  uploadAudioClip,
  deleteAudioClip,
};
