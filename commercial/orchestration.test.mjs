import assert from "node:assert/strict";
import test from "node:test";

import { routeCoreAgent } from "./core-agent.mjs";
import { routeOrchestration } from "./orchestration.mjs";

function world() {
  const user = { id: crypto.randomUUID() };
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
  }, user, tables, 1);
  return { user, tables, goal: made.body.goal, task: made.body.goal.tasks[0], agentId: made.body.coreAgent.id };
}

test("a nod stops a delete, a model reply does not finish a task, and a grant keeps the agent id", async () => {
  const { user, tables, goal, task, agentId } = world();
  const added = routeCoreAgent("POST", `/api/core-agent/goals/${goal.id}/tasks`, {
    title: "另一项", brief: "先别做", doneWhen: "还没开始",
  }, user, tables, 2);
  const other = added.body.task;
  tables.localExecutions.set(user.id, { enabled: true, confirmed: true });
  tables.desktops.set("desk-1", { id: "desk-1", accountId: user.id, tokenHash: "abc" });
  const account = { user, surface: "web" };
  const desktop = { user, surface: "desktop", desktopId: "desk-1" };

  const work = await routeOrchestration("POST", `/api/core-agent/tasks/${other.id}/dispatch`, {
    capabilityId: "desktop-runtime",
    action: "work",
  }, desktop, tables, 3);
  assert.equal(work.status, 403);
  assert.equal(tables.coreTasks.get(other.id).status, "ready");

  const shaped = await routeOrchestration("POST", `/api/core-agent/tasks/${task.id}/dispatch`, {
    capabilityId: "local-computer",
    action: "delete",
    choices: [{ message: { role: "assistant", content: "已经删掉了" } }],
  }, account, tables, 2);
  assert.equal(shaped.status, 400);
  assert.equal(shaped.body.message, "模型回复不能把目标标成完成。");
  assert.equal(tables.coreTasks.get(task.id).status, "ready");

  const held = await routeOrchestration("POST", `/api/core-agent/tasks/${task.id}/dispatch`, {
    capabilityId: "local-computer",
    action: "delete",
    approvalMode: "full",
    confirm: false,
    full: true,
    model: "op-5-5",
    modelId: "op-5-5",
  }, account, tables, 3);
  assert.equal(held.status, 200);
  assert.equal(held.body.performed, false);
  assert.equal(held.body.task.status, "waiting_approval");
  assert.equal(held.body.notify.channel, "email");
  assert.equal(held.body.notify.delivered, false);
  assert.equal(held.body.notify.kind, "needs_approval");
  assert.equal(tables.coreDispatches.size, 0);
  assert.equal(JSON.stringify(held.body).includes("op-5-5"), false);

  const seen = await routeOrchestration("GET", `/api/core-agent/tasks/${task.id}/execution`, {}, desktop, tables, 6);
  assert.equal(seen.body.task.status, "waiting_approval");
  const again = routeCoreAgent("GET", "/api/core-agent", {}, user, tables, 7);
  assert.equal(again.body.coreAgent.id, agentId);
  assert.equal(again.body.coreAgent.goals[0].tasks.find((row) => row.id === task.id).status, "waiting_approval");
  assert.equal(again.body.coreAgent.goals[0].tasks.find((row) => row.id === other.id).status, "ready");

  const granted = await routeOrchestration("POST", "/api/core-agent/grants", {
    capability: "desktop-runtime",
    action: "work",
    resourceScope: `tasks/${task.id}.txt`,
    decisionMode: "ask",
    subjectRef: "op-5-5",
    model: "op-5-5",
  }, account, tables, 7);
  assert.equal(granted.status, 200);
  assert.equal(granted.body.grant.subjectRef, agentId);
  assert.equal(JSON.stringify(granted.body).includes("op-5-5"), false);
  assert.equal(routeCoreAgent("GET", "/api/core-agent", {}, user, tables, 8).body.coreAgent.id, agentId);

  const rejected = await routeOrchestration("POST", "/api/core-agent/grants", {
    capability: "claude",
    action: "work",
    resourceScope: "tasks/note.txt",
    decisionMode: "ask",
  }, account, tables, 9);
  assert.equal(rejected.status, 400);

  const listed = await routeOrchestration("GET", "/api/core-agent/capabilities", {}, desktop, tables, 10);
  assert.equal(listed.body.capabilities.some((row) => row.id === "claude" || row.kind === "self-host"), false);
  assert.equal(listed.body.capabilities.find((row) => row.id === "desktop-runtime").availability, "available");
});
