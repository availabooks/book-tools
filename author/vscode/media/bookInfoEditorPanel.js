import van from "./van.js";
import { Icon } from "./icons.js";

const vscode = acquireVsCodeApi();
const {
  a, button, details, div, h2, header, input, label, option, p, section, select, span, strong, summary, textarea,
} = van.tags;

const saveMessage = van.state("");
const saveError = van.state("");

/** The whole config.json object. Mutated directly by field handlers; read
 * wholesale (via toPayload()) at Save time — deliberately not van-reactive,
 * same tradeoff as the assignment editor's formData. */
let formData = null;

/** Working copy of formData.versions as an ordered array of
 * { name, chapters }, easier to edit (and re-key by typing a new name)
 * than a live object — converted back to config.json's object shape only
 * in toPayload(). */
let versionEntries = [];

/** config.json's heroImage (a file name in the book's images/ folder) and a
 * webview URL to preview it — set from the extension's "init" and
 * "heroImagePicked" messages, since only the extension can open a file
 * picker or turn a path into a URL the webview may load. */
const heroImageName = van.state("");
const heroImageUri = van.state("");

/** config.json's audioEnabled and narration voices — van-reactive so the
 * voice rows show and hide with the checkbox, and update when the extension
 * answers "pickNarrationVoices" with "narrationVoicesPicked". */
const audioEnabled = van.state(false);
const headingVoice = van.state("");
const bodyVoice = van.state("");
/** Where readers load the book's clips from, from the app: "r2", "pages",
 * null when it couldn't be read, or "" until the extension says. */
const audioHost = van.state("");

// edge-tts speaking rates offered in the dropdown; a book's own other value
// is kept and listed too.
const NARRATION_RATES = ["-20%", "-10%", "+0%", "+10%", "+20%"];

/**
 * Plain single-line text field, uncontrolled (initial value only) so typing
 * never re-renders.
 * @param {string} labelText
 * @param {string} value - Initial value.
 * @param {(value: string) => void} onInput
 * @param {{ readonly?: boolean, hint?: string }} [opts]
 */
function textField(labelText, value, onInput, opts = {}) {
  const props = { type: "text", value: value || "", oninput: (e) => onInput(e.target.value) };
  if (opts.readonly) {
    props.readonly = true;
    props.disabled = true;
    delete props.oninput;
  }
  return label(
    { class: "field" },
    span({ class: "field-label" }, labelText),
    input(props),
    opts.hint ? p({ class: "field-hint" }, opts.hint) : undefined,
  );
}

/**
 * Single-select dropdown field, matching textField's label/hint layout.
 * @param {string} labelText
 * @param {string} value - Initial selected value.
 * @param {{ value: string, text: string }[]} choices
 * @param {(value: string) => void} onChange
 * @param {{ hint?: string }} [opts]
 */
function selectField(labelText, value, choices, onChange, opts = {}) {
  return label(
    { class: "field" },
    span({ class: "field-label" }, labelText),
    select(
      { value: value || choices[0].value, onchange: (e) => onChange(e.target.value) },
      ...choices.map((choice) => option({ value: choice.value, selected: choice.value === value }, choice.text)),
    ),
    opts.hint ? p({ class: "field-hint" }, opts.hint) : undefined,
  );
}

/**
 * Multi-line counterpart of textField — uncontrolled the same way.
 * @param {string} labelText
 * @param {string} value - Initial value.
 * @param {(value: string) => void} onInput
 * @param {{ hint?: string }} [opts]
 */
function textAreaField(labelText, value, onInput, opts = {}) {
  return label(
    { class: "field" },
    span({ class: "field-label" }, labelText),
    textarea({ rows: 3, oninput: (e) => onInput(e.target.value) }, value || ""),
    opts.hint ? p({ class: "field-hint" }, opts.hint) : undefined,
  );
}

