const { Node } = require("@tiptap/core");

/**
 * Parses a pandoc bracketed attribute list's inner content, e.g.
 * `.ai-conversation prompt="Write a SQL statement..."`. Unlike
 * @tiptap/core's own parseAttributes, this understands backslash-escaped
 * quotes inside a value (`\"`), which real chapter content relies on
 * heavily -- ai-conversation divs carry long prompt="..." strings that
 * themselves contain escaped quotes.
 * @param {string} str - Content between the div fence's `{` and `}`.
 */
function parsePandocAttrs(str) {
  const classes = [];
  const attrs = {};
  let i = 0;
  const n = str.length;
  const isSpace = (c) => c === " " || c === "\t";
  while (i < n) {
    while (i < n && isSpace(str[i])) i += 1;
    if (i >= n) break;
    if (str[i] === ".") {
      i += 1;
      const start = i;
      while (i < n && !isSpace(str[i])) i += 1;
      classes.push(str.slice(start, i));
      continue;
    }
    if (str[i] === "#") {
      i += 1;
      const start = i;
      while (i < n && !isSpace(str[i])) i += 1;
      attrs.id = str.slice(start, i);
      continue;
    }
    const keyStart = i;
    while (i < n && str[i] !== "=" && !isSpace(str[i])) i += 1;
    const key = str.slice(keyStart, i);
    if (str[i] === "=") {
      i += 1;
      if (str[i] === '"') {
        i += 1;
        let value = "";
        while (i < n && str[i] !== '"') {
          if (str[i] === "\\" && i + 1 < n) {
            value += str[i + 1];
            i += 2;
          } else {
            value += str[i];
            i += 1;
          }
        }
        i += 1; // closing quote
        if (key) attrs[key] = value;
      } else {
        const valStart = i;
        while (i < n && !isSpace(str[i])) i += 1;
        if (key) attrs[key] = str.slice(valStart, i);
      }
    }
  }
  if (classes.length > 0) {
    attrs.class = classes.join(" ");
  }
  return attrs;
}

/**
 * Inverse of parsePandocAttrs.
 * @param {object} attrs
 */
function serializePandocAttrs(attrs) {
  const parts = [];
  if (attrs.class) {
    String(attrs.class)
      .split(/\s+/)
      .filter(Boolean)
      .forEach((c) => parts.push(`.${c}`));
  }
  if (attrs.id) {
    parts.push(`#${attrs.id}`);
  }
  Object.keys(attrs).forEach((key) => {
    if (key === "class" || key === "id") return;
    const value = String(attrs[key]).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    parts.push(`${key}="${value}"`);
  });
  return parts.join(" ");
}

/**
 * Whether a fenced div's classes are all learner-skill ids (`::: {.k7m}`, see
 * skills.js), so the editor can show it as a light tag instead of a callout
 * box. The editor has no access to the book's skills.yaml, so this goes by
 * the id shape, a lowercase letter and two lowercase letters or digits,
 * leaving out "tip", the one callout class with that shape.
 * @param {string} className - The div's classes, space-separated.
 */
function isSkillTag(className) {
  const names = className.split(/\s+/).filter(Boolean);
  return names.length > 0 && names.every((name) => /^[a-z][a-z0-9]{2}$/.test(name) && name !== "tip");
}

/**
 * Pandoc fenced-div block (`::: {.class ...attrs} ... :::`), used across the
 * corpus for callout boxes (.learning/.objectives/.term/.note/.tip/.caution/
 * .review), the SQL book's .assessment-sql wrapper, and .ai-conversation
 * blocks (which carry a `prompt="..."` attribute alongside their class).
 * Stores the full parsed attribute set rather than a single known class, so
 * any current or future div convention round-trips without a hardcoded
 * class whitelist -- an earlier whitelist-based version caused pandoc to
 * silently fail to close ~190 divs across the corpus (any class not on the
 * list fell through as unrecognized text, corrupting nesting for every div
 * after it in the same chapter).
 */
