import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { routeCoreAgent } from "./core-agent.mjs";
import { setCoreRuntimePort, setRuntimeRoot, setRuntimeToolHost, routeOrchestration } from "./orchestration.mjs";
import * as coreDispatch from "../server/core-dispatch.ts";

const INTERRUPTED = "这一步中断了，没有再次执行。";
const NOT_CONFIRMED = "这一步还没有点头。";

/** Serialized snapshot of the persisted business state a read must never change. */
function snapshotState(tables) {
  const pick = (map) => JSON.stringify([...(map?.entries?.() ?? [])].sort(([a], [b]) => String(a).localeCompare(String(b))));
  return {
    tasks: pick(tables.coreTasks),
    dispatches: pick(tables.coreDispatches),
    audit: pick(tables.coreAudit),
    memories: pick(tables.coreMemories),
  };
}

function world(now = 1) {
  const user = { id: crypto.randomUUID() };
  const other = { id: crypto.randomUUID() };
  const tables = {
    coreAgents: new Map(),
    goals: new Map(),
    milestones: new Map(),
    coreTasks: new Map(),
    conversations: new Map(),
    desktops: new Map(),
    localExecutions: new Map(),
    coreDispatches: new Map(),
    coreGrants: new Map(),
    coreAudit: new Map(),
    coreInventories: new Map(),
    coreHolds: new Map(),
  };
  const made = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "整理周报",
    description: "把这周做过的事收成一篇",
    successCriteria: "每件事都能对上",
    tasks: [{ title: "收集材料", brief: "列出事项", doneWhen: "有来源" }],
  }, user, tables, now);
  return { user, other, tables, goal: made.body.goal, task: made.body.goal.tasks[0] };
}

function paired(tables, user) {
  tables.desktops.set("desk-1", { id: "desk-1", accountId: user.id, tokenHash: "abc" });
  tables.localExecutions.set(user.id, { enabled: true, confirmed: true });
}

async function settle(account, tables, task) {
  const deadline = Date.now() + 5000;
  let seen = await routeOrchestration("GET", `/api/core-agent/tasks/${task.id}/execution`, {}, account, tables, Date.now());
  while (seen.body.task?.status === "running" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    seen = await routeOrchestration("GET", `/api/core-agent/tasks/${task.id}/execution`, {}, account, tables, Date.now());
  }
  return seen;
}

test("a goal keeps an explainable follow-up record across one completion and one failure", async () => {
  const root = mkdtempSync(join(tmpdir(), "follow-up-failure-"));
  setRuntimeRoot(root);
  setCoreRuntimePort(coreDispatch);
  const { user, other, tables, goal, task } = world();
  paired(tables, user);
  const account = { user, surface: "web" };
  const second = routeCoreAgent("POST", `/api/core-agent/goals/${goal.id}/tasks`, {
    title: "写成稿件", brief: "把材料写成一篇", doneWhen: "成稿",
  }, user, tables, 2).body.task;
  let executions = 0;
  setRuntimeToolHost(async ({ taskId }) => {
    executions += 1;
    if (taskId === second.id) throw new Error("tool broke");
    return { evidence: { toolCalls: 1, okToolCalls: 1, commands: 0, filesChanged: [`tasks/${task.id}.txt`] } };
  });
  try {
    const stranger = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up`, {}, { user: other, surface: "web" }, tables, 3);
    assert.equal(stranger.status, 404);

    const grantOne = await routeOrchestration("POST", "/api/core-agent/grants", {
      capability: "desktop-runtime", action: "work", resourceScope: `tasks/${task.id}.txt`, decisionMode: "auto",
    }, account, tables, 4);
    assert.equal(grantOne.status, 200);
    const first = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, 5);
    assert.equal(first.body.decided, "allowed");
    assert.equal((await settle(account, tables, task)).body.task.status, "completed");

    const grantTwo = await routeOrchestration("POST", "/api/core-agent/grants", {
      capability: "desktop-runtime", action: "work", resourceScope: `tasks/${second.id}.txt`, decisionMode: "auto",
    }, account, tables, 6);
    assert.equal(grantTwo.status, 200);
    await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, 7);
    assert.equal((await settle(account, tables, second)).body.task.status, "failed");
    assert.equal(executions, 2);

    // Another goal's own decision must not leak into this goal's follow-up record.
    const otherGoal = routeCoreAgent("POST", "/api/core-agent/goals", {
      title: "另一件事", description: "不相干", successCriteria: "做完",
      tasks: [{ title: "别的步骤", brief: "别的内容", doneWhen: "做完" }],
    }, user, tables, 8).body.goal;
    await routeOrchestration("POST", `/api/core-agent/goals/${otherGoal.id}/decide`, {}, account, tables, 9);

    const seen = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up`, {}, account, tables, 10);
    assert.equal(seen.status, 200);
    assert.equal(seen.body.ok, true);
    const followUp = seen.body.followUp;
    assert.ok(followUp.at);
    assert.equal(followUp.decideable, false);

    // The legacy-counts completion is shown as observed work, not verified acceptance.
    const doneTask = seen.body.goal.tasks.find((row) => row.id === task.id);
    assert.equal(doneTask.status, "completed");
    assert.equal(doneTask.stateSemantics.completion.basis, "legacy_execution_counts");
    assert.equal(doneTask.stateSemantics.completion.verified, false);
    const failedTask = seen.body.goal.tasks.find((row) => row.id === second.id);
    assert.equal(failedTask.status, "failed");

    // One failure leaves one stop with an explainable next step.
    assert.equal(followUp.attention.length, 1);
    assert.equal(followUp.attention[0].kind, "failed");
    assert.equal(followUp.attention[0].taskId, second.id);
    assert.equal(followUp.next.kind, "blocked");
    assert.equal(followUp.next.reason, "执行没有完成。恢复方式还没有决定。");
    assert.equal(followUp.next.taskId, second.id);

    // The record crosses both steps, scoped to this goal, with no brief text.
    const targets = new Set([`goal:${goal.id}`, `task:${task.id}`, `task:${second.id}`]);
    assert.ok(followUp.records.length >= 2);
    for (const row of followUp.records) assert.ok(targets.has(row.targetRef), row.targetRef);
    assert.equal(JSON.stringify(followUp.records).includes("列出事项"), false);
    assert.equal(JSON.stringify(followUp.records).includes(otherGoal.tasks[0].id), false);
    const completed = followUp.records.find((row) => row.targetRef === `task:${task.id}` && row.decision === "completed");
    assert.ok(completed);
    assert.equal(completed.verified, false);
    const failed = followUp.records.find((row) => row.targetRef === `task:${second.id}` && row.decision === "failed");
    assert.ok(failed);
    assert.equal(failed.verified, false);
  } finally {
    setRuntimeToolHost(null);
    coreDispatch.closeDispatchRuntimes();
  }
});

