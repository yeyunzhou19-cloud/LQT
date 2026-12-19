import assert from "node:assert/strict";
import test from "node:test";

import {
  completionBasis,
  deriveBlockingReason,
  evaluateTaskTransition,
  stateMeaningForTest,
  taskStateSemantics,
} from "./task-state.mjs";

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
  assert.equal(structured.blockingReason, null);

  const legacy = taskStateSemantics(
    { status: "completed" },
    { runtimeStatus: "completed", sideEffect: "done", verified: false },
    { outcome: "no_criteria" },
  );
  assert.equal(legacy.task.status, "completed");
  assert.equal(legacy.acceptance.outcome, "no_criteria");
  assert.equal(legacy.completion.basis, "legacy_execution_counts");
  assert.equal(legacy.completion.verified, false);
  assert.equal(legacy.blockingReason, null);

  const running = taskStateSemantics(
    { status: "running" },
    { runtimeStatus: "completed", sideEffect: "done", verified: false },
    { outcome: "no_criteria" },
  );
  assert.equal(running.completion.basis, "none");
  assert.equal(running.completion.verified, false);
  assert.equal(running.blockingReason, null);
});

test("manual and unexplained completion are not verified acceptance", () => {
  assert.equal(completionBasis({ status: "completed" }, null, { outcome: "no_criteria" }), "user_marked_completed");
  assert.equal(completionBasis({ status: "completed" }, { sideEffect: "done" }, { outcome: "incomplete" }), "unverified_completion");
  assert.equal(completionBasis({ status: "running" }, { sideEffect: "done", verified: true }, { outcome: "completed" }), "none");
});

test("deriveBlockingReason distinguishes awaiting evidence, failed criteria, review, offline, and unknown side effects", () => {
  assert.equal(
    deriveBlockingReason(
      { status: "verifying" },
      { runtimeStatus: "completed" },
      { outcome: "incomplete", items: [{ result: "inconclusive" }] },
    ),
    "awaiting_evidence",
  );
  assert.equal(
    deriveBlockingReason(
      { status: "verifying" },
      { runtimeStatus: "completed" },
      { outcome: "incomplete", items: [{ result: "failed" }] },
    ),
    "acceptance_failed",
  );
  assert.equal(
    deriveBlockingReason(
      { status: "waiting_approval" },
      { runtimeStatus: "needs_input" },
      { outcome: "needs_review", items: [] },
    ),
    "needs_review",
  );
  assert.equal(
    deriveBlockingReason(
      { status: "blocked" },
      { runtimeStatus: "completed" },
      { outcome: "criteria_changed", items: [] },
    ),
    "criteria_changed",
  );
  assert.equal(
    deriveBlockingReason(
      { status: "blocked" },
      { runtimeStatus: "running", sideEffectStatus: "unknown" },
      { outcome: "incomplete", items: [] },
    ),
    "side_effect_unknown",
  );
  assert.equal(
    deriveBlockingReason(
      { status: "paused" },
      { runtimeStatus: "offline" },
      { outcome: "uncomputed", items: [] },
    ),
    "offline",
  );
  assert.equal(
    deriveBlockingReason(
      { status: "blocked" },
      { runtimeStatus: "running", next: { reason: "interrupted" } },
      { outcome: "uncomputed", items: [] },
    ),
    "interrupted",
  );
  assert.equal(
    deriveBlockingReason(
      { status: "failed" },
      { runtimeStatus: "failed" },
      { outcome: "uncomputed", items: [] },
    ),
    "execution_failed",
  );
});

