const fs = require("fs");
const path = require("path");

const { loadFragment } = require("./html");

/**
 * Learner profiles: the message a reader pastes into an AI assistant at the
 * start of every chat, saying where their code runs, how code should be
 * written for them, and what they know so far. A book opts in with a
 * "learnerProfile" template in config.json. Each chapter that changes the
 * profile says how in an ai-profile block in its body, where the chapter
 * explains the change:
 *
 *   ::: {.ai-profile}
 *   Environment: I'm writing Google Apps Script in the Apps Script editor attached to a Google Sheet.
 *
 *   Add rules:
 *
 *   - Put all the code in one function with a descriptive name.
 *
 *   Remove rules:
 *
 *   - Use let for every variable. Don't use const.
 *
 *   Add to "What I know so far":
 *
 *   - what a function is
 *   :::
 *
 * Every part is optional. "Environment" replaces the previous sentence; rules
 * are removed by their exact wording. A chapter's profile is the combined
 * effect of every chapter before it in the version's order, so a version that
 * skips chapters gets the profile that matches what its readers have covered.
 * At build time each block is replaced with the complete profile, with this
 * chapter's changes highlighted, and a copy button.
 */

const EMPTY_CHANGES = () => ({ environment: "", rulesAdd: [], rulesRemove: [], knowsAdd: [] });

/**
 * Reads the profile changes from a chapter's markdown: the combined contents
 * of its ::: {.ai-profile} blocks, or null when it has none.
 * @param {string} markdown - The chapter's markdown source.
 */
function profileChangesFromMarkdown(markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let changes = null;
  let inBlock = false;
  let list = null;
  for (const line of lines) {
    if (!inBlock) {
      if (/^:{3,}\s*\{[^}]*\.ai-profile\b[^}]*\}\s*$/.test(line)) {
        inBlock = true;
        list = null;
        changes = changes || EMPTY_CHANGES();
      }
      continue;
    }
    if (/^:{3,}\s*$/.test(line)) {
      inBlock = false;
      continue;
    }
    const text = line.trim();
    let match;
    if ((match = /^environment:\s*(.+)$/i.exec(text))) {
      changes.environment = match[1].trim();
      list = null;
    } else if (/^add rules:?$/i.test(text)) {
      list = changes.rulesAdd;
    } else if (/^remove rules:?$/i.test(text)) {
      list = changes.rulesRemove;
    } else if (/^add to "?what i know so far"?:?$/i.test(text)) {
      list = changes.knowsAdd;
    } else if ((match = /^[-*]\s+(.+)$/.exec(text)) && list) {
      list.push(match[1].trim());
    }
  }
  return changes;
}

/**
 * The profile as a list of text pieces, each marked new or not, so it can be
 * shown with this chapter's changes highlighted. Joined, the pieces are the
 * exact profile text.
 * @param {object} template - config.json's learnerProfile.
 * @param {{environment: string, rules: string[], knows: string[]}} state
 * @param {{environment?: string, rules?: Set<string>, knows?: Set<string>}} [fresh] - What this chapter added.
 */
function profilePieces(template, state, fresh = {}) {
  const pieces = [];
  const add = (text, isNew = false) => pieces.push({ text, isNew });
  add(template.intro);
  if (state.environment) {
    add(" ");
    add(state.environment, fresh.environment === state.environment);
  }
  if (state.knows.length === 0 && template.noConceptsYet) {
    add(` ${template.noConceptsYet}`);
  }
  if (state.rules.length > 0) {
    add(`\n\n${template.rulesHeading}`);
    for (const rule of state.rules) {
      add("\n");
      add(`- ${rule}`, Boolean(fresh.rules && fresh.rules.has(rule)));
    }
  }
  if (state.knows.length === 0) {
    add(`\n\n${template.knowsNone}`);
  } else {
    add(`\n\n${template.knowsHeading}`);
    for (const item of state.knows) {
      add("\n");
      add(`- ${item}`, Boolean(fresh.knows && fresh.knows.has(item)));
    }
  }
  return pieces;
}

/**
 * Builds the profile text from its accumulated parts.
 * @param {object} template - config.json's learnerProfile.
 * @param {{environment: string, rules: string[], knows: string[]}} state
 */
function profileText(template, state) {
  return profilePieces(template, state).map((piece) => piece.text).join("");
}