/**
 * Table-of-contents background picker: a small mock of the TOC page with
 * the same pale wash css.css's .book-hero applies (see bookInfoEditor.css),
 * so the author can judge readability before publishing.
 */
function HeroImageField() {
  return div(
    { class: "field" },
    span({ class: "field-label" }, "Table of Contents Background"),
    div(
      { class: "hero-preview", hidden: () => !heroImageUri.val, style: () => `--hero: url("${heroImageUri.val}")` },
      div({ class: "hero-preview-title" }, formData.title || "Book title"),
      div({ class: "hero-preview-lines" }, span(), span(), span(), span()),
    ),
    p(
      { class: "field-hint", hidden: () => !heroImageName.val || Boolean(heroImageUri.val) },
      () => `images/${heroImageName.val} is missing from this book's images folder.`,
    ),
    div(
      { class: "hero-actions" },
      button(
        { type: "button", class: "secondary", onclick: () => vscode.postMessage({ type: "pickHeroImage" }) },
        Icon("upload"),
        () => (heroImageName.val ? "Replace Image…" : "Choose Image…"),
      ),
      button(
        {
          type: "button",
          class: "secondary",
          hidden: () => !heroImageName.val,
          onclick: () => {
            delete formData.heroImage;
            heroImageName.val = "";
            heroImageUri.val = "";
          },
        },
        Icon("x"),
        "Remove",
      ),
      span({ class: "hero-file" }, () => (heroImageName.val ? `images/${heroImageName.val}` : "")),
    ),
    p(
      { class: "field-hint" },
      "Fills the background of the book's table of contents, washed pale so the chapter list stays readable. A wide landscape image works best. Images from outside the book are copied into its images folder as hero.jpg (or .png/.webp). Click Save to keep the change.",
    ),
  );
}

/**
 * An edge-tts voice name without its locale prefix and "Neural" suffix
 * (en-US-AriaNeural → Aria), the way the voice picker labels it.
 * @param {string} name
 */
function voiceLabel(name) {
  return name.replace(/^[a-z]{2,3}-[A-Z]{2}-/, "").replace(/(Multilingual)?Neural$/, "");
}

/**
 * The "Audio Narration" card: the audioEnabled switch, plus the book's two
 * narration voices and speaking rate (config.json's "narration" block) used
 * by Generate Chapter Audio.
 */
function AudioSection() {
  const narration = formData.narration || {};
  const rate = narration.rate || "+0%";
  const rates = NARRATION_RATES.includes(rate) ? NARRATION_RATES : [...NARRATION_RATES, rate];
  const voiceText = (voice) => (voice ? `${voiceLabel(voice)} (${voice})` : "Not chosen yet");

  return section(
    { class: "card" },
    h2("Audio Narration"),
    label(
      { class: "inline" },
      input({
        type: "checkbox",
        checked: audioEnabled.val,
        onchange: (e) => { audioEnabled.val = e.target.checked; },
      }),
      "Enable audio narration",
    ),
    p(
      { class: "field-hint" },
      "Gives every narratable paragraph a stable audio id and adds the audio player to chapter pages. It takes effect the next time you stage or publish the book, and Generate Chapter Audio works only on a site staged or published with it on.",
    ),
    div(
      { hidden: () => !audioEnabled.val },
      div(
        { class: "field" },
        span({ class: "field-label" }, "Served from"),
        p(() => {
          if (audioHost.val === "") return "Checking…";
          if (audioHost.val === null) return "Couldn't check (offline?).";
          return audioHost.val === "pages" ? "The book's own Pages site" : "R2 (the AvailaBooks app)";
        }),
        p({ class: "field-hint" }, "Change this in Manage Chapter Audio. It's saved with the app, not in config.json, so every author's publish uses it."),
      ),
      div(
        { class: "field" },
        span({ class: "field-label" }, "Voices"),
        p(() => `Headings, callouts and learning objectives: ${voiceText(headingVoice.val)}`),
        p(() => `Body text: ${voiceText(bodyVoice.val)}`),
        button(
          {
            type: "button",
            class: "secondary",
            onclick: () => vscode.postMessage({
              type: "pickNarrationVoices",
              current: { headingVoice: headingVoice.val, bodyVoice: bodyVoice.val },
            }),
          },
          Icon("pencil"),
          () => (headingVoice.val && bodyVoice.val ? "Change Voices…" : "Choose Voices…"),
        ),
        p(
          { class: "field-hint" },
          "The edge-tts voices every chapter is narrated with. Changing them doesn't re-voice clips you already made: choose \"Regenerate every paragraph\" in Generate Chapter Audio for that. Click Save to keep the change.",
        ),
        p(
          { class: "field-hint" },
          "Want to hear the voices before choosing? You can sample them at ",
          // VS Code opens https links clicked in a webview in the browser.
          a({ href: "https://edge-tts.com/" }, "edge-tts.com"),
          ".",
        ),
      ),
      selectField(
        "Speaking Rate",
        rate,
        rates.map((value) => ({ value, text: value === "+0%" ? "Normal (+0%)" : value })),
        (v) => { formData.narration = { ...(formData.narration || {}), rate: v }; },
        { hint: "How much faster or slower than normal the voices speak." },
      ),
    ),
  );
}

