import van from "./van.js";
import { Icon } from "./icons.js";

const { div, button } = van.tags;

/**
 * Toolbar button that runs a document.execCommand without stealing focus
 * from the editable content (so the current selection survives the click).
 * @param {string} icon - Icon name.
 * @param {string} title - Tooltip / aria-label.
 * @param {(event: MouseEvent) => void} onmousedown - Handler, called on mousedown.
 */
function toolbarButton(icon, title, onmousedown) {
  return button(
    { type: "button", class: "rich-btn", title, "aria-label": title, onmousedown },
    Icon(icon),
  );
}

/**
 * Minimal contenteditable rich-text editor: bold/italic/underline, bulleted
 * and numbered lists, and links. Binds one-way (content -> onChange) rather
 * than re-rendering .innerHTML from state, so typing never fights the caret.
 * @param {string} initialHtml - Starting HTML content.
 * @param {(html: string) => void} onChange - Called with the editor's current HTML after every edit.
 * @param {string} [placeholder] - Hint shown when the editor is empty.
 */
export function RichTextEditor(initialHtml, onChange, placeholder) {
  const content = div({
    class: "rich-content",
    contenteditable: "true",
    "data-placeholder": placeholder || "",
    oninput: (event) => onChange(event.currentTarget.innerHTML),
  });
  content.innerHTML = initialHtml || "";

  /**
   * @param {string} name - execCommand name, e.g. "bold".
   * @param {string} [value] - execCommand value argument.
   */
  function cmd(name, value) {
    return (event) => {
      event.preventDefault();
      document.execCommand(name, false, value);
      content.focus();
      onChange(content.innerHTML);
    };
  }

  function insertLink(event) {
    event.preventDefault();
    const url = window.prompt("Link URL:");
    if (url) {
      document.execCommand("createLink", false, url);
    }
    content.focus();
    onChange(content.innerHTML);
  }

  return div(
    { class: "rich-editor" },
    div(
      { class: "rich-toolbar" },
      toolbarButton("bold", "Bold", cmd("bold")),
      toolbarButton("italic", "Italic", cmd("italic")),
      toolbarButton("underline", "Underline", cmd("underline")),
      toolbarButton("list", "Bulleted list", cmd("insertUnorderedList")),
      toolbarButton("list-ordered", "Numbered list", cmd("insertOrderedList")),
      toolbarButton("link", "Insert link", insertLink),
    ),
    content,
  );
}
