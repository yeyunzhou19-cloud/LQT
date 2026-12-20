import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  aggregateSideEffectStatus,
  applyTaskTransition,
  atomicWriteJson,
  claimOnce,
  classifyConflict,
  computeIdempotencyKey,
  getSideEffect,
  recordSideEffect,
  registerObservation,
} from "./task-ledger.mjs";

test("applyTaskTransition enforces monotonic stateVersion CAS and rolls back on persist failure", () => {
  const tables = {};
  const task = { id: "t-1", status: "ready", stateVersion: 0 };

  const stale = applyTaskTransition(
    tables,
    task,
    "dispatch",
    { goalMutable: true, grantValid: true, executable: true },
    { expectedStateVersion: 2 },
  );
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, "stale_version");
  assert.equal(stale.conflictKind, "transient_conflict");
  assert.equal(task.status, "ready");

  assert.throws(() => {
    applyTaskTransition(
      tables,
      task,
      "dispatch",
      { goalMutable: true, grantValid: true, executable: true },
      {
        expectedStateVersion: 0,
        persist: () => { throw new Error("disk full"); },
      },
    );
  }, /disk full/);
  assert.equal(task.status, "ready");
  assert.equal(task.stateVersion, 0);

  const ok = applyTaskTransition(
    tables,
    task,
    "dispatch",
    { goalMutable: true, grantValid: true, executable: true },
    { expectedStateVersion: 0, now: 1700000000000 },
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.to, "running");
  assert.equal(ok.stateVersion, 1);
  assert.equal(task.stateVersion, 1);
});

test("side-effect ledger tracks multiple independent operations and protects unknown state", () => {
  const tables = {};
  const base = { ownerUserId: "u-1", taskId: "t-1", dispatchId: "d-1" };

  assert.equal(recordSideEffect(tables, { ...base, operationId: "op-write-file", status: "done" }).ok, true);
  assert.equal(recordSideEffect(tables, { ...base, operationId: "op-send-notice", status: "unknown" }).ok, true);
  assert.equal(aggregateSideEffectStatus(tables, base), "unknown");

  // Unknown must not be downgraded to not_started.
  const downgrade = recordSideEffect(tables, { ...base, operationId: "op-send-notice", status: "not_started" });
  assert.equal(downgrade.ok, false);
  assert.equal(downgrade.reason, "side_effect_unknown");
  assert.equal(getSideEffect(tables, { ...base, operationId: "op-write-file" }).status, "done");
});

test("registerObservation rejects same observationId with altered content or mismatched identity", () => {
  const tables = {};
  const obs = {
    observationId: "obs-123",
    ownerUserId: "u-1",
    taskId: "t-1",
    dispatchId: "d-1",
    runtimeAssignmentId: "a-1",
    botId: "bot-a",
    threadId: "bot-a-task-t-1",
    criteriaSchemaVersion: 1,
    criteriaRevision: 1,
    content: { files: [{ path: "out.txt", text: "ok" }] },
  };

  const first = registerObservation(tables, obs);
  assert.equal(first.ok, true);
  assert.equal(first.idempotent, false);

  const dup = registerObservation(tables, obs);
  assert.equal(dup.ok, true);
  assert.equal(dup.idempotent, true);
  assert.equal(dup.conflictKind, "duplicate_persisted");

  const altered = registerObservation(tables, { ...obs, content: { files: [{ path: "out.txt", text: "tampered" }] } });
  assert.equal(altered.ok, false);
  assert.equal(altered.status, 409);
  assert.equal(altered.reason, "observation_content_conflict");
  assert.equal(altered.conflictKind, "identity_mismatch");

  const crossBot = registerObservation(tables, { ...obs, botId: "bot-b" });
  assert.equal(crossBot.ok, false);
  assert.equal(crossBot.status, 409);
  assert.equal(crossBot.reason, "observation_identity_mismatch");
  assert.equal(crossBot.conflictKind, "identity_mismatch");
});

test("idempotency keys bind account, task, kind, and content for close, memory, and downstream trigger", () => {
  const tables = {};
  const k1 = computeIdempotencyKey({ ownerUserId: "u-1", taskId: "t-1", kind: "memory_write", payload: { digest: "abc" } });
  const k2 = computeIdempotencyKey({ ownerUserId: "u-2", taskId: "t-1", kind: "memory_write", payload: { digest: "abc" } });
  assert.notEqual(k1, k2);

  assert.equal(claimOnce(tables, { ownerUserId: "u-1", taskId: "t-1", kind: "task_close", payload: { dispatchId: "d-1" } }).claimed, true);
  assert.equal(claimOnce(tables, { ownerUserId: "u-1", taskId: "t-1", kind: "task_close", payload: { dispatchId: "d-1" } }).claimed, false);

  assert.equal(claimOnce(tables, { ownerUserId: "u-1", taskId: "t-1", kind: "memory_write", payload: { digest: "abc" } }).claimed, true);
  assert.equal(claimOnce(tables, { ownerUserId: "u-1", taskId: "t-1", kind: "memory_write", payload: { digest: "abc" } }).claimed, false);

  assert.equal(claimOnce(tables, { ownerUserId: "u-1", taskId: "t-1", kind: "downstream_trigger", payload: { nextTaskId: "t-2" } }).claimed, true);
  assert.equal(claimOnce(tables, { ownerUserId: "u-1", taskId: "t-1", kind: "downstream_trigger", payload: { nextTaskId: "t-2" } }).claimed, false);
});