/**
 * The "Reader Tools" card: optional buttons added to every chapter page.
 */
function ReaderToolsSection() {
  return section(
    { class: "card" },
    h2("Reader Tools"),
    label(
      { class: "inline" },
      input({
        type: "checkbox",
        checked: Boolean(formData.comprehensionPromptEnabled),
        onchange: (e) => { formData.comprehensionPromptEnabled = e.target.checked; },
      }),
      "Show the \"Comprehension Prompt\" button",
    ),
    p(
      { class: "field-hint" },
      "Adds a button at the end of every chapter that copies a prompt, including the chapter's text, for students to paste into their own AI assistant so it quizzes them on the chapter. It takes effect the next time you stage or publish the book. Click Save to keep the change.",
    ),
  );
}

/**
 * @param {string[]} arr
 * @param {number} index
 * @param {-1 | 1} delta
 */
function moveItem(arr, index, delta) {
  const target = index + delta;
  if (target < 0 || target >= arr.length) {
    return;
  }
  const [item] = arr.splice(index, 1);
  arr.splice(target, 0, item);
}

/**
 * Repeatable list of plain text values (e.g. authors, tool ids).
 * @param {string[]} items - Mutated in place.
 * @param {string} placeholder
 */
function StringList(items, placeholder) {
  const container = div({ class: "string-list" });

  function render() {
    container.replaceChildren(
      ...items.map((value, i) =>
        div(
          { class: "string-item" },
          input({
            type: "text",
            value: value || "",
            placeholder,
            oninput: (e) => { items[i] = e.target.value; },
          }),
          button(
            {
              type: "button",
              class: "secondary icon-btn",
              title: "Remove",
              onclick: () => { items.splice(i, 1); render(); },
            },
            Icon("trash-2"),
          ),
        ),
      ),
      button(
        { type: "button", class: "secondary", onclick: () => { items.push(""); render(); } },
        Icon("plus"),
        "Add",
      ),
    );
  }

  render();
  return container;
}

/**
 * @param {number} n
 */
function chapterCountText(n) {
  return `${n} chapter${n === 1 ? "" : "s"}`;
}

/**
 * One editable chapter row (id / title / filename) within a version.
 * @param {{ id: string, title: string, filename: string }} chapter
 * @param {number} index
 * @param {object[]} chapters - Owning array, mutated in place.
 * @param {() => void} rerender - Re-renders the owning chapter list.
 */