const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",

  addAttributes() {
    return {
      pandocAttrs: { default: {} },
    };
  },

  parseHTML() {
    return [{ tag: "div[data-callout]" }];
  },
  renderHTML({ node }) {
    const className = node.attrs.pandocAttrs?.class || "";
    const attrs = { "data-callout": className };
    if (isSkillTag(className)) {
      attrs["data-skill-tag"] = "";
    }
    return ["div", attrs, 0];
  },

  addCommands() {
    return {
      insertCallout:
        (className) =>
        ({ chain }) =>
          chain()
            .insertContent({
              type: this.name,
              attrs: { pandocAttrs: { class: className } },
              content: [{ type: "paragraph" }],
            })
            .run(),

      // A dedicated command for the corpus's most common callout pattern --
      // a ".learning" box titled "Learning Objectives" wrapping a nested
      // ".objectives" box with a numbered list -- used in every chapter of
      // the 18ce book (see e.g. books/18ce/chapters/02-greetings-and-
      // address.md's opening lines). Promoted out of the generic callout
      // picker into its own one-click insert, prefilled with three
      // placeholder objectives ready to be typed over.
      insertLearningObjectives:
        () =>
        ({ chain }) =>
          chain()
            .insertContent({
              type: this.name,
              attrs: { pandocAttrs: { class: "learning" } },
              content: [
                { type: "paragraph", content: [{ type: "text", text: "Learning Objectives" }] },
                {
                  type: this.name,
                  attrs: { pandocAttrs: { class: "objectives" } },
                  content: [
                    {
                      type: "orderedList",
                      content: ["Objective 1", "Objective 2", "Objective 3"].map((text) => ({
                        type: "listItem",
                        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
                      })),
                    },
                  ],
                },
              ],
            })
            .run(),
    };
  },

  parseMarkdown: (token, h) => {
    return h.createNode("callout", { pandocAttrs: token.attrs }, h.parseChildren(token.tokens || []));
  },

  renderMarkdown: (node, h) => {
    const inner = h.renderChildren(node.content || [], "\n\n");
    const attrString = serializePandocAttrs(node.attrs?.pandocAttrs || {});
    return `::: {${attrString}}\n${inner}\n:::`;
  },

  markdownTokenizer: {
    name: "callout",
    level: "block",
    start(src) {
      const m = src.match(/^:::\s*\{[^\n]*\}[ \t]*$/m);
      return m ? m.index : undefined;
    },
    tokenize(src, _tokens, lexer) {
      const openMatch = src.match(/^:::\s*\{([^\n]*)\}[ \t]*\n/);
      if (!openMatch) return undefined;
      const attrs = parsePandocAttrs(openMatch[1]);
      const afterOpen = src.slice(openMatch[0].length);

      // Scan line by line, tracking nesting depth for ::: openers/closers.
      const lines = afterOpen.split("\n");
      let depth = 1;
      let endLineIndex = -1;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const isOpener = /^:::\s*\{[^\n]*\}\s*$/.test(line);
        const isCloser = !isOpener && /^:::\s*$/.test(line) && line.trim() !== "";
        if (isOpener) {
          depth += 1;
        } else if (isCloser) {
          depth -= 1;
          if (depth === 0) {
            endLineIndex = i;
            break;
          }
        }
      }
      if (endLineIndex === -1) return undefined;

      const consumedLength = openMatch[0].length + lines.slice(0, endLineIndex + 1).join("\n").length + 1;
      const raw = src.slice(0, consumedLength);
      const innerRaw = lines.slice(0, endLineIndex).join("\n");

      const innerTokens = lexer.blockTokens(innerRaw);
      innerTokens.forEach((t) => {
        if (t.text && (!t.tokens || t.tokens.length === 0)) {
          t.tokens = lexer.inlineTokens(t.text);
        }
      });

      return {
        type: "callout",
        raw,
        attrs,
        tokens: innerTokens,
      };
    },
  },
});

module.exports = { Callout, parsePandocAttrs, serializePandocAttrs };
