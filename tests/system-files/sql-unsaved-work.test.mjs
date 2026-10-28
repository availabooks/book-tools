import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loadSystemFiles } from "./harness.mjs";

const ASSESSMENT_ID = "sql__select__customers";

/** Stand-in for a pglite query studio: just an editor holding text. */
function fakeStudio(sql) {
  let text = sql;
  return {
    ready: Promise.resolve(),
    getQuery: () => text,
    setQuery: (next) => {
      text = next;
    },
  };
}

/** A localStorage that outlives one page load, like the browser's. */
function sharedStorage() {
  const items = new Map();
  return {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
  };
}

/**
 * assessment.js + sql.js with two tasks, fake studios, and a fake Pro API.
 * `respond(url, init)` answers each courseFetch; defaults to 200 `{}`.
 */
function loadSql({
  user = { id: "user_1" },
  current = { kind: "none" },
  respond,
  localStorage,
} = {}) {
  const requests = [];
  const studios = [fakeStudio("SELECT 1"), fakeStudio("SELECT 2")];
  const answer = respond ?? (() => ({ ok: true, status: 200, body: {} }));
  const page = loadSystemFiles(["assessment.js", "sql.js"], {
    stripCalls: {
      "assessment.js": ["initializeAssignments()"],
      "sql.js": ["sqlassessmentTypeInit()"],
    },
    globals: {
      globals: {
        appUrl: "https://app.test",
        user,
        assessment: {
          id: ASSESSMENT_ID,
          data: {
            tasks: [
              { text: "First", start: "SELECT 1", points: 1 },
              { text: "Second", start: "SELECT 2", points: 1 },
            ],
          },
        },
      },
      waitForGlobals: async () => true,
      ...(localStorage ? { localStorage } : {}),
      courseFetch: async (url, init = {}) => {
        requests.push({ url, method: init.method ?? "GET", body: init.body ?? null });
        const reply = url.includes("/api/submissions/current")
          ? { ok: true, status: 200, body: current }
          : answer(url, init);
        return { ok: reply.ok, status: reply.status, json: async () => reply.body };
      },
    },
  });
  page.window.pgliteStudios = studios;
  return { ...page, studios, requests };
}

/** Adds the toolbar, then restores and snapshots as sqlassessmentTypeInit does. */
async function boot(page) {
  page.run("addAssessmentToolbar()");
  await page.run("restoreThenMarkSaved()");
}

/** A server draft whose two answers are `sqls`. */
function serverDraft(sqls) {
  return {
    kind: "draft",
    assessmentId: ASSESSMENT_ID,
    draft: {
      assessmentId: ASSESSMENT_ID,
      state: {
        type: "sql",
        answers: sqls.map((studentSql, index) => ({ index, studentSql })),
      },
    },
  };
}

const draftRequests = (page) =>
  page.requests.filter((request) => request.url.includes("/api/submissions/drafts"));

