const { Extension } = require("@tiptap/core");
const { Plugin, PluginKey } = require("@tiptap/pm/state");
const { Decoration, DecorationSet } = require("@tiptap/pm/view");
const { createSpellchecker } = require("./spellchecker");

const spellcheckPluginKey = new PluginKey("spellcheck");

// Letters plus internal apostrophes/hyphens ("don't", "well-known"), so
// punctuation and numbers never get flagged as misspelled words.
const WORD_PATTERN = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;

/**
 * Full-document decoration pass: every plain-text run outside a code
 * block/mark, checked word by word. Chapters are short enough (a few
 * thousand words) that re-walking the whole doc on every change is simpler
 * than incremental diffing and still cheap.
 */
function buildDecorations(doc, spell) {
  const decorations = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") {
      return false;
    }
    if (!node.isText) {
      return true;
    }
    if (node.marks.some((mark) => mark.type.name === "code")) {
      return true;
    }
    const text = node.text || "";
    WORD_PATTERN.lastIndex = 0;
    let match;
    while ((match = WORD_PATTERN.exec(text))) {
      const word = match[0];
      if (word.length < 2 || spell.check(word)) {
        continue;
      }
      const from = pos + match.index;
      const to = from + word.length;
      decorations.push(Decoration.inline(from, to, { class: "spell-error", "data-spell-word": word }));
    }
    return true;
  });
  return DecorationSet.create(doc, decorations);
}

/**
 * Wavy-underline misspelling decorations backed by nspell + the bundled
 * en_US Hunspell dictionary (see spellchecker.js), plus this book's custom
 * word list. Clicking a flagged word reports it (with suggestions and its
 * document range) to `options.onWordClick`, which chapterEditorPanel.js uses
 * to show a suggestion/ignore/add-to-dictionary popover -- this extension
 * only owns detection and decoration, not any UI.
 */
const SpellCheck = Extension.create({
  name: "spellcheck",

  addOptions() {
    return {
      customWords: [],
      onWordClick: null,
    };
  },

  addStorage() {
    return { spell: null };
  },

  addProseMirrorPlugins() {
    const spell = createSpellchecker(this.options.customWords);
    this.storage.spell = spell;
    const onWordClick = this.options.onWordClick;

    return [
      new Plugin({
        key: spellcheckPluginKey,
        state: {
          init(_, { doc }) {
            return buildDecorations(doc, spell);
          },
          apply(tr, old) {
            if (tr.docChanged || tr.getMeta(spellcheckPluginKey)) {
              return buildDecorations(tr.doc, spell);
            }
            return old.map(tr.mapping, tr.doc);
          },
        },
        props: {
          decorations(state) {
            return spellcheckPluginKey.getState(state);
          },
          handleClick(view, _pos, event) {
            const target = event.target;
            const el = target && target.closest ? target.closest(".spell-error") : null;
            if (!el || !onWordClick) {
              return false;
            }
            const word = el.dataset.spellWord;
            if (!word) {
              return false;
            }
            const from = view.posAtDOM(el, 0);
            const to = from + word.length;
            onWordClick({ word, suggestions: spell.suggest(word).slice(0, 8), from, to });
            return false;
          },
        },
      }),
    ];
  },

  addCommands() {
    return {
      addSpellcheckWord:
        (word) =>
        ({ tr, dispatch }) => {
          this.storage.spell.addWord(word);
          if (dispatch) {
            dispatch(tr.setMeta(spellcheckPluginKey, true));
          }
          return true;
        },
    };
  },
});

module.exports = { SpellCheck };
