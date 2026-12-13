import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { routeCoreAgent } from "./core-agent.mjs";
import { setCoreRuntimePort, setRuntimeRoot, setRuntimeToolHost, routeOrchestration } from "./orchestration.mjs";
import * as coreDispatch from "../server/core-dispatch.ts";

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
  return { user, other, tables, goal: made.body.goal, task: made.body.goal.tasks[0], agentId: made.body.coreAgent.id };
}

function paired(tables, user) {
  tables.desktops.set("desk-1", { id: "desk-1", accountId: user.id, tokenHash: "abc" });
  tables.localExecutions.set(user.id, { enabled: true, confirmed: true });
}

function decideRows(tables, userId) {
  return [...tables.coreAudit.values()].filter((row) => row?.ownerUserId === userId && String(row.actorRef || "").startsWith("core-agent:"));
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

test("a granted step is dispatched by the core agent and leaves an allowed sample", async () => {
  const root = mkdtempSync(join(tmpdir(), "core-decide-"));
  setRuntimeRoot(root);
  setCoreRuntimePort(coreDispatch);
  const { user, other, tables, goal, task, agentId } = world();
  paired(tables, user);
  const account = { user, surface: "web" };
  let executions = 0;
  setRuntimeToolHost(async () => {
    executions += 1;
    return { evidence: { toolCalls: 1, okToolCalls: 1, commands: 0, filesChanged: [`tasks/${task.id}.txt`] } };
  });
  try {
    const shaped = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {
      choices: [{ message: { role: "assistant", content: "下一步做收集材料" } }],
    }, account, tables, 2);
    assert.equal(shaped.status, 400);
    assert.equal(shaped.body.message, "模型回复不能把目标标成完成。");
    assert.equal(executions, 0);

    const stranger = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, { user: other, surface: "web" }, tables, 2);
    assert.equal(stranger.status, 404);

    const granted = await routeOrchestration("POST", "/api/core-agent/grants", {
      capability: "desktop-runtime",
      action: "work",
      resourceScope: `tasks/${task.id}.txt`,
      decisionMode: "auto",
    }, account, tables, 3);
    assert.equal(granted.status, 200);

    const decided = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, 4);
    assert.equal(decided.status, 200);
    assert.equal(decided.body.decided, "allowed");
    const settled = await settle(account, tables, task);
    assert.equal(settled.body.task.status, "completed");
    assert.equal(executions, 1);

    const rows = decideRows(tables, user.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].decision, "allowed");
    assert.equal(rows[0].actorRef, `core-agent:${agentId}`);
    assert.equal(rows[0].targetRef, `task:${task.id}`);

    const samples = await routeOrchestration("GET", "/api/core-agent/decisions", {}, account, tables, 5);
    assert.equal(samples.status, 200);
    const allowed = samples.body.decisions.find((row) => row.category === "allowed");
    assert.ok(allowed);
    assert.equal(allowed.capability, "desktop-runtime");
    assert.equal(allowed.action, "work");
    assert.equal(JSON.stringify(samples.body).includes("列出事项"), false);
    const othersSamples = await routeOrchestration("GET", "/api/core-agent/decisions", {}, { user: other, surface: "web" }, tables, 5);
    assert.deepEqual(othersSamples.body.decisions, []);

    const done = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, 6);
    assert.equal(done.status, 200);
    assert.equal(done.body.decided, "done");
    assert.equal(executions, 1);
  } finally {
    setRuntimeToolHost(null);
    coreDispatch.closeDispatchRuntimes();
  }
});