describe("sql.js leave-page warning", () => {
  it("only warns about edits made after the page loaded", async () => {
    const page = loadSql();
    await boot(page);
    assert.equal(page.leavePage(), false);

    page.studios[1].setQuery("SELECT name FROM customer");
    assert.equal(page.leavePage(), true);
  });

  it("saves a draft as the prompt appears, then stops warning", async () => {
    const page = loadSql();
    await boot(page);
    page.studios[0].setQuery("SELECT id FROM customer");

    assert.equal(page.leavePage(), true);
    // The draft save is async; wait for it like a student who chose to stay.
    for (let i = 0; i < 20 && page.leavePage(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const [save] = draftRequests(page);
    assert.ok(save, "a draft save was sent");
    assert.equal(save.method, "POST");
    const sent = JSON.parse(save.body);
    assert.equal(sent.assessmentId, ASSESSMENT_ID);
    assert.deepEqual(
      sent.state.answers.map((item) => item.studentSql),
      ["SELECT id FROM customer", "SELECT 2"],
    );
    assert.equal(page.leavePage(), false, "the saved draft is on the server");
  });

  it("keeps warning when the draft save fails", async () => {
    const page = loadSql({
      respond: () => ({ ok: false, status: 500, body: { error: "boom" } }),
    });
    await boot(page);
    page.studios[0].setQuery("SELECT id FROM customer");

    await page.run("saveDraft()");
    assert.equal(draftRequests(page).length, 1);
    assert.equal(page.leavePage(), true);
  });

  it("treats a restored server draft as saved", async () => {
    const page = loadSql({
      current: {
        kind: "draft",
        assessmentId: ASSESSMENT_ID,
        draft: {
          assessmentId: ASSESSMENT_ID,
          state: {
            type: "sql",
            answers: [
              { index: 0, studentSql: "SELECT draft_one" },
              { index: 1, studentSql: "SELECT draft_two" },
            ],
          },
        },
      },
    });
    await boot(page);

    assert.equal(page.studios[0].getQuery(), "SELECT draft_one");
    assert.equal(page.leavePage(), false, "restored draft counts as saved");

    page.studios[1].setQuery("SELECT changed");
    assert.equal(page.leavePage(), true);
  });

  it("never warns signed-out readers, who have no server copy", async () => {
    const page = loadSql({ user: {} });
    await boot(page);
    page.studios[0].setQuery("SELECT anything");
    assert.equal(page.leavePage(), false);
  });

  it("stops warning once a graded submit is stored, and not before", async () => {
    let completeOk = false;
    const page = loadSql({
      respond: (url) =>
        url.endsWith("/api/submissions/complete")
          ? completeOk
            ? { ok: true, status: 201, body: {} }
            : { ok: false, status: 403, body: { error: "attempt_limit_reached" } }
          : { ok: true, status: 200, body: {} },
    });
    await boot(page);
    // Grading internals are covered elsewhere; stub the parts that need a real page.
    page.run(`
      window.sql_grader = { gradeQuery: async () => ({ complexity_index: 0, path: [] }) }
      decryptTaskKey = async () => "SELECT 1"
      renderTaskFeedback = () => {}
      renderAssessmentScoreSummary = () => {}
      renderSubmitStatus = () => {}
    `);
    page.studios[0].setQuery("SELECT submitted");

    await page.run("gradeDocument()");
    assert.equal(page.leavePage(), true, "refused submit leaves work unsaved");

    completeOk = true;
    await page.run("gradeDocument()");
    assert.equal(page.leavePage(), false);

    page.studios[0].setQuery("SELECT after submit");
    assert.equal(page.leavePage(), true);
  });

  it("still snapshots, so it can warn, when restoring throws", async () => {
    const page = loadSql();
    page.run("addAssessmentToolbar()");
    page.run('restoreCurrentSubmission = async () => { throw new Error("boom") }');
    await page.run("restoreThenMarkSaved()");

    assert.equal(page.leavePage(), false);
    page.studios[0].setQuery("SELECT lost");
    assert.equal(page.leavePage(), true);
  });

  it("re-saves after a reload even when the text matches the last local save", async () => {
    const localStorage = sharedStorage();
    const first = loadSql({ localStorage });
    await boot(first);
    first.studios[0].setQuery("SELECT mine");
    await first.run("saveDraft()");
    assert.equal(draftRequests(first).length, 1);

    // Meanwhile the server's draft changed (another tab or device).
    const second = loadSql({
      localStorage,
      current: serverDraft(["SELECT other", "SELECT 2"]),
    });
    await boot(second);
    second.studios[0].setQuery("SELECT mine");
    assert.equal(second.leavePage(), true);

    await second.run("saveDraft()");
    const [save] = draftRequests(second);
    assert.ok(save, "not skipped by the old local fingerprint");
    assert.equal(save.method, "PUT", "the server already has a draft");
    assert.equal(second.leavePage(), false);
  });

  it("never treats another student's local save as this student's", async () => {
    const page = loadSql();
    await boot(page);
    page.studios[0].setQuery("SELECT shared");
    await page.run("saveDraft()");

    page.run('globals.user = { id: "user_2" }');
    page.run("markAssessmentWorkSaved({})");
    await page.run("saveDraft()");

    const saves = draftRequests(page);
    assert.equal(saves.length, 2);
    assert.equal(saves[1].method, "POST", "user_2 has no draft yet");
    assert.equal(page.leavePage(), false);
  });

  it("starts a new draft after a stored submit", async () => {
    const page = loadSql({
      respond: (url) =>
        url.endsWith("/api/submissions/complete")
          ? { ok: true, status: 201, body: {} }
          : { ok: true, status: 200, body: {} },
    });
    await boot(page);
    page.run(`
      window.sql_grader = { gradeQuery: async () => ({ complexity_index: 0, path: [] }) }
      decryptTaskKey = async () => "SELECT 1"
      renderTaskFeedback = () => {}
      renderAssessmentScoreSummary = () => {}
      renderSubmitStatus = () => {}
    `);
    page.studios[0].setQuery("SELECT draft");
    await page.run("saveDraft()");
    await page.run("gradeDocument()");

    // Same text as the last draft, but Pro deleted that draft on submit.
    await page.run("saveDraft()");
    const saves = draftRequests(page);
    assert.equal(saves.length, 2);
    assert.equal(saves[1].method, "POST");
  });
});
