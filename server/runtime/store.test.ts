import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssignment, RuntimeStateStore } from "./store.js";
import type { Assignment, RuntimeEvent } from "./types.js";

test("memory assignment compare-and-swap rejects stale workers", () => {
  const store = new RuntimeStateStore();
  const assignment = createAssignment({ projectId: "p", title: "t", instructions: "i" });
  store.compareAndSwapAssignment;
  // Creation is an append event through the same boundary used by the runtime.
  (store as unknown as { rows: Map<string, Assignment> }).rows.set(assignment.id, assignment);
  assert.equal(store.compareAndSwapAssignment(assignment.id, 1, { status: "ready" }), true);
  assert.equal(store.compareAndSwapAssignment(assignment.id, 1, { status: "running" }), false);
  assert.equal(store.getAssignment(assignment.id)?.status, "ready");
});

test("memory execution finalization is idempotent", () => {
  const store = new RuntimeStateStore();
  const assignment = createAssignment({ projectId: "p", title: "t", instructions: "i" });
  (store as unknown as { rows: Map<string, Assignment> }).rows.set(assignment.id, assignment);
  const execution = store.createExecution({ assignmentId: assignment.id, assignmentVersion: 1, attempt: 1, idempotencyKey: "same" });
  const effect = { executionId: execution.id, assignmentId: assignment.id, key: "effect", kind: "tool.call" as const, requestDigest: "a", status: "completed" as const, evidence: {} };
  const first = store.finalizeExecution({ executionId: execution.id, outcome: "succeeded", effects: [effect] });
  const second = store.finalizeExecution({ executionId: execution.id, outcome: "succeeded", effects: [effect] });
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  assert.equal(store.listEffects().length, 1);
  assert.equal(store.getAssignment(assignment.id)?.status, "completed");
});

