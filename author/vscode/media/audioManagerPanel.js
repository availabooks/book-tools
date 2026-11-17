import van from "./van.js";
import { Icon } from "./icons.js";

const vscode = acquireVsCodeApi();
const {
  audio, button, div, h2, header, input, label, option, p, section, select, span, table, tbody, td, th, thead, tr,
} = van.tags;

/** Set once from the extension's "init" message. */
let chapters = [];
let siteLabel = "";
/** The site the clips are read from, e.g. "https://draft-x.book-y.pages.dev". */
let siteHost = "";

const currentHref = van.state("");
const loading = van.state(true);
const busy = van.state(false);
const errorText = van.state("");
const noManifest = van.state(false);
/** The chapter's clips as sent by the extension: { id, text, role, exists, url }. */
const items = van.state([]);
const audioSlug = van.state("");
/** Cache-buster for the players — bumped on every re-list. */
const stamp = van.state(0);
/** Ids of checked rows; replaced (not mutated) so van re-renders. */
const selected = van.state(new Set());
/** Clip number just jumped to (briefly highlighted), or 0. */
const jumped = van.state(0);
/**
 * Where the book's audio is served from, as sent by the extension: { host,
 * text, audioSlug, liveCount, r2Count, missingFromR2, missingEverywhere } or
 * { error }; null while it's being read.
 */
const hosting = van.state(null);

const SNIPPET_LENGTH = 140;

function selectOnly(predicate) {
  selected.val = new Set(items.val.filter(predicate).map((item) => item.id));
}

function toggle(id, checked) {
  const next = new Set(selected.val);
  if (checked) {
    next.add(id);
  } else {
    next.delete(id);
  }
  selected.val = next;
}

function loadChapter(href) {
  currentHref.val = href;
  vscode.postMessage({ type: "loadChapter", href });
}

function act(type) {
  errorText.val = "";
  vscode.postMessage({ type, href: currentHref.val, audioSlug: audioSlug.val, ids: [...selected.val] });
}

function snippet(text) {
  if (!text) {
    return "(no text on the page)";
  }
  return text.length > SNIPPET_LENGTH ? `${text.slice(0, SNIPPET_LENGTH)}…` : text;
}

/**
 * Scrolls clip number n (1-based, the same "n of N" the book's narration
 * player shows) into view and briefly highlights it.
 * @param {number} n
 */
function jumpTo(n) {
  const row = document.getElementById(`clip-${n}`);
  if (!row) {
    return;
  }
  row.scrollIntoView({ block: "center", behavior: "smooth" });
  jumped.val = n;
  clearTimeout(jumpTo.timer);
  jumpTo.timer = setTimeout(() => {
    jumped.val = 0;
  }, 2000);
}

/**
 * @param {object} item
 * @param {number} index - Position in the manifest, which is the order the
 *   book's narration player counts clips in.
 */
function ClipRow(item, index) {
  const number = index + 1;
  return tr(
    {
      id: `clip-${number}`,
      class: () => [selected.val.has(item.id) ? "selected" : "", jumped.val === number ? "jumped" : ""].join(" ").trim(),
    },
    td({ class: "number" }, number),
    td(
      input({
        type: "checkbox",
        "aria-label": `Select ${item.id}`,
        checked: () => selected.val.has(item.id),
        onchange: (e) => toggle(item.id, e.target.checked),
      }),
    ),
    td(
      { class: "status" },
      item.exists
        ? span({ class: "badge has-audio", title: "Clip uploaded" }, "✓")
        : span({ class: "badge missing", title: "No clip yet" }, "—"),
    ),
    td({ class: "role" }, item.role),
    td({ class: "text", title: item.text }, snippet(item.text), div({ class: "clip-id" }, item.id)),
    td(
      { class: "player" },
      item.exists ? audio({ controls: true, preload: "none", src: `${item.url}?v=${stamp.val}` }) : "",
    ),
  );
}

