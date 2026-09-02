import van from "./van.js";

const { div } = van.tags;

// Loaded as a plain (non-module) <script> before this module script in
// assessmentEditor.js's getEditorHtml, so window.Quill is already defined
// by the time this runs.
const Quill = window.Quill;

const TOOLBAR_OPTIONS = [
  ["bold", "italic", "underline"],
  [{ list: "ordered" }, { list: "bullet" }],
  ["link"],
  ["clean"],
];

/**
 * Rich-text editor backed by Quill (quilljs.com), vendored locally as
 * media/quill.js + media/quill.snow.css — replaces an earlier hand-rolled
 * contenteditable + document.execCommand editor, whose execCommand calls
 * are deprecated and had stopped working reliably. Binds one-way (content
 * -> onChange) rather than re-rendering from state, same tradeoff as before
 * (typing never fights the caret).
 * @param {string} initialHtml - Starting HTML content.
 * @param {(html: string) => void} onChange - Called with the editor's current HTML after every edit.
 * @param {string} [placeholder] - Hint shown when the editor is empty.
 */
export function RichTextEditor(initialHtml, onChange, placeholder) {
  const mount = div();
  const wrapper = div({ class: "rich-editor" }, mount);

  const quill = new Quill(mount, {
    theme: "snow",
    placeholder: placeholder || "",
    modules: { toolbar: TOOLBAR_OPTIONS },
  });

  if (initialHtml) {
    quill.clipboard.dangerouslyPasteHTML(initialHtml);
  }

  quill.on("text-change", () => onChange(quill.root.innerHTML));

  return wrapper;
}
