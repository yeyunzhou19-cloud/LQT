import assert from "node:assert/strict";
import test from "node:test";

import { completionBasis, stateMeaningForTest, taskStateSemantics } from "./task-state.mjs";

test("task, runtime, acceptance, and completion have separate meanings", () => {
  const meanings = stateMeaningForTest();
  assert.notEqual(meanings.runtime.completed, meanings.acceptance.completed);
  assert.notEqual(meanings.acceptance.no_criteria, meanings.task.completed);
  assert.notEqual(meanings.task.running, meanings.runtime.running);

  const structured = taskStateSemantics(
    { status: "completed" },
    { runtimeStatus: "completed", sideEffect: "done", verified: true },
    { outcome: "completed" },
  );
  assert.equal(structured.task.status, "completed");
  assert.equal(structured.runtime.status, "completed");
  assert.equal(structured.acceptance.outcome, "completed");
  assert.equal(structured.completion.basis, "structured_acceptance");
  assert.equal(structured.completion.verified, true);

  const legacy = taskStateSemantics(
    { status: "completed" },
    { runtimeStatus: "completed", sideEffect: "done", verified: false },
    { outcome: "no_criteria" },
  );
  assert.equal(legacy.task.status, "completed");
  assert.equal(legacy.acceptance.outcome, "no_criteria");
  assert.equal(legacy.completion.basis, "legacy_execution_counts");
  assert.equal(legacy.completion.verified, false);

  const running = taskStateSemantics(
    { status: "running" },
    { runtimeStatus: "completed", sideEffect: "done", verified: false },
    { outcome: "no_criteria" },
  );
  assert.equal(running.completion.basis, "none");
  assert.equal(running.completion.verified, false);
});

test("manual and unexplained completion are not verified acceptance", () => {
  assert.equal(completionBasis({ status: "completed" }, null, { outcome: "no_criteria" }), "user_marked_completed");
  assert.equal(completionBasis({ status: "completed" }, { sideEffect: "done" }, { outcome: "incomplete" }), "unverified_completion");
  assert.equal(completionBasis({ status: "running" }, { sideEffect: "done", verified: true }, { outcome: "completed" }), "none");
});