function ChapterRow(chapter, index, chapters, rerender) {
  return div(
    { class: "chapter-row" },
    input({
      type: "text",
      class: "chapter-id",
      placeholder: "id",
      value: chapter.id || "",
      oninput: (e) => { chapter.id = e.target.value; },
    }),
    input({
      type: "text",
      class: "chapter-title",
      placeholder: "title",
      value: chapter.title || "",
      oninput: (e) => { chapter.title = e.target.value; },
    }),
    input({
      type: "text",
      class: "chapter-filename",
      placeholder: "filename, e.g. 1.html",
      value: chapter.filename || "",
      oninput: (e) => { chapter.filename = e.target.value; },
    }),
    div(
      { class: "row-actions" },
      button(
        { type: "button", class: "secondary icon-btn", title: "Move up", disabled: index === 0, onclick: () => { moveItem(chapters, index, -1); rerender(); } },
        Icon("chevron-up"),
      ),
      button(
        {
          type: "button",
          class: "secondary icon-btn",
          title: "Move down",
          disabled: index === chapters.length - 1,
          onclick: () => { moveItem(chapters, index, 1); rerender(); },
        },
        Icon("chevron-down"),
      ),
      button(
        { type: "button", class: "secondary icon-btn", title: "Remove chapter", onclick: () => { chapters.splice(index, 1); rerender(); } },
        Icon("trash-2"),
      ),
    ),
  );
}

/**
 * One collapsible version editor: its name plus a reorderable chapter list.
 * @param {{ name: string, chapters: object[] }} entry
 * @param {number} index
 * @param {object[]} entries - Owning versionEntries array, mutated in place.
 * @param {() => void} rerenderVersions - Re-renders the whole versions list.
 */
function VersionItem(entry, index, entries, rerenderVersions) {
  const badge = span({ class: "task-points-badge" }, chapterCountText(entry.chapters.length));
  const nameLabel = strong(entry.name || "(untitled version)");
  const chaptersEl = div({ class: "chapters-list" });

  function updateBadge() {
    badge.textContent = chapterCountText(entry.chapters.length);
  }

  function renderChapters() {
    chaptersEl.replaceChildren(...entry.chapters.map((chapter, i) => ChapterRow(chapter, i, entry.chapters, renderChapters)));
    updateBadge();
  }
  renderChapters();

  return details(
    { class: "task-item version-item" },
    summary(
      { class: "task-header" },
      span({ class: "task-summary-line" }, nameLabel, badge),
      div(
        { class: "row-actions", onclick: (e) => e.stopPropagation() },
        button(
          { type: "button", class: "secondary icon-btn", title: "Move up", disabled: index === 0, onclick: () => { moveItem(entries, index, -1); rerenderVersions(); } },
          Icon("chevron-up"),
        ),
        button(
          {
            type: "button",
            class: "secondary icon-btn",
            title: "Move down",
            disabled: index === entries.length - 1,
            onclick: () => { moveItem(entries, index, 1); rerenderVersions(); },
          },
          Icon("chevron-down"),
        ),
        button(
          { type: "button", class: "secondary icon-btn", title: "Remove version", onclick: () => { entries.splice(index, 1); rerenderVersions(); } },
          Icon("trash-2"),
        ),
      ),
    ),
    div(
      { class: "task-body" },
      label(
        { class: "field" },
        span({ class: "field-label" }, "Version name"),
        input({
          type: "text",
          value: entry.name || "",
          placeholder: "e.g. alpha",
          oninput: (e) => { entry.name = e.target.value; nameLabel.textContent = entry.name || "(untitled version)"; },
        }),
        p({ class: "field-hint" }, "Used in the version picker and in preview/publish URLs."),
      ),
      label({ class: "field" }, span({ class: "field-label" }, "Chapters"), chaptersEl),
      button(
        {
          type: "button",
          class: "secondary",
          onclick: () => { entry.chapters.push({ id: "", title: "", filename: "" }); renderChapters(); },
        },
        Icon("plus"),
        "Add Chapter",
      ),
    ),
  );
}

