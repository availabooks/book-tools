import van from "./van.js";
import { Icon } from "./icons.js";
import { RichTextEditor } from "./richText.js";

const vscode = acquireVsCodeApi();
const {
  button, details, div, h2, header, input, label, p, pre, section, span, strong, summary, textarea,
} = van.tags;

const SCORE_VISIBILITY_ROLES = ["student", "professor"];

const baseName = van.state("");
const isNew = van.state(true);
const statusText = van.state("Idle");
const running = van.state(false);
const logText = van.state("");
const saveMessage = van.state("");
const saveError = van.state("");
const totalPoints = van.state(0);

/** The whole assessment object. Mutated directly by field handlers; read
 * wholesale at Save time. Deliberately not van-reactive — most of this form
 * (plain inputs, and especially the rich-text/task list) works better as
 * plain mutable state than fighting a reactive re-render on every keystroke. */
let formData = null;

const taskListEl = div({ class: "task-list" });

/**
 * Recomputes the running point total shown above the task list.
 */
function recomputeTotal() {
  totalPoints.val = formData.tasks.reduce((sum, t) => sum + (Number(t.points) || 0), 0);
}

/**
 * Plain single-line text field, uncontrolled (initial value only) so typing
 * never re-renders.
 * @param {string} labelText
 * @param {string} value - Initial value.
 * @param {(value: string) => void} onInput
 */
function textField(labelText, value, onInput) {
  return label(
    { class: "field" },
    span({ class: "field-label" }, labelText),
    input({ type: "text", value: value || "", oninput: (e) => onInput(e.target.value) }),
  );
}

/**
 * Plain number field, uncontrolled.
 * @param {string} labelText
 * @param {number} value
 * @param {(value: number) => void} onInput
 */
function numberField(labelText, value, onInput) {
  return label(
    { class: "field inline-field" },
    span({ class: "field-label" }, labelText),
    input({
      type: "number",
      value: value === undefined || value === null ? "" : value,
      min: 0,
      oninput: (e) => onInput(Number(e.target.value) || 0),
    }),
  );
}

/**
 * Monospace multi-line field for source code, uncontrolled.
 * @param {string} labelText
 * @param {string} value
 * @param {(value: string) => void} onInput
 * @param {number} [rows]
 */
function codeField(labelText, value, onInput, rows) {
  return label(
    { class: "field" },
    span({ class: "field-label" }, labelText),
    textarea({ class: "code-field", rows: rows || 3, oninput: (e) => onInput(e.target.value) }, value || ""),
  );
}

/**
 * Repeatable list of accepted-solution code boxes for one task.
 * @param {{ key: string[] }} task
 */
function KeyList(task) {
  const container = div({ class: "key-list" });

  function render() {
    container.replaceChildren(
      ...task.key.map((value, i) =>
        div(
          { class: "key-item" },
          textarea(
            { class: "code-field", rows: 2, oninput: (e) => { task.key[i] = e.target.value; } },
            value || "",
          ),
          button(
            {
              type: "button",
              class: "secondary icon-btn",
              title: "Remove this solution",
              onclick: () => { task.key.splice(i, 1); render(); },
            },
            Icon("trash-2"),
          ),
        ),
      ),
      button(
        { type: "button", class: "secondary", onclick: () => { task.key.push(""); render(); } },
        Icon("plus"),
        "Add accepted solution",
      ),
    );
  }

  render();
  return container;
}

/**
 * Plain-text preview of a task's rich-text prompt, for its collapsed header.
 * @param {string} html
 */
function textPreview(html) {
  const tmp = document.createElement("div");
  tmp.innerHTML = html || "";
  const plain = (tmp.textContent || "").replace(/\s+/g, " ").trim();
  return plain ? (plain.length > 70 ? `${plain.slice(0, 70)}…` : plain) : "(no text yet)";
}

/**
 * One collapsible task editor.
 * @param {object} task
 * @param {number} index
 */
function TaskItem(task, index) {
  const pointsBadge = span({ class: "task-points-badge" }, `${task.points || 0} pts`);

  const moveUp = button(
    { type: "button", class: "secondary icon-btn", title: "Move up", disabled: index === 0, onclick: () => moveTask(index, -1) },
    Icon("chevron-up"),
  );
  const moveDown = button(
    {
      type: "button",
      class: "secondary icon-btn",
      title: "Move down",
      disabled: index === formData.tasks.length - 1,
      onclick: () => moveTask(index, 1),
    },
    Icon("chevron-down"),
  );
  const removeButton = button(
    { type: "button", class: "secondary icon-btn", title: "Delete task", onclick: () => deleteTask(index) },
    Icon("trash-2"),
  );

  return details(
    { class: "task-item" },
    summary(
      { class: "task-header" },
      span({ class: "task-summary-line" }, strong(`${index + 1}. `), span(textPreview(task.text)), pointsBadge),
      div({ class: "row-actions", onclick: (e) => e.stopPropagation() }, moveUp, moveDown, removeButton),
    ),
    div(
      { class: "task-body" },
      label(
        { class: "field" },
        span({ class: "field-label" }, "Task text"),
        RichTextEditor(task.text, (html) => { task.text = html; }, "Task prompt shown to the student…"),
      ),
      codeField("Starting code", task.start, (v) => { task.start = v; }, 3),
      label({ class: "field" }, span({ class: "field-label" }, "Accepted solution(s)"), KeyList(task)),
      div(
        { class: "field-row" },
        numberField("Lines", task.lines, (v) => { task.lines = v; }),
        numberField("Points", task.points, (v) => {
          task.points = v;
          pointsBadge.textContent = `${v} pts`;
          recomputeTotal();
        }),
      ),
    ),
  );
}