test("an interrupted step without a runtime record is shown blocked with its reason", async () => {
  const root = mkdtempSync(join(tmpdir(), "follow-up-interrupt-"));
  setRuntimeRoot(root);
  setCoreRuntimePort(coreDispatch);
  const { user, other, tables, goal, task } = world();
  paired(tables, user);
  const account = { user, surface: "web" };
  try {
    const row = tables.coreTasks.get(task.id);
    row.status = "running";
    row.updatedAt = new Date(2).toISOString();
    tables.coreDispatches.set("dispatch-lost", {
      id: "dispatch-lost",
      taskId: task.id,
      ownerUserId: user.id,
      capabilityId: "desktop-runtime",
      action: "work",
      resourceScope: `tasks/${task.id}.txt`,
      runtimeAssignmentId: "missing-assignment",
      location: "local",
      issuedBy: "runtime",
      verified: false,
      runtimeStatus: "running",
      sideEffect: "pending",
      evidence: null,
      createdAt: new Date(2).toISOString(),
      correlationId: crypto.randomUUID(),
    });

    // GET is read-only: it must not reconcile, mutate, or audit, even repeatedly.
    const before = snapshotState(tables);
    const first = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up`, {}, account, tables, 3);
    assert.equal(first.status, 200);
    const again = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up`, {}, account, tables, 4);
    assert.equal(again.status, 200);
    assert.deepEqual(snapshotState(tables), before);
    // Without reconciliation the stored running state is shown as stored.
    assert.equal(tables.coreTasks.get(task.id).status, "running");
    assert.equal(first.body.followUp.next.kind, "await_evidence");

    // The reconcile path is not the read path: routing must tell them apart.
    const wrongMethod = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up/reconcile`, {}, account, tables, 5);
    assert.equal(wrongMethod.status, 404);
    assert.deepEqual(snapshotState(tables), before);

    // POST reconcile is the explicit operation: a step without any runtime record
    // cannot stay running — it falls to blocked with a reason, and the audit is kept.
    const reconciled = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/follow-up/reconcile`, {}, account, tables, 6);
    assert.equal(reconciled.status, 200);
    assert.equal(tables.coreTasks.get(task.id).status, "blocked");
    const audited = [...tables.coreAudit.values()].find((item) => item?.targetRef === `task:${task.id}` && item.decision === "blocked");
    assert.ok(audited);
    assert.equal(audited.action, "work");

    const seen = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up`, {}, account, tables, 7);
    assert.equal(seen.status, 200);
    const followUp = seen.body.followUp;
    assert.equal(followUp.attention.length, 1);
    assert.equal(followUp.attention[0].kind, "blocked");
    assert.equal(followUp.attention[0].reason, INTERRUPTED);
    assert.equal(followUp.next.kind, "blocked");
    assert.equal(followUp.next.reason, INTERRUPTED);
    assert.equal(followUp.next.taskId, task.id);
    const recorded = followUp.records.find((item) => item.targetRef === `task:${task.id}` && item.decision === "blocked");
    assert.ok(recorded);
    assert.equal(recorded.verified, false);
    assert.equal(JSON.stringify(followUp.records).includes("列出事项"), false);

    const stranger = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up`, {}, { user: other, surface: "web" }, tables, 8);
    assert.equal(stranger.status, 404);
    const strangerReconcile = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/follow-up/reconcile`, {}, { user: other, surface: "web" }, tables, 9);
    assert.equal(strangerReconcile.status, 404);
  } finally {
    setRuntimeToolHost(null);
    coreDispatch.closeDispatchRuntimes();
  }
});

test("polling the follow-up view never persists a side effect", async () => {
  const root = mkdtempSync(join(tmpdir(), "follow-up-readonly-"));
  setRuntimeRoot(root);
  setCoreRuntimePort(coreDispatch);
  const { user, tables, goal, task } = world();
  paired(tables, user);
  const account = { user, surface: "web" };
  let executions = 0;
  setRuntimeToolHost(async () => {
    executions += 1;
    return { evidence: { toolCalls: 1, okToolCalls: 1, commands: 0, filesChanged: [] } };
  });
  try {
    const grant = await routeOrchestration("POST", "/api/core-agent/grants", {
      capability: "desktop-runtime", action: "work", resourceScope: `tasks/${task.id}.txt`, decisionMode: "auto",
    }, account, tables, 2);
    assert.equal(grant.status, 200);

    // Repeated reads of a granted, ready step: the classic page-refresh/polling case.
    const before = snapshotState(tables);
    for (let round = 0; round < 3; round += 1) {
      const seen = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up`, {}, account, tables, 3 + round);
      assert.equal(seen.status, 200);
      assert.equal(seen.body.ok, true);
      assert.equal(seen.body.followUp.decideable, true);
    }
    assert.deepEqual(snapshotState(tables), before);
    // Reading never dispatches or executes anything by itself.
    assert.equal(executions, 0);
    assert.equal(tables.coreDispatches.size, 0);
  } finally {
    setRuntimeToolHost(null);
    coreDispatch.closeDispatchRuntimes();
  }
});

