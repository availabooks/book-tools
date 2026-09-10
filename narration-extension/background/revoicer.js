import { getRevoicerSettings } from "./revoicerSettings.js";

// Injected verbatim into the Revoicer tab via chrome.scripting.executeScript
// — must be fully self-contained (no closures over this module's scope).
// This is the piece that genuinely needs Revoicer's real selectors (see
// this extension's README, "Step 1: selector discovery"); the defaults in
// revoicerSettings.js are placeholders, not a guess at Revoicer's actual
// markup.
//
// Deliberately never throws/rejects — chrome.scripting.executeScript has
// been observed to resolve with result: undefined (rather than rejecting
// the outer call) when the injected function's returned promise rejects,
// which silently swallows the real error message. Returning a plain
// { ok, ... } object either way sidesteps that ambiguity entirely.
function revoicerPageScript(paragraphText, settings) {
  function setEditableText(el, value) {
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand("selectAll", false, null);
    document.execCommand("insertText", false, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function getResultUrl() {
    const el = document.querySelector(settings.resultSelector);
    if (!el) return null;
    return el.getAttribute(settings.resultMode === "download-href" ? "href" : "src") || null;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  return (async () => {
    try {
      const beforeUrl = getResultUrl();

      const input = document.querySelector(settings.textInputSelector);
      if (!input) {
        return { ok: false, error: `Revoicer text input not found (selector: "${settings.textInputSelector}")` };
      }
      setEditableText(input, paragraphText);

      // Quill (Revoicer's rich-text editor) reconciles its internal text
      // model from the DOM asynchronously via a MutationObserver — clicking
      // Generate immediately after typing can race ahead of that, so
      // Revoicer's own "did you enter any text?" check sees stale (empty)
      // state even though the DOM already shows the text. Give it a beat,
      // then verify the DOM actually reflects what we typed before
      // proceeding — failing here immediately is much more useful than
      // clicking anyway and only discovering the problem after a timeout.
      await sleep(300);
      const enteredText = (input.innerText || input.textContent || "").trim();
      if (!enteredText) {
        return { ok: false, error: "Revoicer's text field is still empty after typing into it — selector or timing issue." };
      }

      const generateButton = document.querySelector(settings.generateButtonSelector);
      if (!generateButton) {
        return {
          ok: false,
          error: `Revoicer generate button not found (selector: "${settings.generateButtonSelector}")`,
        };
      }
      generateButton.click();

      const deadline = Date.now() + settings.timeoutMs;
      while (Date.now() < deadline) {
        const url = getResultUrl();
        if (url && url !== beforeUrl) {
          return { ok: true, audioUrl: url };
        }
        await sleep(750);
      }
      return { ok: false, error: "Timed out waiting for Revoicer to finish generating this clip." };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  })();
}

function base64FromArrayBuffer(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Fetches the generated clip's bytes from wherever Revoicer actually hosts
 * them (often a different origin than Revoicer itself, e.g. an S3 bucket
 * not configured for cross-origin reads). Doing this fetch from the
 * background — rather than inside the injected page script — matters: with
 * a granted host permission for that origin, an extension's own fetch calls
 * bypass CORS entirely, whereas a page-context fetch() is bound by the
 * target server's CORS policy same as any other page's JS.
 * @param {string} audioUrl
 */
async function fetchAudioAsBase64(audioUrl) {
  const response = await fetch(audioUrl);
  if (!response.ok) {
    throw new Error(`Could not fetch the generated clip: HTTP ${response.status}`);
  }
  const buffer = await response.arrayBuffer();
  return base64FromArrayBuffer(buffer);
}

/**
 * Runs one paragraph through Revoicer in the given tab and returns base64
 * MP3 bytes, ready for upload.js's uploadClip.
 * @param {number} tabId - Tab the user has Revoicer open in (see popup's
 *   "Use this tab" action).
 * @param {string} paragraphText
 */
export async function generateClipViaRevoicer(tabId, paragraphText) {
  const settings = await getRevoicerSettings();
  if (!settings.origin) {
    throw new Error("Revoicer origin isn't configured yet — set it on the extension's options page.");
  }

  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: revoicerPageScript,
    args: [paragraphText, settings],
  });

  if (!result) {
    throw new Error("Revoicer automation returned no result — the injected script may have been interrupted.");
  }
  if (!result.ok) {
    throw new Error(result.error || "Revoicer automation failed for an unknown reason.");
  }

  try {
    return await fetchAudioAsBase64(result.audioUrl);
  } catch (err) {
    throw new Error(
      `Generated clip at ${result.audioUrl} but couldn't fetch its bytes (${err.message}) — check the ` +
        "audio host origin permission on the extension's options page.",
    );
  }
}