function ClipTable() {
  return () => {
    if (loading.val) {
      return p({ class: "hint" }, "Loading clips…");
    }
    if (noManifest.val) {
      // config.json already has audioEnabled (the command checks first), so
      // this almost always means the deployed copy predates it.
      return p(
        { class: "hint" },
        siteLabel === "staged"
          ? `This chapter on the staged preview (${siteHost}) has no audio ids: that preview was built before audio was turned on, or before this chapter was added. Stage the preview again (Preview ▸ Stage Preview Online), or run Manage Chapter Audio again and choose Published.`
          : `This published chapter has no audio ids: it was published before audio was turned on. Publish the book again, then refresh.`,
      );
    }
    if (items.val.length === 0) {
      return p({ class: "hint" }, "No narratable elements on this page.");
    }
    return table(
      { class: "clips" },
      thead(tr(th({ title: "Clip number, as shown in the book's narration player" }, "#"), th(""), th("Audio"), th("Role"), th("Text"), th("Play"))),
      tbody(items.val.map(ClipRow)),
    );
  };
}

function Summary() {
  return () => {
    const total = items.val.length;
    const withAudio = items.val.filter((item) => item.exists).length;
    return span({ class: "summary" }, loading.val ? "" : `${withAudio} of ${total} have audio · ${selected.val.size} selected`);
  };
}

function hostingAction(type) {
  errorText.val = "";
  vscode.postMessage({ type, href: currentHref.val });
}

/**
 * Where readers load this book's clips from, with the one or two changes
 * that make sense from there (see tools/author/core/audioHost.js):
 * R2 → Pages; Pages with an R2 copy → R2 again, or remove the R2 copy;
 * Pages with no R2 copy → restore it.
 */
function HostingCard() {
  return () => {
    const status = hosting.val;
    const disabled = () => busy.val || hosting.val === null;
    const actionButton = (type, icon, text, extraClass = "secondary") =>
      button({ type: "button", class: extraClass, disabled, onclick: () => hostingAction(type) }, Icon(icon), text);
    let body;
    if (status === null) {
      body = [p({ class: "hint" }, "Checking where this book's audio is served from…")];
    } else if (status.error) {
      body = [p({ class: "hint" }, `Couldn't check where this book's audio is served from: ${status.error}`)];
    } else {
      const actions = [];
      if (status.host === "r2") {
        actions.push(actionButton("servePages", "upload", "Serve audio from Pages…"));
      } else {
        if (status.r2Count > 0) {
          actions.push(actionButton("serveR2", "refresh-cw", "Serve from R2 again…"));
          actions.push(actionButton("removeR2", "x", "Remove R2 copy…", "secondary danger"));
        }
        if (status.missingFromR2 > status.missingEverywhere) {
          actions.push(actionButton("restoreR2", "download", "Restore R2 copy…"));
        }
      }
      const notes = [];
      if (status.host === "r2" && status.missingEverywhere > 0) {
        notes.push(`${status.missingEverywhere} clip(s) the published pages use aren't recorded yet; record them before serving from Pages.`);
      }
      if (status.host === "pages") {
        notes.push(
          status.r2Count > 0
            ? "Narration is still recorded and edited in R2; changes reach readers at the next publish."
            : "R2 has no copy, so clips listed below show as missing. Restore the R2 copy before recording or serving from R2.",
        );
      }
      body = [
        p({ class: "hosting-status" }, status.text),
        ...notes.map((note) => p({ class: "hint" }, note)),
        div({ class: "clip-actions" }, ...actions),
      ];
    }
    return section(
      { class: "card hosting" },
      div(
        { class: "toolbar" },
        span({ class: "summary" }, "Where readers load audio from (published site)"),
        button(
          { type: "button", class: "outline", disabled, onclick: () => vscode.postMessage({ type: "refreshHosting" }) },
          Icon("refresh-cw"),
          "Check",
        ),
      ),
      ...body,
    );
  };
}

