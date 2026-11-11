const vscode = require("vscode");
const { listVoices } = require("availabooks-author-core/narration");

/**
 * Asks for one edge-tts voice via QuickPick — English voices only, labelled
 * by gender and locale.
 * @param {{ name: string, gender: string, locale: string }[]} voices
 * @param {string} title
 * @param {string} [current] - Shown first and marked as the current choice.
 * @param {string} [otherVoice] - The book's other voice, marked so the two are easy to keep distinct.
 */
async function pickNarrationVoice(voices, title, current, otherVoice) {
  const english = voices.filter((voice) => voice.locale.startsWith("en-"));
  const items = english.map((voice) => ({
    label: voice.name.replace(/^[a-z]{2,3}-[A-Z]{2}-/, "").replace(/(Multilingual)?Neural$/, ""),
    description: `${voice.gender} · ${voice.locale}${voice.name === current ? " · current" : ""}${voice.name === otherVoice ? " · other voice" : ""}`,
    voice: voice.name,
  }));
  items.sort((a, b) => (b.voice === current) - (a.voice === current) || a.description.localeCompare(b.description));
  const choice = await vscode.window.showQuickPick(items, { title, matchOnDescription: true, ignoreFocusOut: true });
  return choice ? choice.voice : undefined;
}

/**
 * Asks for the book's two narration voices, without saving them — callers
 * decide where they go (config.json directly, or the Book Info editor's
 * unsaved form). Returns undefined if cancelled.
 * @param {{ headingVoice?: string, bodyVoice?: string }} current
 * @returns {Promise<{ headingVoice: string, bodyVoice: string } | undefined>}
 */
async function pickNarrationVoices(current) {
  const voices = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: "Loading edge-tts voices…" },
    () => listVoices(),
  );
  const headingVoice = await pickNarrationVoice(
    voices, "Voice for headings, callouts and learning objectives", current.headingVoice,
  );
  if (!headingVoice) {
    return undefined;
  }
  const bodyVoice = await pickNarrationVoice(voices, "Voice for body text", current.bodyVoice, headingVoice);
  if (!bodyVoice) {
    return undefined;
  }
  return { headingVoice, bodyVoice };
}

module.exports = {
  pickNarrationVoices,
};