test("granted spend and delete still stop for a nod, and full is not a nod", async () => {
  const root = mkdtempSync(join(tmpdir(), "core-decide-nod-"));
  setRuntimeRoot(root);
  setCoreRuntimePort(coreDispatch);
  const { user, tables, agentId } = world();
  paired(tables, user);
  const account = { user, surface: "web" };
  let executions = 0;
  setRuntimeToolHost(async () => {
    executions += 1;
    return { evidence: { toolCalls: 1, okToolCalls: 1, commands: 0, filesChanged: [] } };
  });
  try {
    const first = routeCoreAgent("GET", "/api/core-agent", {}, user, tables, 2).body.coreAgent.goals[0];
    const goalA = first.id;
    const taskA = first.tasks[0].id;
    const madeB = routeCoreAgent("POST", "/api/core-agent/goals", {
      title: "采购",
      description: "买一份素材",
      successCriteria: "有订单号",
      tasks: [{ title: "下单", brief: "支付一份素材", doneWhen: "支付成功" }],
    }, user, tables, 3);
    const goalB = madeB.body.goal.id;
    const taskB = madeB.body.goal.tasks[0].id;

    for (const [capability, action, scope] of [
      ["local-computer", "delete", `tasks/${taskA}.txt`],
      ["company-hosted-chat", "spend", `tasks/${taskB}.txt`],
    ]) {
      const granted = await routeOrchestration("POST", "/api/core-agent/grants", {
        capability, action, resourceScope: scope, decisionMode: "full",
      }, account, tables, 4);
      assert.equal(granted.status, 200);
    }

    for (const [goalId, taskId, action] of [[goalA, taskA, "delete"], [goalB, taskB, "spend"]]) {
      const decided = await routeOrchestration("POST", `/api/core-agent/goals/${goalId}/decide`, {}, account, tables, 5);
      assert.equal(decided.status, 200);
      assert.equal(decided.body.decided, "confirm");
      assert.equal(decided.body.performed, false);
      assert.equal(decided.body.task.status, "ready");
      assert.equal(decided.body.notify.kind, "needs_approval");
      const again = await routeOrchestration("POST", `/api/core-agent/goals/${goalId}/decide`, {}, account, tables, 6);
      assert.equal(again.body.decided, "confirm");
      assert.equal(tables.coreTasks.get(taskId).status, "ready");
      assert.equal(tables.coreHolds.has(taskId), false);
      const rows = decideRows(tables, user.id).filter((row) => row.targetRef === `task:${taskId}` && row.action === action);
      assert.equal(rows.length, 2);
      assert.ok(rows.every((row) => row.decision === "needs_approval" && row.actorRef === `core-agent:${agentId}`));
    }
    assert.equal(executions, 0);
    assert.equal(tables.coreDispatches.size, 0);

    const samples = await routeOrchestration("GET", "/api/core-agent/decisions", {}, account, tables, 7);
    const stopped = samples.body.decisions.filter((row) => row.category === "stopped");
    assert.equal(stopped.length, 4);
    assert.ok(stopped.every((row) => row.decision === "needs_approval"));
  } finally {
    setRuntimeToolHost(null);
    coreDispatch.closeDispatchRuntimes();
  }
});