test("a nod stop, a granted auto step, and a finished goal each read clearly", async () => {
  const root = mkdtempSync(join(tmpdir(), "follow-up-decide-"));
  setRuntimeRoot(root);
  setCoreRuntimePort(coreDispatch);
  const { user, other, tables, goal, task } = world();
  paired(tables, user);
  const account = { user, surface: "web" };
  let executions = 0;
  setRuntimeToolHost(async () => {
    executions += 1;
    return { evidence: { toolCalls: 1, okToolCalls: 1, commands: 0, filesChanged: [] } };
  });
  try {
    const full = await routeOrchestration("POST", "/api/core-agent/grants", {
      capability: "local-computer", action: "delete", resourceScope: `tasks/${task.id}.txt`, decisionMode: "full",
    }, account, tables, 2);
    assert.equal(full.status, 200);

    const waiting = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up`, {}, account, tables, 3);
    assert.equal(waiting.status, 200);
    assert.equal(waiting.body.followUp.decideable, false);
    assert.equal(waiting.body.followUp.attention.length, 1);
    assert.equal(waiting.body.followUp.attention[0].kind, "confirm");
    assert.equal(waiting.body.followUp.attention[0].reason, NOT_CONFIRMED);
    assert.equal(waiting.body.followUp.next.kind, "confirm");
    assert.equal(waiting.body.followUp.next.reason, NOT_CONFIRMED);
    assert.equal(waiting.body.followUp.next.taskId, task.id);
    assert.equal(executions, 0);
    assert.equal(tables.coreDispatches.size, 0);

    const revoked = await routeOrchestration("POST", `/api/core-agent/grants/${full.body.grant.id}/revoke`, {}, account, tables, 4);
    assert.equal(revoked.status, 200);
    const auto = await routeOrchestration("POST", "/api/core-agent/grants", {
      capability: "desktop-runtime", action: "work", resourceScope: `tasks/${task.id}.txt`, decisionMode: "auto",
    }, account, tables, 5);
    assert.equal(auto.status, 200);

    const ready = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up`, {}, account, tables, 6);
    assert.equal(ready.status, 200);
    // A granted, available step needs no attention: the core agent can decide on its own.
    assert.deepEqual(ready.body.followUp.attention, []);
    assert.equal(ready.body.followUp.decideable, true);
    assert.equal(ready.body.followUp.next, null);
    assert.equal(executions, 0);

    const decided = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, 7);
    assert.equal(decided.body.decided, "allowed");
    assert.equal((await settle(account, tables, task)).body.task.status, "completed");
    assert.equal(executions, 1);

    const finished = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up`, {}, account, tables, 8);
    assert.equal(finished.status, 200);
    assert.deepEqual(finished.body.followUp.attention, []);
    assert.equal(finished.body.followUp.decideable, false);
    assert.equal(finished.body.followUp.next.kind, "done");
    assert.equal(finished.body.followUp.next.reason, "这个目标下没有要继续的步骤。");
    assert.ok(finished.body.followUp.records.some((row) => row.targetRef === `task:${task.id}` && row.decision === "completed"));

    const stranger = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up`, {}, { user: other, surface: "web" }, tables, 9);
    assert.equal(stranger.status, 404);
  } finally {
    setRuntimeToolHost(null);
    coreDispatch.closeDispatchRuntimes();
  }
});
