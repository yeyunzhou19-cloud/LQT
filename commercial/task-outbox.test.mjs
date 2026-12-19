import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { enqueueOutbox, loadOutbox, pendingOutbox, settleOutboxEntry } from "./task-outbox.mjs";

test("outbox persists validated payloads across reloads and rejects conflicting observationId", () => {
  const dir = mkdtempSync(join(tmpdir(), "lqt-outbox-"));
  try {
    const file = join(dir, "outbox.json");
    const first = enqueueOutbox(file, {
      observationId: "obs-1",
      ownerUserId: "u-1",
      taskId: "t-1",
      dispatchId: "d-1",
      runtimeAssignmentId: "a-1",
      payload: { fileContents: [{ path: "report.txt", text: "verified body" }] },
    }, 1000);
    assert.equal(first.ok, true);
    assert.equal(first.idempotent, false);

    // Same id, same payload -> idempotent
    const dup = enqueueOutbox(file, {
      observationId: "obs-1",
      ownerUserId: "u-1",
      taskId: "t-1",
      dispatchId: "d-1",
      runtimeAssignmentId: "a-1",
      payload: { fileContents: [{ path: "report.txt", text: "verified body" }] },
    }, 1001);
    assert.equal(dup.ok, true);
    assert.equal(dup.idempotent, true);

    // Same id, altered payload -> rejected
    const bad = enqueueOutbox(file, {
      observationId: "obs-1",
      ownerUserId: "u-1",
      taskId: "t-1",
      dispatchId: "d-1",
      runtimeAssignmentId: "a-1",
      payload: { fileContents: [{ path: "report.txt", text: "tampered" }] },
    }, 1002);
    assert.equal(bad.ok, false);
    assert.equal(bad.conflictKind, "identity_mismatch");

    const pending = pendingOutbox(file, 1500);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].payload.fileContents[0].text, "verified body");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("settleOutboxEntry handles classified 409 outcomes instead of deleting blindly", () => {
  const dir = mkdtempSync(join(tmpdir(), "lqt-outbox-settle-"));
  try {
    const file = join(dir, "outbox.json");
    for (const id of ["dup", "tmp", "stale", "bad", "term"]) {
      enqueueOutbox(file, { observationId: id, ownerUserId: "u-1", taskId: "t-1", payload: { id } }, 1000);
    }

    assert.equal(settleOutboxEntry(file, "dup", { conflictKind: "duplicate_persisted" }).action, "acked_and_removed");
    assert.equal(settleOutboxEntry(file, "tmp", { reason: "stale_version" }).action, "retained_for_reconcile");
    assert.equal(settleOutboxEntry(file, "stale", { reason: "criteria_changed" }).action, "stopped_audit_kept");
    assert.equal(settleOutboxEntry(file, "bad", { reason: "observation_content_conflict" }).action, "quarantined_security_event");
    assert.equal(settleOutboxEntry(file, "term", { reason: "cancelled_wins" }).action, "archived_with_reason");

    const rows = new Map(loadOutbox(file).map((r) => [r.observationId, r]));
    assert.equal(rows.has("dup"), false);
    assert.equal(rows.get("tmp").status, "pending");
    assert.equal(rows.get("tmp").attempts, 1);
    assert.equal(rows.get("stale").status, "stale_stopped");
    assert.equal(rows.get("stale").payload, undefined);
    assert.equal(rows.get("bad").status, "quarantined");
    assert.equal(rows.get("term").status, "archived_rejected");
    assert.equal(rows.get("term").payload, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