test("a revoked grant stops the replay, an expired grant asks again, and later turns never widen", async () => {
  const root = mkdtempSync(join(tmpdir(), "core-decide-revoke-"));
  setRuntimeRoot(root);
  setCoreRuntimePort(coreDispatch);
  const { user, tables, goal, task } = world();
  paired(tables, user);
  const account = { user, surface: "web" };
  const added = routeCoreAgent("POST", `/api/core-agent/goals/${goal.id}/tasks`, {
    title: "第二项", brief: "第二件事", doneWhen: "做完",
  }, user, tables, 2).body.task;
  const third = routeCoreAgent("POST", `/api/core-agent/goals/${goal.id}/tasks`, {
    title: "第三项", brief: "第三件事", doneWhen: "做完",
  }, user, tables, 3).body.task;
  let executions = 0;
  setRuntimeToolHost(async () => {
    executions += 1;
    return { evidence: { toolCalls: 1, okToolCalls: 1, commands: 0, filesChanged: [] } };
  });
  try {
    const grantOne = await routeOrchestration("POST", "/api/core-agent/grants", {
      capability: "desktop-runtime", action: "work", resourceScope: `tasks/${task.id}.txt`, decisionMode: "auto",
    }, account, tables, 4);
    assert.equal(grantOne.status, 200);
    const allowed = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, 5);
    assert.equal(allowed.body.decided, "allowed");
    assert.equal((await settle(account, tables, task)).body.task.status, "completed");
    assert.equal(executions, 1);

    const grantTwo = await routeOrchestration("POST", "/api/core-agent/grants", {
      capability: "desktop-runtime", action: "work", resourceScope: `tasks/${added.id}.txt`, decisionMode: "auto",
    }, account, tables, 6);
    assert.equal(grantTwo.status, 200);
    const revokedRow = await routeOrchestration("POST", `/api/core-agent/grants/${grantTwo.body.grant.id}/revoke`, {}, account, tables, 7);
    assert.equal(revokedRow.status, 200);
    const dispatchesBefore = tables.coreDispatches.size;
    for (const later of [8, 800, 8000]) {
      const replay = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, later);
      assert.equal(replay.status, 403);
      assert.equal(replay.body.decided, "revoked");
      assert.equal(replay.body.message, "这项授权已经撤销。");
      assert.equal(replay.body.task.status, "ready");
      assert.equal(tables.coreDispatches.size, dispatchesBefore);
      assert.equal(executions, 1);
    }
    const revokedRows = decideRows(tables, user.id).filter((row) => row.decision === "revoked");
    assert.equal(revokedRows.length, 3);
    const samples = await routeOrchestration("GET", "/api/core-agent/decisions", {}, account, tables, 8001);
    assert.ok(samples.body.decisions.some((row) => row.category === "revoked" && row.targetRef === `task:${added.id}`));

    const reGranted = await routeOrchestration("POST", "/api/core-agent/grants", {
      capability: "desktop-runtime", action: "work", resourceScope: `tasks/${added.id}.txt`, decisionMode: "auto",
    }, account, tables, 8002);
    assert.equal(reGranted.status, 200);
    const reAllowed = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, 8003);
    assert.equal(reAllowed.body.decided, "allowed");
    assert.equal((await settle(account, tables, added)).body.task.status, "completed");
    assert.equal(executions, 2);

    const expiring = await routeOrchestration("POST", "/api/core-agent/grants", {
      capability: "desktop-runtime", action: "work", resourceScope: `tasks/${third.id}.txt`, decisionMode: "full",
      expiresAt: new Date(9000).toISOString(),
    }, account, tables, 8004);
    assert.equal(expiring.status, 200);
    const expired = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, 9001);
    assert.equal(expired.status, 200);
    assert.equal(expired.body.decided, "authorize");
    assert.equal(expired.body.performed, false);
    assert.equal(tables.coreTasks.get(third.id).status, "ready");
    assert.equal(executions, 2);
    const blockedRows = decideRows(tables, user.id).filter((row) => row.decision === "blocked" && row.targetRef === `task:${third.id}`);
    assert.equal(blockedRows.length, 1);
  } finally {
    setRuntimeToolHost(null);
    coreDispatch.closeDispatchRuntimes();
  }
});

test("a step without a grant asks for authorization, and an offline capability never reports done", async () => {
  const root = mkdtempSync(join(tmpdir(), "core-decide-scope-"));
  setRuntimeRoot(root);
  setCoreRuntimePort(coreDispatch);
  const { user, tables, goal, task } = world();
  const account = { user, surface: "web" };
  let executions = 0;
  setRuntimeToolHost(async () => {
    executions += 1;
    return { evidence: { toolCalls: 1, okToolCalls: 1, commands: 0, filesChanged: [] } };
  });
  try {
    const noGrant = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, 2);
    assert.equal(noGrant.status, 200);
    assert.equal(noGrant.body.decided, "authorize");
    assert.equal(noGrant.body.performed, false);
    assert.equal(noGrant.body.next.kind, "authorize");
    assert.equal(tables.coreTasks.get(task.id).status, "ready");
    assert.equal(executions, 0);
    assert.equal(tables.coreDispatches.size, 0);
    const blocked = decideRows(tables, user.id).find((row) => row.decision === "blocked");
    assert.ok(blocked);
    assert.equal(blocked.targetRef, `task:${task.id}`);

    const granted = await routeOrchestration("POST", "/api/core-agent/grants", {
      capability: "desktop-runtime", action: "work", resourceScope: `tasks/${task.id}.txt`, decisionMode: "auto",
    }, account, tables, 3);
    assert.equal(granted.status, 200);
    const offline = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, 4);
    assert.equal(offline.status, 200);
    assert.equal(offline.body.decided, "blocked");
    assert.equal(offline.body.performed, false);
    assert.equal(tables.coreTasks.get(task.id).status, "ready");
    assert.equal(executions, 0);
    assert.equal(tables.coreDispatches.size, 0);
  } finally {
    setRuntimeToolHost(null);
    coreDispatch.closeDispatchRuntimes();
  }
});