/**
 * The "Versions" card: every version (collapsible, reorderable) plus an
 * "Add Version" button. Empty is a valid, common state — the book then
 * builds/publishes as a single flat edition.
 */
function VersionsSection() {
  const listEl = div({ class: "task-list version-list" });

  function render() {
    if (versionEntries.length === 0) {
      listEl.replaceChildren(p({ class: "field-hint" }, "No versions defined — this book builds and publishes as a single edition."));
      return;
    }
    listEl.replaceChildren(...versionEntries.map((entry, i) => VersionItem(entry, i, versionEntries, render)));
  }
  render();

  return section(
    { class: "card task-card" },
    div(
      { class: "card-head" },
      h2("Versions"),
      button(
        {
          type: "button",
          class: "secondary",
          onclick: () => { versionEntries.push({ name: "", chapters: [] }); render(); },
        },
        Icon("plus"),
        "Add Version",
      ),
    ),
    listEl,
  );
}

/**
 * Builds the config.json-shaped object to send back to the extension:
 * blank authors/tools/chapters are dropped, and versions/tools are omitted
 * entirely when empty (matching how a book with neither looks on disk).
 */
function toPayload() {
  const payload = { ...formData };

  payload.authors = formData.authors.map((a) => a.trim()).filter(Boolean);

  const tools = formData.tools.map((t) => t.trim()).filter(Boolean);
  if (tools.length > 0) {
    payload.tools = tools;
  } else {
    delete payload.tools;
  }

  const versions = {};
  for (const entry of versionEntries) {
    const name = (entry.name || "").trim();
    if (!name) {
      continue;
    }
    versions[name] = {
      chapters: entry.chapters
        .filter((c) => (c.id || c.title || c.filename))
        .map((c) => ({ id: c.id || "", title: c.title || "", filename: c.filename || "" })),
    };
  }
  if (Object.keys(versions).length > 0) {
    payload.versions = versions;
  } else {
    delete payload.versions;
  }

  // Catalog fields are optional — drop them when blank rather than saving
  // empty strings the landing page would have to treat as missing anyway.
  for (const key of ["subject", "description"]) {
    const value = (formData[key] || "").trim();
    if (value) {
      payload[key] = value;
    } else {
      delete payload[key];
    }
  }
  if (!formData.heroImage) {
    delete payload.heroImage;
  }

  // Left off when off, the way books without audio have always looked on
  // disk. The narration block is kept either way, so turning audio back on
  // doesn't lose the chosen voices.
  if (audioEnabled.val) {
    payload.audioEnabled = true;
  } else {
    delete payload.audioEnabled;
  }
  if (formData.comprehensionPromptEnabled) {
    payload.comprehensionPromptEnabled = true;
  } else {
    delete payload.comprehensionPromptEnabled;
  }
  const narration = { ...(formData.narration || {}) };
  if (headingVoice.val) {
    narration.headingVoice = headingVoice.val;
  }
  if (bodyVoice.val) {
    narration.bodyVoice = bodyVoice.val;
  }
  if (narration.headingVoice || narration.bodyVoice) {
    narration.rate = narration.rate || "+0%";
  }
  if (Object.keys(narration).length > 0) {
    payload.narration = narration;
  } else {
    delete payload.narration;
  }

  // The Pro Edition feature is retired — drop any leftover "pro" key on save
  // rather than leaving it editable nowhere but still lying around on disk.
  delete payload.pro;

  return payload;
}

function doSave() {
  saveMessage.val = "";
  saveError.val = "";
  vscode.postMessage({ type: "save", data: toPayload() });
}

/**
 * Full editor UI, built once formData has arrived from the extension.
 */
