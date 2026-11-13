import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { loadSystemFiles, toolbarParts } from "./harness.mjs";

/** assessment.js with a stand-in render engine whose work is `doc.answer`. */
function loadToolbar({ reviewPayload = null } = {}) {
  const doc = { answer: "SELECT 1" };
  const graded = [];
  let finishGrading = () => {};
  const page = loadSystemFiles(["assessment.js"], {
    stripCalls: { "assessment.js": ["initializeAssignments()"] },
    globals: {
      getDocument: () => ({ ...doc }),
      gradeDocument: () => {
        graded.push({ ...doc });
        return new Promise((resolve) => {
          finishGrading = resolve;
        });
      },
    },
  });
  if (reviewPayload) {
    page.context.document.getElementById = (id) =>
      id === "availabooks-submission-review"
        ? { textContent: JSON.stringify(reviewPayload) }
        : null;
  }
  page.run("addAssessmentToolbar()");
  return { ...page, doc, graded, finishGrading: () => finishGrading() };
}

describe("toolbar Submit confirm", () => {
  it("arms on the first click and submits on the second", async () => {
    const page = loadToolbar();
    const { submit, hint } = toolbarParts(page.body);
    assert.equal(submit.textContent, "task_altSubmit");
    assert.equal(hint.hidden, true);

    await submit.onclick();
    assert.equal(page.graded.length, 0, "first click must not submit");
    assert.equal(submit.textContent, "Confirm submit");
    assert.equal(submit.classList.contains("is-confirming"), true);
    assert.equal(hint.hidden, false);
    assert.equal(
      hint.textContent,
      "Submitting grades your answers and uses one of your attempts.",
    );

    const submitting = submit.onclick();
    assert.equal(page.graded.length, 1);
    assert.equal(submit.disabled, true, "busy while grading");
    assert.equal(submit.textContent, "task_altSubmit", "label restored");
    assert.equal(hint.hidden, true);

    page.finishGrading();
    await submitting;
    assert.equal(submit.disabled, false);
  });

  it("ignores clicks while a submit is still grading", async () => {
    const page = loadToolbar();
    const { submit } = toolbarParts(page.body);
    await submit.onclick();
    const submitting = submit.onclick();

    await submit.onclick();
    await submit.onclick();
    assert.equal(page.graded.length, 1);

    page.finishGrading();
    await submitting;
  });

  it("disarms after the confirm window so a late click only arms again", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const page = loadToolbar();
    const { submit, hint } = toolbarParts(page.body);

    await submit.onclick();
    t.mock.timers.tick(29999);
    assert.equal(submit.textContent, "Confirm submit");
    t.mock.timers.tick(1);
    assert.equal(submit.textContent, "task_altSubmit");
    assert.equal(submit.classList.contains("is-confirming"), false);
    assert.equal(hint.hidden, true);

    await submit.onclick();
    assert.equal(page.graded.length, 0);
    assert.equal(submit.textContent, "Confirm submit");
  });

  it("re-enables Submit when grading throws", async () => {
    const page = loadToolbar();
    page.context.gradeDocument = () => Promise.reject(new Error("boom"));
    const { submit } = toolbarParts(page.body);

    await submit.onclick();
    await assert.rejects(submit.onclick(), /boom/);
    assert.equal(submit.disabled, false);
  });
});

describe("leave-page warning", () => {
  it("does not warn before the engine marks a saved snapshot", () => {
    const page = loadToolbar();
    page.doc.answer = "SELECT 2";
    assert.equal(page.leavePage(), false);
  });

  it("warns only when the work differs from the saved snapshot", () => {
    const page = loadToolbar();
    page.run("markAssessmentWorkSaved()");
    assert.equal(page.leavePage(), false, "nothing changed yet");

    page.doc.answer = "SELECT 2";
    assert.equal(page.leavePage(), true);

    page.run("markAssessmentWorkSaved()");
    assert.equal(page.leavePage(), false, "saved again");
  });

  it("compares against the document the engine says was saved", () => {
    const page = loadToolbar();
    page.run('markAssessmentWorkSaved({answer: "SELECT 9"})');
    assert.equal(page.leavePage(), true);
    page.doc.answer = "SELECT 9";
    assert.equal(page.leavePage(), false);
  });

  it("asks the engine to save a draft as the prompt appears", () => {
    const page = loadToolbar();
    const saves = mock.fn();
    page.context.saveDraftBeforeLeaving = saves;
    page.run("markAssessmentWorkSaved()");

    page.leavePage();
    assert.equal(saves.mock.callCount(), 0, "nothing to save");

    page.doc.answer = "SELECT 2";
    page.leavePage();
    assert.equal(saves.mock.callCount(), 1);
  });

  it("installs one listener however often the toolbar is added", () => {
    const page = loadToolbar();
    page.run("addAssessmentToolbar()");
    assert.equal(page.listenerCount("beforeunload"), 1);
  });

  it("adds no toolbar and never warns on an instructor's view-only page", () => {
    const page = loadToolbar({
      reviewPayload: { kind: "completed", submission: { score: 1, state: {} } },
    });
    assert.equal(toolbarParts(page.body).submit, null);
    page.run("markAssessmentWorkSaved()");
    page.doc.answer = "SELECT 2";
    assert.equal(page.leavePage(), false);
  });
});