function App() {
  return div(
    { class: "app" },
    header(
      { class: "top" },
      h2(Icon("list"), `Chapter Audio (${siteLabel})`),
      div(
        { class: "top-actions" },
        select(
          {
            "aria-label": "Chapter",
            value: currentHref,
            disabled: busy,
            onchange: (e) => loadChapter(e.target.value),
          },
          chapters.map((chapter) =>
            option({ value: chapter.href, selected: chapter.href === currentHref.val }, `${chapter.label}: ${chapter.title}`),
          ),
        ),
        button(
          { type: "button", class: "secondary", disabled: () => busy.val || loading.val, onclick: () => loadChapter(currentHref.val) },
          Icon("refresh-cw"),
          "Refresh",
        ),
        button(
          { type: "button", class: "secondary", onclick: () => vscode.postMessage({ type: "openInBrowser", href: currentHref.val }) },
          Icon("external-link"),
          "Open",
        ),
      ),
    ),
    p({ class: "error", hidden: () => !errorText.val }, errorText),
    HostingCard(),
    section(
      { class: "card" },
      div(
        { class: "toolbar" },
        div(
          { class: "select-actions" },
          span("Select:"),
          button({ type: "button", class: "outline", onclick: () => selectOnly(() => true) }, "All"),
          button({ type: "button", class: "outline", onclick: () => selectOnly(() => false) }, "None"),
          button({ type: "button", class: "outline", onclick: () => selectOnly((item) => !item.exists && item.text) }, "Missing"),
          Summary(),
        ),
        label(
          { class: "jump" },
          "Go to #",
          input({
            type: "number",
            min: 1,
            "aria-label": "Go to clip number",
            title: "The clip number shown in the book's narration player (\"n of N\")",
            disabled: loading,
            onkeydown: (e) => {
              if (e.key === "Enter") {
                jumpTo(Number(e.target.value));
              }
            },
            onchange: (e) => jumpTo(Number(e.target.value)),
          }),
        ),
        div(
          { class: "clip-actions" },
          button(
            { type: "button", disabled: () => busy.val || loading.val || selected.val.size === 0, onclick: () => act("regenerate") },
            Icon("refresh-cw"),
            () => (busy.val ? "Working…" : "Regenerate selected"),
          ),
          button(
            {
              type: "button",
              class: "secondary danger",
              disabled: () => busy.val || loading.val || ![...selected.val].some((id) => items.val.some((item) => item.id === id && item.exists)),
              onclick: () => act("delete"),
            },
            Icon("x"),
            "Delete selected",
          ),
        ),
      ),
      ClipTable(),
    ),
  );
}

let mounted = false;

window.addEventListener("message", (event) => {
  const message = event.data;
  switch (message.type) {
    case "init":
      chapters = message.chapters;
      siteLabel = message.siteLabel;
      siteHost = String(message.baseUrl || "").replace(/^https?:\/\//, "");
      currentHref.val = message.href;
      if (!mounted) {
        mounted = true;
        van.add(document.body, App());
      }
      break;
    case "selectChapter":
      if (message.href !== currentHref.val) {
        loadChapter(message.href);
      }
      break;
    case "loading":
      loading.val = true;
      break;
    case "clips":
      if (message.href !== currentHref.val) {
        break;
      }
      items.val = message.items;
      audioSlug.val = message.audioSlug || "";
      noManifest.val = message.noManifest;
      stamp.val = message.stamp;
      // Keep only selections that still exist after a re-list.
      selected.val = new Set([...selected.val].filter((id) => message.items.some((item) => item.id === id)));
      loading.val = false;
      break;
    case "busy":
      busy.val = message.busy;
      break;
    case "hostingLoading":
      hosting.val = null;
      break;
    case "hosting":
      hosting.val = message.status;
      break;
    case "error":
      errorText.val = message.text;
      loading.val = false;
      break;
    default:
      break;
  }
});

vscode.postMessage({ type: "ready" });
