import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  aggregateSideEffectStatus,
  applyTaskTransition,
  claimOnce,
  recordSideEffect,
  registerObservation,
} from "./task-ledger.mjs";
import { enqueueOutbox, pendingOutbox, settleOutboxEntry } from "./task-outbox.mjs";
import { projectTaskView, shouldAcceptStateUpdate } from "./task-recovery.mjs";

test("fault injection: crash with unknown side effect blocks blind retry and preserves other ops", () => {
  const tables = {};
  const task = { id: "t-fi-1", status: "running", stateVersion: 1 };
  const ref = { ownerUserId: "u-1", taskId: task.id, dispatchId: "d-1" };

  recordSideEffect(tables, { ...ref, operationId: "op-file", status: "done" });
  recordSideEffect(tables, { ...ref, operationId: "op-mail", status: "unknown" });
  const agg = aggregateSideEffectStatus(tables, ref);
  assert.equal(agg, "unknown");

  const recovered = applyTaskTransition(tables, task, "process_restart", { sideEffectStatus: agg }, { expectedStateVersion: 1 });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.to, "blocked");
  assert.equal(recovered.blockingReason, "side_effect_unknown");

  const retry = applyTaskTransition(tables, task, "user_retry", {
    sideEffectStatus: agg,
    priorDispatchTerminal: true,
  }, { expectedStateVersion: task.stateVersion });
  assert.equal(retry.ok, false);
  assert.equal(retry.reason, "side_effect_unknown");
});

test("fault injection: crash before outbox ack replays idempotently after restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "lqt-fi-outbox-"));
  try {
    const outboxFile = join(dir, "outbox.json");
    const tables = {};
    const obsPayload = { fileContents: [{ path: "result.json", text: "{\"ok\":true}" }] };

    enqueueOutbox(outboxFile, {
      observationId: "obs-fi-replay",
      ownerUserId: "u-1",
      taskId: "t-fi-2",
      dispatchId: "d-2",
      runtimeAssignmentId: "a-2",
      payload: obsPayload,
    }, 1000);

    // Server persisted on first attempt, then network dropped before ack reached desktop.
    const firstServer = registerObservation(tables, {
      observationId: "obs-fi-replay",
      ownerUserId: "u-1",
      taskId: "t-fi-2",
      dispatchId: "d-2",
      runtimeAssignmentId: "a-2",
      botId: "bot-1",
      threadId: "bot-1-task-t-fi-2",
      criteriaSchemaVersion: 1,
      criteriaRevision: 1,
      content: obsPayload,
    }, 1010);
    assert.equal(firstServer.ok, true);

    // Restart: desktop reloads pending outbox and replays.
    const replayed = pendingOutbox(outboxFile, 1100);
    assert.equal(replayed.length, 1);

    const secondServer = registerObservation(tables, {
      observationId: replayed[0].observationId,
      ownerUserId: "u-1",
      taskId: "t-fi-2",
      dispatchId: "d-2",
      runtimeAssignmentId: "a-2",
      botId: "bot-1",
      threadId: "bot-1-task-t-fi-2",
      criteriaSchemaVersion: 1,
      criteriaRevision: 1,
      content: replayed[0].payload,
    }, 1110);
    assert.equal(secondServer.ok, true);
    assert.equal(secondServer.idempotent, true);

    const settled = settleOutboxEntry(outboxFile, "obs-fi-replay", { conflictKind: secondServer.conflictKind }, 1120);
    assert.equal(settled.action, "acked_and_removed");
    assert.equal(pendingOutbox(outboxFile, 1200).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fault injection: altered observationId quarantines entry and cancel beats late evidence", () => {
  const dir = mkdtempSync(join(tmpdir(), "lqt-fi-race-"));
  try {
    const outboxFile = join(dir, "outbox.json");
    const tables = {};
    const task = { id: "t-fi-3", status: "verifying", stateVersion: 2 };

    enqueueOutbox(outboxFile, { observationId: "obs-fi-tamper", ownerUserId: "u-1", taskId: task.id, payload: { v: 2 } }, 1000);
    registerObservation(tables, {
      observationId: "obs-fi-tamper",
      ownerUserId: "u-1",
      taskId: task.id,
      dispatchId: "d-3",
      runtimeAssignmentId: "a-3",
      botId: "bot-1",
      threadId: "t",
      content: { v: 1 },
    }, 1001);

    const tampered = registerObservation(tables, {
      observationId: "obs-fi-tamper",
      ownerUserId: "u-1",
      taskId: task.id,
      dispatchId: "d-3",
      runtimeAssignmentId: "a-3",
      botId: "bot-1",
      threadId: "t",
      content: { v: 2 },
    }, 1002);
    assert.equal(tampered.ok, false);
    assert.equal(tampered.status, 409);
    assert.equal(settleOutboxEntry(outboxFile, "obs-fi-tamper", tampered, 1003).action, "quarantined_security_event");

    // Cancel wins over late evidence
    assert.equal(applyTaskTransition(tables, task, "user_cancel", {}, { expectedStateVersion: 2 }).to, "cancelled");
    const late = applyTaskTransition(tables, task, "evidence_reported", { verified: true }, { expectedStateVersion: 3 });
    assert.equal(late.ok, false);
    assert.equal(late.reason, "cancelled_wins");
    assert.equal(task.status, "cancelled");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fault injection: monotonic stateVersion drops stale polling and keeps single completion truth", () => {
  const local = { taskId: "t-1", stateVersion: 5, status: "verifying" };
  const stale = { taskId: "t-1", stateVersion: 4, status: "running" };
  const fresh = { taskId: "t-1", stateVersion: 6, status: "completed" };

  assert.equal(shouldAcceptStateUpdate(local, stale), false);
  assert.equal(shouldAcceptStateUpdate(local, local), false);
  assert.equal(shouldAcceptStateUpdate(local, fresh), true);

  const legacyView = projectTaskView(
    { id: "t-1", status: "completed", stateVersion: 6 },
    { id: "d-1", runtimeStatus: "completed", sideEffect: "done", verified: false },
    { outcome: "no_criteria" },
  );
  assert.equal(legacyView.verified, false);
  assert.equal(legacyView.completionBasis, "legacy_execution_counts");

  const structuredView = projectTaskView(
    { id: "t-1", status: "completed", stateVersion: 7 },
    { id: "d-1", runtimeStatus: "completed", sideEffect: "done", verified: true },
    { outcome: "completed" },
  );
  assert.equal(structuredView.verified, true);
  assert.equal(structuredView.completionBasis, "structured_acceptance");

  // Downstream trigger idempotency under double close
  const tables = {};
  assert.equal(claimOnce(tables, { ownerUserId: "u-1", taskId: "t-1", kind: "downstream_trigger", payload: { nextTaskId: "t-2" } }).claimed, true);
  assert.equal(claimOnce(tables, { ownerUserId: "u-1", taskId: "t-1", kind: "downstream_trigger", payload: { nextTaskId: "t-2" } }).claimed, false);
});