/**
 * The learner profile before and after each chapter of one version, keyed by
 * chapter id: { before, after, afterPieces, changed }. `before` is null until
 * some earlier chapter has changed the profile; `changed` is true when the
 * chapter itself has an ai-profile block. Returns {} when the book has no
 * learnerProfile template.
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {object} config - The book's config.json.
 * @param {{id: string}[]} versionChapters - The version's chapters, in order.
 * @param {(chapterId: string) => string} sourceBaseForChapterId - Maps an id to its chapters/ file base.
 */
function learnerProfilesForVersion(bookDir, config, versionChapters, sourceBaseForChapterId) {
  const template = config.learnerProfile;
  if (!template) {
    return {};
  }
  const state = { environment: "", rules: [], knows: [] };
  let started = false;
  const profiles = {};
  for (const chapter of versionChapters) {
    const before = started ? profileText(template, state) : null;
    const file = path.join(bookDir, "chapters", `${sourceBaseForChapterId(chapter.id)}.md`);
    const changes = profileChangesFromMarkdown(fs.readFileSync(file, "utf8"));
    const fresh = {};
    if (changes) {
      started = true;
      if (changes.environment) {
        state.environment = changes.environment;
        fresh.environment = changes.environment;
      }
      state.rules = state.rules.filter((rule) => !changes.rulesRemove.includes(rule));
      state.rules.push(...changes.rulesAdd);
      state.knows.push(...changes.knowsAdd);
      fresh.rules = new Set(changes.rulesAdd);
      fresh.knows = new Set(changes.knowsAdd);
    }
    profiles[chapter.id] = {
      before,
      after: started ? profileText(template, state) : null,
      afterPieces: started ? profilePieces(template, state, fresh) : null,
      changed: Boolean(changes),
    };
  }
  return profiles;
}

/** A copy button for the profile text in the same container. */
function copyButton($, label) {
  return $('<button type="button" class="ai-profile-copy" onclick="copyLearnerProfile(event)"></button>')
    .append('<span class="material-symbols-outlined">content_copy</span>')
    .append($("<span></span>").text(label));
}

/** A <pre> holding the profile, with any pieces marked new highlighted. */
function profilePre($, pieces) {
  const $pre = $('<pre class="ai-profile-text"></pre>');
  for (const piece of pieces) {
    $pre.append(piece.isNew ? $('<span class="ai-profile-new"></span>').text(piece.text) : piece.text.replace(/&/g, "&amp;").replace(/</g, "&lt;"));
  }
  return $pre;
}

/**
 * Adds a chapter's learner-profile features to its HTML:
 * - after the Learning Objectives box (or at the top), the profile to use
 *   during the chapter (when there is one), collapsed, with a copy button;
 * - in place of each div.ai-profile, the complete updated profile, with this
 *   chapter's changes highlighted, and a copy button;
 * - at the bottom, a button to copy the updated profile, when the chapter
 *   changes it.
 * @param {string} html - Chapter HTML.
 * @param {{before: string|null, after: string|null, afterPieces: object[]|null, changed: boolean}} [profile]
 */
function applyLearnerProfile(html, profile) {
  if (!profile) {
    return { html, warnings: [] };
  }
  const $ = loadFragment(html);

  $("div.ai-profile").each((_, el) => {
    if (!profile.afterPieces) {
      return;
    }
    const $block = $(el).empty().append(profilePre($, profile.afterPieces));
    if (profile.afterPieces.some((piece) => piece.isNew)) {
      $block.append($('<p class="ai-profile-legend"></p>').text("Highlighted: new in this lesson."));
    }
    $block.append(copyButton($, "Copy this learner profile"));
  });

  if (profile.before) {
    const $top = $('<div class="ai-profile-current"></div>')
      .append(copyButton($, "Copy this lesson's learner profile"))
      .append(
        $("<details></details>")
          .append("<summary>Show the profile</summary>")
          .append($('<pre class="ai-profile-text"></pre>').text(profile.before)),
      );
    // right after the lesson's Learning Objectives box, or at the top if it has none
    const $objectives = $.root().children("div.learning").first();
    if ($objectives.length > 0) {
      $objectives.after($top);
    } else {
      $.root().prepend($top);
    }
  }

  if (profile.changed && profile.after) {
    const $bottom = $('<div class="ai-profile-updated"></div>')
      .append($("<p></p>").text("This lesson updated your learner profile. Use the new version at the start of every new chat from now on."))
      .append(copyButton($, "Copy updated learner profile"))
      .append($('<pre class="ai-profile-text" hidden></pre>').text(profile.after));
    $.root().append($bottom);
  }

  return { html: $.html(), warnings: [] };
}

module.exports = { learnerProfilesForVersion, applyLearnerProfile, profileText, profileChangesFromMarkdown };