test("sqlite store reopens with schema, events, execution and effects intact", (t) => {
  const root = mkdtempSync(join(tmpdir(), "lingqitu-runtime-store-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const location = { kind: "sqlite" as const, path: join(root, "nested", "runtime.sqlite") };
  const store = new RuntimeStateStore(location);
  store.open();
  store.ping();
  const assignment = createAssignment({ projectId: "p", title: "t", instructions: "i" });
  const event: RuntimeEvent = { type: "assignment.created", at: new Date().toISOString(), assignment };
  store.appendEvent(event);
  store.compareAndSwapAssignment(assignment.id, 1, { status: "ready" });
  const execution = store.createExecution({ assignmentId: assignment.id, assignmentVersion: 2, attempt: 1, idempotencyKey: "persisted" });
  store.finalizeExecution({
    executionId: execution.id,
    outcome: "succeeded",
    effects: [{ executionId: execution.id, assignmentId: assignment.id, key: "persisted-effect", kind: "tool.call", requestDigest: "a", status: "completed", evidence: { stdout: "ok" } }],
    evidence: { turnId: "turn", toolCalls: [], approvals: [], artifacts: [], commands: [], observedAt: new Date().toISOString() },
  });
  store.saveCheckpoint({ executionId: execution.id, seq: 4, state: { cursor: 2 }, updatedAt: new Date().toISOString() });
  assert.equal(existsSync(location.path), true);
  store.close();

  const reopened = new RuntimeStateStore(location);
  reopened.open();
  t.after(() => reopened.close());
  assert.equal(reopened.getAssignment(assignment.id)?.status, "completed");
  assert.equal(reopened.findExecutionByIdempotencyKey("persisted")?.status, "succeeded");
  assert.equal(reopened.findEffect("persisted-effect")?.evidence.stdout, "ok");
  assert.equal(reopened.getCheckpoint(execution.id)?.state.cursor, 2);
  assert.equal(reopened.listEvents().some((row) => row.event.type === "execution.completed"), true);
  reopened.compareAndSwapAssignment(assignment.id, 3, { status: "ready" });
  assert.equal(reopened.compareAndSwapAssignment(assignment.id, 3, { status: "running" }), false);
  assert.equal(reopened.createDependency({ id: "dep", assignmentId: assignment.id, dependsOnAssignmentId: "missing", kind: "finish_to_start", createdAt: new Date().toISOString() }), false);
});

test("sqlite finalization commits effects and projections exactly once", (t) => {
  const root = mkdtempSync(join(tmpdir(), "lingqitu-runtime-finalize-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new RuntimeStateStore({ kind: "sqlite", path: join(root, "runtime.sqlite") });
  store.open();
  t.after(() => store.close());
  const assignment = createAssignment({ projectId: "p", title: "t", instructions: "i" });
  store.appendEvent({ type: "assignment.created", at: new Date().toISOString(), assignment });
  const execution = store.createExecution({ assignmentId: assignment.id, assignmentVersion: 1, attempt: 1 });
  const input = {
    executionId: execution.id,
    outcome: "succeeded" as const,
    effects: [{ executionId: execution.id, assignmentId: assignment.id, key: "unique-effect", kind: "file.write" as const, requestDigest: "a", status: "completed" as const, evidence: {} }],
  };
  assert.equal(store.finalizeExecution(input).replayed, false);
  assert.equal(store.finalizeExecution(input).replayed, true);
  assert.equal(store.listEffects().length, 1);
  assert.equal(store.listEvents().filter((row) => row.event.type === "execution.completed").length, 1);
  assert.equal(store.getAssignment(assignment.id)?.status, "completed");
});

test("malformed runtime evidence is rejected instead of becoming completion proof", () => {
  const root = mkdtempSync(join(tmpdir(), "lingqitu-runtime-evidence-"));
  const store = new RuntimeStateStore({ kind: "sqlite", path: join(root, "runtime.sqlite") });
  store.open();
  const assignment = createAssignment({ projectId: "p", title: "t", instructions: "i" });
  store.appendEvent({ type: "assignment.created", at: new Date().toISOString(), assignment });
  const execution = store.createExecution({ assignmentId: assignment.id, assignmentVersion: 1, attempt: 1 });
  try {
    assert.throws(() => store.finalizeExecution({
      executionId: execution.id,
      outcome: "succeeded",
      effects: [],
      evidence: { turnId: "assistant-claims-success", observedAt: new Date().toISOString() },
    }));
    assert.equal(store.getExecution(execution.id)?.status, "queued");
    assert.equal(store.getAssignment(assignment.id)?.status, "pending");
    const validEvidence = {
      turnId: "turn-1", observedAt: new Date().toISOString(), approvals: [],
      toolCalls: [{ callId: "c", toolName: "file.read", argsDigest: "a", resultDigest: "r", ok: true, startedAt: "a", finishedAt: "b" }],
      artifacts: [{ path: "out.txt", kind: "file" }], commands: [{ command: "node --version", exitCode: 0 }],
      commandResults: [{ command: "node --version", exitCode: 0, stdout: "v24.0.0" }],
    };
    store.finalizeExecution({ executionId: execution.id, outcome: "succeeded", effects: [], evidence: validEvidence });
    const event = store.listEvents().find((row) => row.event.type === "execution.completed");
    assert.equal(event?.event.type === "execution.completed" && event.event.evidence?.turnId, "turn-1");
    assert.equal(event?.event.type === "execution.completed" && event.event.evidence?.commandResults?.[0]?.stdout, "v24.0.0");
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("dependent assignments require an existing dependency and record approval facts", () => {
  const store = new RuntimeStateStore();
  const parent = createAssignment({ projectId: "p", title: "parent", instructions: "i" });
  const child = createAssignment({ projectId: "p", title: "child", instructions: "i" });
  const rows = (store as unknown as { rows: Map<string, Assignment> }).rows;
  rows.set(parent.id, parent);
  rows.set(child.id, child);
  assert.equal(store.createDependency({ id: "d", assignmentId: child.id, dependsOnAssignmentId: parent.id, kind: "finish_to_start", createdAt: new Date().toISOString() }), true);
  assert.equal(store.createDependency({ id: "missing", assignmentId: child.id, dependsOnAssignmentId: "not-there", kind: "finish_to_start", createdAt: new Date().toISOString() }), false);
  const execution = store.createExecution({ assignmentId: child.id, assignmentVersion: 1, attempt: 1, approvalState: "pending" });
  store.appendEvent({ type: "approval.requested", at: new Date().toISOString(), executionId: execution.id, assignmentId: child.id, reason: "side effect" });
  store.appendEvent({ type: "approval.decided", at: new Date().toISOString(), executionId: execution.id, assignmentId: child.id, decision: "approved", by: "owner" });
  assert.equal(store.getExecution(execution.id)?.approvalState, "pending");
  assert.equal(store.listEvents().filter((row) => row.event.type.startsWith("approval.")).length, 2);
});
