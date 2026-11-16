// Copied unchanged from ../../narration-extension/background/appFetch.js (an unpacked
// extension cannot import from a sister folder). Keep the two in sync.

// Signed-in requests to app.availabooks.com, sent from inside an open
// https://availabooks.com tab rather than from this service worker.
//
// Why: the app's session cookie is Partitioned (CHIPS — see
// app/src/auth/session.ts's sessionCookieBaseOptions), so the browser only
// sends it when the top-level site is availabooks.com. A fetch from the
// extension's service worker has chrome-extension://<id> as its top-level
// site, so the cookie never goes along and every call comes back 401 even
// while the user is signed in. A fetch made by a script running in an
// availabooks.com tab carries that tab's partition, and is a same-site,
// CORS-allowed (*.availabooks.com) request from the app's point of view.

const SITE_TAB_PATTERN = "https://availabooks.com/*";

/**
 * Runs inside the availabooks.com tab via chrome.scripting.executeScript —
 * must be self-contained. Never rejects; returns { status, payload } or
 * { networkError }.
 * @param {string} url
 * @param {string} method
 * @param {string} contentType
 * @param {string} bodyText - JSON text, or base64 when bodyIsBase64.
 * @param {boolean} bodyIsBase64
 */
function pageFetch(url, method, contentType, bodyText, bodyIsBase64) {
  return (async () => {
    try {
      let body = bodyText;
      if (bodyIsBase64) {
        const binary = atob(bodyText);
        body = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          body[i] = binary.charCodeAt(i);
        }
      }
      const response = await fetch(url, {
        method,
        credentials: "include",
        headers: { "Content-Type": contentType },
        body,
      });
      let payload = {};
      try {
        payload = await response.json();
      } catch {
        // non-JSON body
      }
      return { status: response.status, payload };
    } catch (err) {
      return { networkError: err && err.message ? err.message : String(err) };
    }
  })();
}

/**
 * An open availabooks.com tab to send requests from: `preferredTabId` when
 * it is still one, else any open one, else null.
 * @param {number | null | undefined} preferredTabId
 */
async function findSiteTab(preferredTabId) {
  const tabs = await chrome.tabs.query({ url: SITE_TAB_PATTERN });
  if (preferredTabId != null) {
    const preferred = tabs.find((tab) => tab.id === preferredTabId);
    if (preferred) return preferred.id;
  }
  return tabs[0]?.id ?? null;
}

/**
 * Sends one signed-in request to app.availabooks.com through an
 * availabooks.com tab. Resolves to { status, payload }; throws with a
 * user-facing message when no such tab is open or the request can't be sent.
 * @param {{ url: string, method: string, contentType: string, bodyText: string, bodyIsBase64?: boolean, preferredTabId?: number | null }} request
 */
export async function appFetch({ url, method, contentType, bodyText, bodyIsBase64 = false, preferredTabId }) {
  const tabId = await findSiteTab(preferredTabId);
  if (tabId == null) {
    throw new Error("Keep an availabooks.com chapter tab open — uploads are sent through it so your sign-in goes along.");
  }
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId },
    func: pageFetch,
    args: [url, method, contentType, bodyText, bodyIsBase64],
  });
  if (!result) {
    throw new Error("The availabooks.com tab didn't return a result — reload it and retry.");
  }
  if (result.networkError) {
    throw new Error(`Request to app.availabooks.com failed: ${result.networkError}`);
  }
  return result;
}
