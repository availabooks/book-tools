const nspell = require("nspell");
const dictionaryData = require("./dictionaryData");

/**
 * Builds an nspell instance seeded with the bundled en_US dictionary plus
 * this book's custom words (from dictionary.json, see book.js/chapterEditor.js
 * on the extension-host side). Custom words are added one at a time via
 * `.add`, not as a second Hunspell-format dictionary, since they're a flat
 * list of accepted words with no affix rules of their own.
 * @param {string[]} [customWords]
 */
function createSpellchecker(customWords) {
  const spell = nspell(dictionaryData.aff, dictionaryData.dic);
  (customWords || []).forEach((word) => spell.add(word));

  /**
   * A hyphenated compound (e.g. "hand-forged") isn't itself a dictionary
   * entry -- Hunspell dictionaries don't enumerate every possible compound
   * -- so nspell.correct() on the whole string fails even when it's a
   * perfectly normal compound. Fall back to checking each hyphen-separated
   * part on its own, and accept the compound if every part does.
   */
  function check(word) {
    if (spell.correct(word)) {
      return true;
    }
    const parts = word.split("-").filter(Boolean);
    return parts.length > 1 && parts.every((part) => spell.correct(part));
  }

  return {
    check,
    suggest: (word) => spell.suggest(word),
    addWord: (word) => spell.add(word),
  };
}

module.exports = { createSpellchecker };
