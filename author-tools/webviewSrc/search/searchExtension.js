const { Extension } = require("@tiptap/core");
const { Plugin, PluginKey, TextSelection } = require("@tiptap/pm/state");
const { Decoration, DecorationSet } = require("@tiptap/pm/view");

const searchPluginKey = new PluginKey("search");

/**
 * Escapes a literal search term for use inside a RegExp, so authors can
 * search for text containing regex-special characters (parentheses,
 * periods, etc.) without them being interpreted.
 */
function escapeRegExp(term) {
  return term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Every occurrence of `term` in the doc, as {from, to} ranges. Like
 * spellcheckExtension.js's buildDecorations, this walks text nodes one at a
 * time -- a match can't span two adjacent text nodes (e.g. across a bold/
 * plain boundary), which mirrors that existing, accepted limitation.
 */
function findMatches(doc, term) {
  const matches = [];
  if (!term) {
    return matches;
  }
  const pattern = new RegExp(escapeRegExp(term), "gi");
  doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") {
      return false;
    }
    if (!node.isText) {
      return true;
    }
    const text = node.text || "";
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text))) {
      const from = pos + match.index;
      const to = from + match[0].length;
      matches.push({ from, to });
      if (match[0].length === 0) {
        pattern.lastIndex++;
      }
    }
    return true;
  });
  return matches;
}

function buildDecorations(doc, matches, activeIndex) {
  const decorations = matches.map(({ from, to }, index) =>
    Decoration.inline(from, to, {
      class: index === activeIndex ? "search-match search-match-active" : "search-match",
    }),
  );
  return DecorationSet.create(doc, decorations);
}

/**
 * Highlights every occurrence of a search term (Ctrl+F in the chapter
 * editor) and tracks which one is "active" for next/previous navigation.
 * Matching and highlighting only -- the find bar UI lives in
 * chapterEditorPanel.js, same split as spellcheck's onWordClick popover.
 */
const Search = Extension.create({
  name: "search",

  addStorage() {
    return { term: "", matches: [], activeIndex: -1 };
  },

  addProseMirrorPlugins() {
    const storage = this.storage;

    return [
      new Plugin({
        key: searchPluginKey,
        state: {
          init(_, { doc }) {
            return buildDecorations(doc, [], -1);
          },
          apply(tr, old) {
            if (tr.docChanged) {
              storage.matches = findMatches(tr.doc, storage.term);
              if (storage.activeIndex >= storage.matches.length) {
                storage.activeIndex = storage.matches.length ? 0 : -1;
              }
              return buildDecorations(tr.doc, storage.matches, storage.activeIndex);
            }
            if (tr.getMeta(searchPluginKey)) {
              return buildDecorations(tr.doc, storage.matches, storage.activeIndex);
            }
            return old.map(tr.mapping, tr.doc);
          },
        },
        props: {
          decorations(state) {
            return searchPluginKey.getState(state);
          },
        },
      }),
    ];
  },

  addCommands() {
    return {
      setSearchTerm:
        (term) =>
        ({ tr, dispatch, state }) => {
          this.storage.term = term;
          this.storage.matches = findMatches(state.doc, term);
          const from = state.selection.from;
          const firstAtOrAfterSelection = this.storage.matches.findIndex((m) => m.from >= from);
          this.storage.activeIndex = this.storage.matches.length
            ? firstAtOrAfterSelection === -1
              ? 0
              : firstAtOrAfterSelection
            : -1;
          if (dispatch) {
            dispatch(tr.setMeta(searchPluginKey, true));
          }
          return true;
        },

      findNext:
        () =>
        ({ tr, dispatch }) => {
          const { matches } = this.storage;
          if (!matches.length) {
            return false;
          }
          this.storage.activeIndex = (this.storage.activeIndex + 1 + matches.length) % matches.length;
          if (dispatch) {
            const active = matches[this.storage.activeIndex];
            tr.setSelection(TextSelection.create(tr.doc, active.from, active.to));
            tr.setMeta(searchPluginKey, true);
            tr.scrollIntoView();
            dispatch(tr);
          }
          return true;
        },

      findPrevious:
        () =>
        ({ tr, dispatch }) => {
          const { matches } = this.storage;
          if (!matches.length) {
            return false;
          }
          this.storage.activeIndex = (this.storage.activeIndex - 1 + matches.length) % matches.length;
          if (dispatch) {
            const active = matches[this.storage.activeIndex];
            tr.setSelection(TextSelection.create(tr.doc, active.from, active.to));
            tr.setMeta(searchPluginKey, true);
            tr.scrollIntoView();
            dispatch(tr);
          }
          return true;
        },

      clearSearch:
        () =>
        ({ tr, dispatch }) => {
          this.storage.term = "";
          this.storage.matches = [];
          this.storage.activeIndex = -1;
          if (dispatch) {
            dispatch(tr.setMeta(searchPluginKey, true));
          }
          return true;
        },
    };
  },
});

module.exports = { Search };
