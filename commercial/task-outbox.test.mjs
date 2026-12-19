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

import { replayDesktopOutbox, reportRuntimeEvidence, resetDesktopEvidence } from "./desktop-evidence.mjs";

test("S2-F2: reportRuntimeEvidence persists to outbox on 503 and replayDesktopOutbox enforces account isolation", async () => {
  resetDesktopEvidence();
  const dir = mkdtempSync(join(tmpdir(), "lqt-f2-replay-"));
  try {
    const outboxFile = join(dir, "desktop-outbox.json");
    const token = "a".repeat(43);
    const taskId = "11111111-1111-4111-8111-111111111111";

    // First send fails with 503 -> entry stays pending in outbox
    const failed = await reportRuntimeEvidence({
      taskId,
      ownerUserId: "u-owner-1",
      action: "work",
      token,
      payOrigin: "http://127.0.0.1:4321",
      outboxPath: outboxFile,
      observation: { tools: [{ itemId: "tool-1", ok: true, name: "write_file" }], files: ["out.txt"] },
      fetchImpl: async () => ({ status: 503, json: async () => ({}) }),
    });
    assert.equal(failed.ok, false);
    assert.equal(pendingOutbox(outboxFile).length, 1);

    // Different account must NOT replay previous account's entry
    const wrongAccount = await replayDesktopOutbox(outboxFile, {
      ownerUserId: "u-other-2",
      token,
      payOrigin: "http://127.0.0.1:4321",
      fetchImpl: async () => { throw new Error("must not send for wrong account"); },
    });
    assert.equal(wrongAccount.replayed, 0);
    assert.equal(wrongAccount.remaining, 1);

    // Same account replays after recovery and removes on persisted 200 ACK
    const replayed = await replayDesktopOutbox(outboxFile, {
      ownerUserId: "u-owner-1",
      token,
      payOrigin: "http://127.0.0.1:4321",
      fetchImpl: async () => ({ status: 200, json: async () => ({ ok: true, persisted: true, performed: false }) }),
    });
    assert.equal(replayed.ok, true);
    assert.equal(replayed.replayed, 1);
    assert.equal(replayed.remaining, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("S2-F supplement: plain ok:true does not settle outbox and replay requires ownerUserId", async () => {
  resetDesktopEvidence();
  const dir = mkdtempSync(join(tmpdir(), "lqt-f2-strict-ack-"));
  try {
    const outboxFile = join(dir, "desktop-outbox.json");
    const token = "b".repeat(43);
    const taskId = "22222222-2222-4222-8222-222222222222";

    // Plain ok:true without persisted:true or duplicate_persisted must NOT settle the outbox entry
    await reportRuntimeEvidence({
      taskId,
      ownerUserId: "u-owner-1",
      action: "work",
      token,
      payOrigin: "http://127.0.0.1:4321",
      outboxPath: outboxFile,
      observation: { tools: [{ itemId: "tool-2", ok: true, name: "write_file" }], files: ["b.txt"] },
      fetchImpl: async () => ({ status: 200, json: async () => ({ ok: true, performed: false }) }),
    });
    assert.equal(pendingOutbox(outboxFile).length, 1);

    // Missing ownerUserId must refuse replay
    const missingOwner = await replayDesktopOutbox(outboxFile, {
      token,
      payOrigin: "http://127.0.0.1:4321",
      fetchImpl: async () => { throw new Error("must not send without ownerUserId"); },
    });
    assert.equal(missingOwner.ok, false);
    assert.equal(missingOwner.reason, "owner_required");
    assert.equal(missingOwner.remaining, 1);

    // Replay receiving plain ok:true without persisted:true keeps entry pending and replayed === 0
    const unackedReplay = await replayDesktopOutbox(outboxFile, {
      ownerUserId: "u-owner-1",
      token,
      payOrigin: "http://127.0.0.1:4321",
      fetchImpl: async () => ({ status: 200, json: async () => ({ ok: true, performed: false }) }),
    });
    assert.equal(unackedReplay.replayed, 0);
    assert.equal(unackedReplay.remaining, 1);

    // Replay receiving duplicate_persisted settles cleanly
    const dupReplay = await replayDesktopOutbox(outboxFile, {
      ownerUserId: "u-owner-1",
      token,
      payOrigin: "http://127.0.0.1:4321",
      fetchImpl: async () => ({ status: 200, json: async () => ({ ok: true, persisted: true, conflictKind: "duplicate_persisted" }) }),
    });
    assert.equal(dupReplay.ok, true);
    assert.equal(dupReplay.replayed, 1);
    assert.equal(dupReplay.remaining, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