test("evaluateTaskTransition enforces deterministic legal transitions and blocks unsafe jumps", () => {
  assert.deepEqual(
    evaluateTaskTransition("ready", "dispatch", { goalMutable: true, grantValid: true, executable: true }),
    { allowed: true, to: "running" },
  );
  assert.deepEqual(evaluateTaskTransition("ready", "dispatch", { goalMutable: false }), {
    allowed: false,
    reason: "dispatch_guard_failed",
  });

  // Deterministic turn_opened
  assert.deepEqual(
    evaluateTaskTransition("running", "turn_opened", { assignmentMatched: true, claimTransition: true }),
    { allowed: true, to: "verifying" },
  );
  assert.deepEqual(
    evaluateTaskTransition("running", "turn_opened", { assignmentMatched: true, claimTransition: false }),
    { allowed: true, to: "running", idempotent: true },
  );

  // User approval, rejection, pause, resume
  assert.deepEqual(evaluateTaskTransition("waiting_approval", "user_approve", { sideEffectDone: true }), {
    allowed: true,
    to: "verifying",
    blockingReason: "awaiting_evidence",
  });
  assert.deepEqual(evaluateTaskTransition("waiting_approval", "user_approve", { sideEffectDone: false }), {
    allowed: true,
    to: "running",
  });
  assert.deepEqual(evaluateTaskTransition("waiting_approval", "user_reject"), {
    allowed: true,
    to: "blocked",
    blockingReason: "rejected",
  });
  assert.deepEqual(evaluateTaskTransition("running", "user_pause"), { allowed: true, to: "paused" });
  assert.deepEqual(evaluateTaskTransition("paused", "user_resume", { goalMutable: true, online: true, sideEffectDone: true }), {
    allowed: true,
    to: "verifying",
    blockingReason: "awaiting_evidence",
  });
  assert.deepEqual(evaluateTaskTransition("paused", "user_resume", { goalMutable: true, online: true, sideEffectDone: false }), {
    allowed: true,
    to: "ready",
  });

  // Offline & reconnect
  assert.deepEqual(evaluateTaskTransition("running", "runtime_offline"), {
    allowed: true,
    to: "paused",
    blockingReason: "offline",
  });
  assert.deepEqual(evaluateTaskTransition("paused", "runtime_reconnected", { sideEffectDone: true }), {
    allowed: true,
    to: "verifying",
    blockingReason: "awaiting_evidence",
  });

  // Criteria changed
  assert.deepEqual(evaluateTaskTransition("verifying", "criteria_changed"), {
    allowed: true,
    to: "blocked",
    blockingReason: "criteria_changed",
  });

  // Retry refuses unknown side effects
  assert.deepEqual(evaluateTaskTransition("blocked", "user_retry", { sideEffectStatus: "unknown", priorDispatchTerminal: true }), {
    allowed: false,
    reason: "side_effect_unknown",
  });
  assert.deepEqual(evaluateTaskTransition("blocked", "user_retry", { sideEffectStatus: "not_started", priorDispatchTerminal: true }), {
    allowed: true,
    to: "ready",
  });

  // Cancellation race & duplicate evidence
  assert.deepEqual(evaluateTaskTransition("cancelled", "evidence_reported", { verified: true }), {
    allowed: false,
    reason: "cancelled_wins",
  });
  assert.deepEqual(evaluateTaskTransition("cancelled", "cancel_evidence_race"), {
    allowed: false,
    reason: "cancelled_wins",
  });
  assert.deepEqual(evaluateTaskTransition("completed", "duplicate_evidence"), {
    allowed: true,
    to: "completed",
    idempotent: true,
  });

  // Restart recovery including nested restart on verifying + sideEffectDone
  assert.deepEqual(evaluateTaskTransition("verifying", "process_restart", { sideEffectDone: true }), {
    allowed: true,
    to: "verifying",
    blockingReason: "awaiting_evidence",
  });
  assert.deepEqual(evaluateTaskTransition("running", "process_restart", { sideEffectStatus: "unknown" }), {
    allowed: true,
    to: "blocked",
    blockingReason: "side_effect_unknown",
  });
  assert.deepEqual(evaluateTaskTransition("running", "process_restart", { reconciledVerified: true }), {
    allowed: true,
    to: "completed",
  });
  assert.deepEqual(evaluateTaskTransition("running", "process_restart", {}), {
    allowed: true,
    to: "blocked",
    blockingReason: "interrupted",
  });
});