function App() {
  formData.authors = formData.authors || [];
  formData.tools = formData.tools || [];
  formData.system = formData.system === "stable" ? "stable" : "dev";
  versionEntries = Object.entries(formData.versions || {}).map(([name, v]) => ({
    name,
    chapters: ((v && v.chapters) || []).map((c) => ({ id: c.id || "", title: c.title || "", filename: c.filename || "" })),
  }));

  return div(
    { class: "app" },
    header(
      { class: "top" },
      h2(Icon("book-open"), `Book Info: ${formData.title || "(untitled)"}`),
      div(
        { class: "top-actions" },
        button({ type: "button", onclick: doSave }, Icon("file-down"), "Save"),
      ),
    ),
    p({ class: "save-message", hidden: () => !saveMessage.val }, saveMessage),
    p({ class: "error", hidden: () => !saveError.val }, saveError),
    section(
      { class: "card" },
      h2("Book"),
      textField("Title", formData.title, (v) => { formData.title = v; }),
      label({ class: "field" }, span({ class: "field-label" }, "Authors"), StringList(formData.authors, "Author name")),
      textField("Chapter Label", formData.chapterLabel, (v) => { formData.chapterLabel = v; }, { hint: "The word used before a chapter number, e.g. \"Chapter\"." }),
    ),
    section(
      { class: "card" },
      h2("Catalog & Cover"),
      textField("Subject", formData.subject, (v) => { formData.subject = v; }, { hint: "Groups this book on the availabooks.com catalog, e.g. \"Primary sources\". Use the exact same wording as other books in the group." }),
      textAreaField("Description", formData.description, (v) => { formData.description = v; }, { hint: "One or two sentences shown on this book's catalog card." }),
      HeroImageField(),
    ),
    AudioSection(),
    ReaderToolsSection(),
    section(
      { class: "card" },
      h2("Tools"),
      label({ class: "field" }, span({ class: "field-label" }, "Enabled tool ids"), StringList(formData.tools, "Tool id, e.g. ai-prompt")),
    ),
    section(
      { class: "card" },
      h2("Publishing"),
      textField("Book ID", formData.bookId, undefined, { readonly: true, hint: "Internal identifier — not editable here." }),
      textField("App Slug", formData.appSlug, (v) => { formData.appSlug = v; }, { hint: "Must match this book's slug at availabooks.com, or access/publish will break." }),
      textField("Pages Project Name", formData.pagesProjectName, (v) => { formData.pagesProjectName = v; }),
      textField("Cloudflare Account ID", formData.cloudflareAccountId, (v) => { formData.cloudflareAccountId = v; }),
      selectField(
        "System Files",
        formData.system === "stable" ? "stable" : "dev",
        [
          { value: "dev", text: "dev" },
          { value: "stable", text: "stable" },
        ],
        (v) => { formData.system = v; },
        { hint: "Which version of the shared system.js/css.css/module scripts (tools/system-files/) this book loads, in both preview and production." },
      ),
    ),
    VersionsSection(),
  );
}

let mounted = false;

function mountApp() {
  if (mounted) {
    return;
  }
  mounted = true;
  van.add(document.body, App());
}

window.addEventListener("message", (event) => {
  const message = event.data;
  switch (message.type) {
    case "init":
      formData = message.data;
      heroImageName.val = formData.heroImage || "";
      heroImageUri.val = message.heroImageUri || "";
      audioEnabled.val = Boolean(formData.audioEnabled);
      headingVoice.val = (formData.narration && formData.narration.headingVoice) || "";
      bodyVoice.val = (formData.narration && formData.narration.bodyVoice) || "";
      mountApp();
      break;
    case "audioHost":
      audioHost.val = message.host;
      break;
    case "narrationVoicesPicked":
      headingVoice.val = message.headingVoice;
      bodyVoice.val = message.bodyVoice;
      break;
    case "heroImagePicked":
      formData.heroImage = message.name;
      heroImageName.val = message.name;
      heroImageUri.val = message.uri;
      break;
    case "saved":
      saveMessage.val = message.text;
      break;
    case "saveError":
      saveError.val = message.text;
      break;
    default:
      break;
  }
});

vscode.postMessage({ type: "ready" });