test("classifyConflict separates duplicate, transient, stale revision, identity mismatch, and terminal", () => {
  assert.equal(classifyConflict("already_completed"), "duplicate_persisted");
  assert.equal(classifyConflict("stale_version"), "transient_conflict");
  assert.equal(classifyConflict("criteria_changed"), "stale_revision");
  assert.equal(classifyConflict("observation_content_conflict"), "identity_mismatch");
  assert.equal(classifyConflict("cancelled_wins"), "terminal_rejected");
});

test("atomicWriteJson writes durable snapshot atomically", () => {
  const dir = mkdtempSync(join(tmpdir(), "lqt-ledger-"));
  try {
    const file = join(dir, "state.json");
    atomicWriteJson(file, { stateVersion: 3, ok: true });
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { stateVersion: 3, ok: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { spawnSync } from "node:child_process";
import { confirmObservation, markObservationUnknown, releaseObservation, reserveObservation } from "./task-ledger.mjs";

test("two-phase observation receipt allows retry after 503 release and blocks concurrent in_progress", () => {
  const tables = {};
  const obs = {
    observationId: "obs-503-retry",
    ownerUserId: "u-1",
    taskId: "t-1",
    dispatchId: "d-1",
    runtimeAssignmentId: "a-1",
    botId: "bot-a",
    threadId: "bot-a-task-t-1",
    criteriaSchemaVersion: 1,
    criteriaRevision: 1,
    content: { counts: { toolCalls: 1 }, fileContents: [{ path: "a.txt", text: "hello" }] },
  };

  // Attempt 1: reserve succeeds (in_progress)
  const r1 = reserveObservation(tables, obs, 1000);
  assert.equal(r1.ok, true);
  assert.equal(r1.reserved, true);
  assert.equal(r1.record.status, "in_progress");

  // Concurrent duplicate while in_progress -> 409 transient_conflict
  const concurrent = reserveObservation(tables, obs, 1005);
  assert.equal(concurrent.ok, false);
  assert.equal(concurrent.status, 409);
  assert.equal(concurrent.reason, "observation_in_progress");
  assert.equal(concurrent.conflictKind, "transient_conflict");

  // Runtime returned 503 -> release reservation so retry can succeed
  assert.equal(releaseObservation(tables, "obs-503-retry"), true);

  // Attempt 2: reserve again, then confirm persisted receipt
  const r2 = reserveObservation(tables, obs, 1020);
  assert.equal(r2.ok, true);
  assert.equal(r2.reserved, true);
  assert.equal(confirmObservation(tables, "obs-503-retry", { dispatchId: "d-1" }, 1030).ok, true);

  // Attempt 3: duplicate after persisted -> 200 duplicate_persisted
  const dup = reserveObservation(tables, obs, 1040);
  assert.equal(dup.ok, true);
  assert.equal(dup.idempotent, true);
  assert.equal(dup.conflictKind, "duplicate_persisted");

  // Persisted record cannot be released
  assert.equal(releaseObservation(tables, "obs-503-retry"), false);
});

test("subprocess crash recovery: atomic snapshot survives abrupt child termination", () => {
  const dir = mkdtempSync(join(tmpdir(), "lqt-subproc-"));
  try {
    const snapshot = join(dir, "ledger.json");
    const script = `
      import { atomicWriteJson } from ${JSON.stringify(join(process.cwd(), "commercial/task-ledger.mjs"))};
      atomicWriteJson(${JSON.stringify(snapshot)}, {
        stateVersion: 7,
        observationId: "obs-crash-1",
        status: "persisted",
        sideEffectStatus: "unknown"
      });
      process.exit(137);
    `;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
    assert.equal(child.status, 137);
    const recovered = JSON.parse(readFileSync(snapshot, "utf8"));
    assert.equal(recovered.stateVersion, 7);
    assert.equal(recovered.observationId, "obs-crash-1");
    assert.equal(recovered.sideEffectStatus, "unknown");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("commit_unknown enters reconcile state and desktopId mismatch is rejected", () => {
  const tables = {};
  const base = {
    observationId: "obs-desktop-bind",
    ownerUserId: "u-1",
    desktopId: "desk-a",
    taskId: "t-1",
    dispatchId: "d-1",
    runtimeAssignmentId: "a-1",
    botId: "",
    threadId: "company-task-t-1",
    content: { okToolCalls: 1 },
  };
  assert.equal(reserveObservation(tables, base, 1000).reserved, true);
  assert.equal(markObservationUnknown(tables, "obs-desktop-bind", 1001).record.status, "commit_unknown");

  const retrySame = reserveObservation(tables, base, 1002);
  assert.equal(retrySame.ok, false);
  assert.equal(retrySame.needsReconcile, true);
  assert.equal(retrySame.conflictKind, "commit_unknown");

  const wrongDesktop = reserveObservation(tables, { ...base, desktopId: "desk-b" }, 1003);
  assert.equal(wrongDesktop.ok, false);
  assert.equal(wrongDesktop.conflictKind, "identity_mismatch");

  assert.equal(releaseObservation(tables, "obs-desktop-bind"), true);
  assert.equal(reserveObservation(tables, base, 1004).reserved, true);
});