/**
 * Rebuilds the whole task list from formData.tasks. Only called on
 * structural changes (add/delete/move) — never on a keystroke within a
 * task, so an in-progress edit elsewhere in the list is never disturbed.
 */
function renderTaskList() {
  taskListEl.replaceChildren(...formData.tasks.map((task, i) => TaskItem(task, i)));
}

/**
 * @param {number} index
 * @param {-1 | 1} delta
 */
function moveTask(index, delta) {
  const target = index + delta;
  if (target < 0 || target >= formData.tasks.length) {
    return;
  }
  const [item] = formData.tasks.splice(index, 1);
  formData.tasks.splice(target, 0, item);
  renderTaskList();
}

/**
 * @param {number} index
 */
function deleteTask(index) {
  formData.tasks.splice(index, 1);
  renderTaskList();
  recomputeTotal();
}

function addTask() {
  formData.tasks.push({ text: "", start: "", key: [""], lines: 5, points: 10 });
  renderTaskList();
  recomputeTotal();
}

function doSave() {
  saveMessage.val = "";
  saveError.val = "";
  vscode.postMessage({ type: "save", data: formData });
}

function doSavePublish() {
  saveMessage.val = "";
  saveError.val = "";
  logText.val = "";
  vscode.postMessage({ type: "savePublish", data: formData });
}

/**
 * Full editor UI, built once formData has arrived from the extension.
 */
function App() {
  const logEl = pre({ class: "log" }, logText);
  van.derive(() => {
    logText.val;
    queueMicrotask(() => { logEl.scrollTop = logEl.scrollHeight; });
  });

  const scoreCheckboxes = SCORE_VISIBILITY_ROLES.map((role) => {
    const checkbox = input({
      type: "checkbox",
      checked: formData.scoreVisibility.includes(role),
      onchange: (e) => {
        const set = new Set(formData.scoreVisibility);
        if (e.target.checked) {
          set.add(role);
        } else {
          set.delete(role);
        }
        formData.scoreVisibility = [...set];
      },
    });
    return label({ class: "inline" }, checkbox, `Visible to ${role}`);
  });

  renderTaskList();
  recomputeTotal();

  return div(
    { class: "app" },
    header(
      { class: "top" },
      h2(Icon("package"), () => (isNew.val ? "New Assignment" : `Assignment: ${baseName.val}`)),
      div(
        { class: "top-actions" },
        button({ type: "button", disabled: () => running.val, onclick: doSave }, Icon("file-down"), "Save"),
        button({ type: "button", disabled: () => running.val, onclick: doSavePublish }, Icon("upload"), "Save & Publish"),
      ),
    ),
    p({ class: "save-message", hidden: () => !saveMessage.val }, saveMessage),
    p({ class: "error", hidden: () => !saveError.val }, saveError),
    section(
      { class: "card" },
      h2("Assignment"),
      textField("Title", formData.title, (v) => { formData.title = v; }),
      label(
        { class: "field" },
        span({ class: "field-label" }, "Introduction"),
        RichTextEditor(formData.text, (html) => { formData.text = html; }, "Assignment introduction shown to the student…"),
      ),
      textField("Schema", formData.schema, (v) => { formData.schema = v; }),
      div({ class: "field-row" }, ...scoreCheckboxes),
    ),
    section(
      { class: "card task-card" },
      div(
        { class: "card-head" },
        h2("Tasks"),
        span({ class: "total-points" }, () => `Total: ${totalPoints.val} pts`),
        button({ type: "button", class: "secondary", onclick: addTask }, Icon("plus"), "Add task"),
      ),
      taskListEl,
    ),
    section(
      { class: "log-card", hidden: () => !running.val && !logText.val },
      div(
        { class: "card-head" },
        h2(Icon("terminal"), "Output"),
        span({ class: () => (running.val ? "status running" : "status") }, statusText),
      ),
      logEl,
    ),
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
      baseName.val = message.baseName;
      isNew.val = message.isNew;
      formData = message.data;
      mountApp();
      break;
    case "saved":
      saveMessage.val = message.text;
      break;
    case "saveError":
      saveError.val = message.text;
      break;
    case "log":
      logText.val += message.text;
      break;
    case "status":
      statusText.val = message.text;
      running.val = Boolean(message.running);
      break;
    default:
      break;
  }
});

vscode.postMessage({ type: "ready" });
