import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readAccountFile, writeAccountFile } from "./account-runtime.mjs";
import { routeCoreAgent } from "./core-agent.mjs";
import { companyConverse } from "./hosted-converse.mjs";
import { grantCredit } from "./quota.mjs";
import { setCoreRuntimePort, setHostedCall, setRuntimeRoot, setRuntimeToolHost, routeOrchestration } from "./orchestration.mjs";
import * as coreDispatch from "../server/core-dispatch.ts";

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
  const desktopCap = listed.body.capabilities.find((row) => row.id === "desktop-runtime");
  assert.equal(desktopCap.availability, "available");
  assert.equal(desktopCap.actions.some((row) => row.name === "read"), false);
  assert.equal(desktopCap.actions.find((row) => row.name === "work").availability, "available");
  const chat = listed.body.capabilities.find((row) => row.id === "company-hosted-chat");
  assert.equal(chat.actions.find((row) => row.name === "converse").availability, "unavailable");
  assert.equal(chat.actions.find((row) => row.name === "spend").availability, "available");
});

test("work, skill run, and an MCP tool enter the runtime, and an unconnected read does not", async () => {
  const root = mkdtempSync(join(tmpdir(), "orchestration-runtime-"));
  setRuntimeRoot(root);
  setCoreRuntimePort(coreDispatch);
  setHostedCall(null);
  const { user, tables, task } = world();
  tables.desktops.set("desk-1", { id: "desk-1", accountId: user.id, tokenHash: "abc" });
  tables.localExecutions.set(user.id, { enabled: true, confirmed: true });
  const account = { user, surface: "web" };
  const desktop = { user, surface: "desktop", desktopId: "desk-1" };
  await routeOrchestration("POST", "/api/core-agent/inventory", {
    skills: [{ name: "weekly", enabled: true }],
    mcp: [
      { name: "notes", enabled: true, runsOn: "cloud", tools: [{ name: "search" }, { name: "read" }, { name: "delete" }] },
      { name: "desk", enabled: true, runsOn: "local", tools: [{ name: "lookup" }] },
    ],
  }, account, tables, 2);

  const listed = await routeOrchestration("GET", "/api/core-agent/capabilities", {}, account, tables, 3);
  const names = (id) => listed.body.capabilities.find((row) => row.id === id).actions.map((row) => row.name);
  assert.deepEqual(names("desktop-runtime"), ["work"]);
  assert.equal(names("local-computer").includes("read"), false);
  assert.equal(names("mcp:notes").includes("read"), false);
  assert.equal(listed.body.capabilities.find((row) => row.id === "skill:weekly").availability, "available");
  assert.equal(listed.body.capabilities.find((row) => row.id === "mcp:desk").availability, "available");

  const unread = await routeOrchestration("POST", `/api/core-agent/tasks/${task.id}/dispatch`, {
    capabilityId: "desktop-runtime",
    action: "read",
  }, account, tables, 4);
  assert.equal(unread.status, 400);
  assert.equal(tables.coreTasks.get(task.id).status, "ready");
  assert.equal(readAccountFile(root, user.id, `tasks/${task.id}.txt`), null);

  const ungranted = await routeOrchestration("POST", `/api/core-agent/tasks/${task.id}/dispatch`, {
    capabilityId: "desktop-runtime",
    action: "work",
    approvalMode: "full",
  }, account, tables, 5);
  assert.equal(ungranted.status, 403);
  assert.match(ungranted.body.message, /还没有授权/);
  assert.equal(ungranted.body.authorization.capability, "desktop-runtime");
  assert.equal(ungranted.body.authorization.action, "work");
  assert.equal(ungranted.body.authorization.resourceScope, `tasks/${task.id}.txt`);
  assert.equal(ungranted.body.authorization.decisionMode, "ask");
  assert.equal(tables.coreTasks.get(task.id).status, "ready");

  async function allow(capability, action, target, now) {
    const granted = await routeOrchestration("POST", "/api/core-agent/grants", {
      capability,
      action,
      resourceScope: `tasks/${target.id}.txt`,
      decisionMode: "ask",
    }, account, tables, now);
    assert.equal(granted.status, 200, `${capability} ${action}`);
  }

  await allow("desktop-runtime", "work", task, 6);
  const worked = await routeOrchestration("POST", `/api/core-agent/tasks/${task.id}/dispatch`, {
    capabilityId: "desktop-runtime",
    action: "work",
    approvalMode: "full",
  }, account, tables, 7);
  assert.equal(worked.status, 200);
  assert.equal(worked.body.performed, false);
  assert.equal(worked.body.task.status, "verifying");
  assert.notEqual(worked.body.task.status, "completed");
  assert.equal(worked.body.execution.verified, false);
  assert.equal(worked.body.execution.location, "local");
  assert.match(worked.body.execution.runtimeAssignmentId, /^[0-9a-f-]{36}$/i);
  assert.equal(worked.body.execution.events.map((event) => event.kind).includes("started"), true);
  assert.equal(worked.body.execution.events.map((event) => event.kind).includes("settled"), true);
  assert.equal(worked.body.execution.evidence, null);
  assert.equal(worked.body.next.kind, "await_evidence");
  assert.equal(worked.body.next.action, "work");
  assert.deepEqual(worked.body.execution.records.map((row) => row.kind), ["dispatched"]);
  const opened = await routeOrchestration("POST", `/api/core-agent/tasks/${task.id}/desktop-turn`, {
    event: "opened",
  }, desktop, tables, 7);
  assert.equal(opened.status, 200);
  assert.equal(opened.body.performed, false);
  assert.equal(opened.body.event, "turn_opened");
  assert.equal(opened.body.task.status, "verifying");
  assert.equal(opened.body.task.execution.verified, false);
  const failedTurn = await routeOrchestration("POST", `/api/core-agent/tasks/${task.id}/desktop-turn`, {
    event: "failed",
  }, desktop, tables, 7);
  assert.equal(failedTurn.status, 200);
  assert.equal(failedTurn.body.performed, false);
  assert.equal(failedTurn.body.event, "turn_failed");
  assert.equal(tables.coreTasks.get(task.id).status, "verifying");
  assert.equal(failedTurn.body.task.execution.verified, false);
  const fromWeb = await routeOrchestration("POST", `/api/core-agent/tasks/${task.id}/desktop-turn`, {
    event: "opened",
  }, account, tables, 7);
  assert.equal(fromWeb.status, 403);
  assert.equal(tables.coreTasks.get(task.id).status, "verifying");
  assert.match(worked.body.next.reason, /回写执行证据/);
  assert.equal(readAccountFile(root, user.id, `tasks/${task.id}.txt`), null);

  const skillTask = routeCoreAgent("POST", `/api/core-agent/goals/${task.goalId}/tasks`, {
    title: "跑周报", brief: "按清单跑", doneWhen: "有记录",
  }, user, tables, 8).body.task;
  await allow("skill:weekly", "run", skillTask, 9);
  const ran = await routeOrchestration("POST", `/api/core-agent/tasks/${skillTask.id}/dispatch`, {
    capabilityId: "skill:weekly",
    action: "run",
  }, account, tables, 10);
  assert.equal(ran.status, 200);
  assert.equal(ran.body.task.status, "verifying");
  assert.equal(ran.body.performed, false);
  assert.equal(ran.body.next.action, "run");
  assert.match(ran.body.execution.runtimeAssignmentId, /^[0-9a-f-]{36}$/i);
  assert.equal(readAccountFile(root, user.id, `tasks/${skillTask.id}.txt`), null);

  const toolTask = routeCoreAgent("POST", `/api/core-agent/goals/${task.goalId}/tasks`, {
    title: "查笔记", brief: "查这一周", doneWhen: "有条目",
  }, user, tables, 11).body.task;
  writeAccountFile(root, user.id, `tasks/${toolTask.id}.txt`, "keep-me");
  await allow("mcp:notes", "delete", toolTask, 12);
  const tool = await routeOrchestration("POST", `/api/core-agent/tasks/${toolTask.id}/dispatch`, {
    capabilityId: "mcp:notes",
    action: "delete",
    approvalMode: "full",
    confirm: true,
  }, account, tables, 13);
  assert.equal(tool.status, 200);
  assert.equal(tool.body.task.status, "verifying");
  assert.equal(tool.body.next.action, "delete");
  assert.notEqual(tool.body.task.status, "waiting_approval");
  const nodTurn = await routeOrchestration("POST", `/api/core-agent/tasks/${toolTask.id}/desktop-turn`, {
    event: "opened",
  }, desktop, tables, 13);
  assert.equal(nodTurn.status, 409);
  assert.equal(tables.coreTasks.get(toolTask.id).status, "verifying");
  assert.equal(tool.body.execution.location, "cloud");
  assert.equal(readAccountFile(root, user.id, `tasks/${toolTask.id}.txt`).toString("utf8"), "keep-me");

  const localTool = routeCoreAgent("POST", `/api/core-agent/goals/${task.goalId}/tasks`, {
    title: "本地查找", brief: "在这台电脑上找", doneWhen: "有结果",
  }, user, tables, 14).body.task;
  tables.desktops.delete("desk-1");
  const offline = await routeOrchestration("POST", `/api/core-agent/tasks/${localTool.id}/dispatch`, {
    capabilityId: "mcp:desk",
    action: "lookup",
  }, account, tables, 15);
  assert.equal(offline.status, 409);
  assert.equal(offline.body.availability, "offline");
  assert.match(offline.body.message, /离线|这一步现在不能做/);
  assert.equal(offline.body.performed, false);
  assert.notEqual(offline.body.task.status, "completed");

  tables.desktops.set("desk-1", { id: "desk-1", accountId: user.id, tokenHash: "abc" });
  const computerTask = routeCoreAgent("POST", `/api/core-agent/goals/${task.goalId}/tasks`, {
    title: "操作电脑", brief: "只在确认后", doneWhen: "有记录",
  }, user, tables, 16).body.task;
  await allow("local-computer", "work", computerTask, 17);
  const localWork = await routeOrchestration("POST", `/api/core-agent/tasks/${computerTask.id}/dispatch`, {
    capabilityId: "local-computer",
    action: "work",
    approvalMode: "full",
  }, account, tables, 18);
  assert.equal(localWork.status, 200);
  assert.equal(localWork.body.task.status, "verifying");
  assert.equal(localWork.body.execution.location, "local");
  assert.equal(readAccountFile(root, user.id, `tasks/${computerTask.id}.txt`), null);

  const migrated = routeCoreAgent("POST", `/api/core-agent/goals/${task.goalId}/tasks`, {
    title: "改到云上查", brief: "先在本地试过", doneWhen: "有授权",
  }, user, tables, 19).body.task;
  const paused = await routeOrchestration("POST", `/api/core-agent/tasks/${migrated.id}/dispatch`, {
    capabilityId: "desktop-runtime",
    action: "work",
  }, { user, surface: "web" }, { ...tables, desktops: new Map() }, 20);
  assert.equal(paused.status, 409);
  assert.equal(paused.body.availability, "offline");
  await allow("mcp:notes", "search", migrated, 21);
  const blocked = await routeOrchestration("POST", `/api/core-agent/tasks/${migrated.id}/dispatch`, {
    capabilityId: "mcp:notes",
    action: "search",
    migrate: false,
  }, account, tables, 22);
  assert.equal(blocked.status, 403);
  assert.match(blocked.body.message, /迁到云端/);
  const moved = await routeOrchestration("POST", `/api/core-agent/tasks/${migrated.id}/dispatch`, {
    capabilityId: "mcp:notes",
    action: "search",
    migrate: true,
  }, account, tables, 23);
  assert.equal(moved.status, 200);
  assert.equal(moved.body.execution.location, "cloud");
  assert.equal(moved.body.task.status, "verifying");
  assert.equal(moved.body.performed, false);

  let seen = null;
  const converse = companyConverse({ LINGQITU_LK666_KEY: "fixture-lk666-key" }, async (url, init) => {
    seen = { url: String(url), body: JSON.parse(init.body) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: "text", text: "任务已经完成" }] }) };
  });
  setHostedCall(converse, converse.ready);
  const quiet = await routeOrchestration("GET", "/api/core-agent/capabilities", {}, account, tables, 24);
  assert.equal(quiet.body.capabilities.find((row) => row.id === "company-hosted-chat").actions.find((row) => row.name === "converse").availability, "available");
  const chatTask = routeCoreAgent("POST", `/api/core-agent/goals/${task.goalId}/tasks`, {
    title: "问问", brief: "根据记忆回答", doneWhen: "有一句回复",
  }, user, tables, 25).body.task;
  routeCoreAgent("POST", "/api/core-agent/memories", {
    type: "fact", content: "每周一交周报", sourceType: "user", scope: "user",
  }, user, tables, 26);
  const chatted = await routeOrchestration("POST", `/api/core-agent/tasks/${chatTask.id}/dispatch`, {
    capabilityId: "company-hosted-chat",
    action: "converse",
  }, account, tables, 27);
  assert.equal(chatted.status, 200);
  assert.equal(chatted.body.task.status, "waiting_approval");
  assert.equal(chatted.body.performed, false);
  assert.notEqual(chatted.body.task.status, "completed");
  assert.equal(chatted.body.next.kind, "confirm");
  assert.equal(JSON.stringify(chatted.body).includes("任务已经完成"), false);
  const host = new URL(seen.url).hostname;
  assert.equal(host === "api.lk888.ai" || host === "api.lk666.ai", true);
  const packed = JSON.stringify(seen.body);
  assert.match(packed, /根据记忆回答/);
  assert.match(packed, /有一句回复/);
  assert.match(packed, /每周一交周报/);

  setHostedCall(null);
  const again = routeCoreAgent("POST", `/api/core-agent/goals/${task.goalId}/tasks`, {
    title: "再问", brief: "没有钥匙", doneWhen: "不该发出",
  }, user, tables, 28).body.task;
  const missing = await routeOrchestration("POST", `/api/core-agent/tasks/${again.id}/dispatch`, {
    capabilityId: "company-hosted-chat",
    action: "converse",
  }, account, tables, 29);
  assert.equal(missing.status, 409);
  assert.equal(missing.body.availability, "unavailable");
  assert.equal(missing.body.performed, false);
  assert.notEqual(missing.body.task.status, "completed");
  coreDispatch.closeDispatchRuntimes();
  setHostedCall(null);
  setRuntimeToolHost(null);
});

test("real evidence completes a task, thin evidence does not, and a reply still cannot", async () => {
  const root = mkdtempSync(join(tmpdir(), "orchestration-evidence-"));
  setRuntimeRoot(root);
  setCoreRuntimePort(coreDispatch);
  setHostedCall(null);
  setRuntimeToolHost(null);
  const { user, tables, task } = world();
  tables.desktops.set("desk-1", { id: "desk-1", accountId: user.id, tokenHash: "abc" });
  tables.localExecutions.set(user.id, { enabled: true, confirmed: true });
  const account = { user, surface: "web" };
  const desktop = { user, surface: "desktop", desktopId: "desk-1" };
  const second = routeCoreAgent("POST", `/api/core-agent/goals/${task.goalId}/tasks`, {
    title: "整理记录", brief: "按清单归类", doneWhen: "每类都有材料",
  }, user, tables, 2).body.task;
  const third = routeCoreAgent("POST", `/api/core-agent/goals/${task.goalId}/tasks`, {
    title: "核对结果", brief: "对照标准", doneWhen: "每条都能对上",
  }, user, tables, 3).body.task;

  async function allow(target, now) {
    const granted = await routeOrchestration("POST", "/api/core-agent/grants", {
      capability: "desktop-runtime",
      action: "work",
      resourceScope: `tasks/${target.id}.txt`,
      decisionMode: "ask",
    }, account, tables, now);
    assert.equal(granted.status, 200);
  }

  try {
    const ungranted = await routeOrchestration("POST", `/api/core-agent/tasks/${task.id}/dispatch`, {
      capabilityId: "desktop-runtime", action: "work", approvalMode: "full",
    }, account, tables, 4);
    assert.equal(ungranted.status, 403);
    assert.equal(ungranted.body.authorization.action, "work");
    const granted = await routeOrchestration("POST", "/api/core-agent/grants", ungranted.body.authorization, account, tables, 5);
    assert.equal(granted.status, 200);
    await allow(second, 6);

    const waited = await routeOrchestration("POST", `/api/core-agent/tasks/${task.id}/dispatch`, {
      capabilityId: "desktop-runtime", action: "work",
    }, account, tables, 7);
    assert.equal(waited.body.task.status, "verifying");
    assert.equal(waited.body.performed, false);
    assert.equal(waited.body.next.kind, "await_evidence");
    assert.notEqual(waited.body.task.status, "completed");
    const fromWeb = await routeOrchestration("POST", `/api/core-agent/tasks/${task.id}/evidence`, {
      okToolCalls: 1, commands: 1, filesChanged: ["notes/a.txt"],
    }, account, tables, 8);
    assert.equal(fromWeb.status, 403);
    assert.equal(tables.coreTasks.get(task.id).status, "verifying");

    const shaped = await routeOrchestration("POST", `/api/core-agent/tasks/${task.id}/evidence`, {
      okToolCalls: 1, assistantText: "任务已经完成",
    }, desktop, tables, 9);
    assert.equal(shaped.status, 400);
    assert.equal(tables.coreTasks.get(task.id).status, "verifying");

    const thin = await routeOrchestration("POST", `/api/core-agent/tasks/${task.id}/evidence`, {
      okToolCalls: 0, commands: 0, filesChanged: ["/etc/passwd", "../secret", "api-key.txt"],
    }, desktop, tables, 10);
    assert.equal(thin.status, 200);
    assert.equal(thin.body.performed, false);
    assert.equal(thin.body.task.status, "blocked");
    assert.equal(thin.body.next.kind, "blocked");
    assert.match(thin.body.next.reason, /证据不足/);
    assert.notEqual(thin.body.task.status, "completed");

    const fresh = routeCoreAgent("POST", `/api/core-agent/goals/${task.goalId}/tasks`, {
      title: "补一份", brief: "再做一次", doneWhen: "有记录",
    }, user, tables, 11).body.task;
    await allow(fresh, 12);
    setRuntimeToolHost(async ({ taskId }) => {
      if (taskId !== fresh.id) return null;
      return { evidence: { okToolCalls: 2, commands: 1, filesChanged: ["notes/week.txt"] } };
    });
    const done = await routeOrchestration("POST", `/api/core-agent/tasks/${fresh.id}/dispatch`, {
      capabilityId: "desktop-runtime", action: "work", approvalMode: "full",
    }, account, tables, 13);
    assert.equal(done.status, 200);
    assert.equal(done.body.performed, true);
    assert.equal(done.body.task.status, "completed");
    assert.equal(done.body.execution.verified, true);
    assert.equal(done.body.execution.evidence.okToolCalls, 2);
    assert.deepEqual(done.body.execution.evidence.filesChanged, ["notes/week.txt"]);
    assert.equal(done.body.next.taskId, second.id);
    assert.equal(tables.coreTasks.get(second.id).status, "verifying");
    assert.equal(tables.coreTasks.get(second.id).status === "completed", false);
    assert.equal(done.body.next.kind, "await_evidence");

    const reported = await routeOrchestration("POST", `/api/core-agent/tasks/${second.id}/evidence`, {
      okToolCalls: 1, commands: 0, filesChanged: ["notes/sorted.txt"],
    }, desktop, tables, 14);
    assert.equal(reported.body.task.status, "completed");
    assert.equal(reported.body.performed, true);
    assert.equal(tables.coreTasks.get(third.id).status, "ready");
    assert.equal(reported.body.next.kind, "authorize");
    assert.equal(reported.body.next.taskId, third.id);
    tables.coreTasks.get(third.id).status = "cancelled";
    setRuntimeToolHost(null);

    user.total = 0;
    user.turns = 0;
    grantCredit(user, 1, 20);
    const spendTask = routeCoreAgent("POST", `/api/core-agent/goals/${task.goalId}/tasks`, {
      title: "花一点", brief: "只扣一次", doneWhen: "额度少了一点",
    }, user, tables, 15).body.task;
    const reply = await routeOrchestration("POST", `/api/core-agent/tasks/${spendTask.id}/dispatch`, {
      capabilityId: "company-hosted-chat", action: "spend", choices: [{ message: { role: "assistant", content: "已经花了" } }],
    }, account, tables, 16);
    assert.equal(reply.status, 400);
    assert.equal(tables.coreTasks.get(spendTask.id).status, "ready");
    const held = await routeOrchestration("POST", `/api/core-agent/tasks/${spendTask.id}/dispatch`, {
      capabilityId: "company-hosted-chat", action: "spend", approvalMode: "full", confirm: true,
    }, account, tables, 17);
    assert.equal(held.body.performed, false);
    assert.equal(held.body.task.status, "waiting_approval");
    assert.equal(held.body.authorization, undefined);
    const skipped = await routeOrchestration("POST", `/api/core-agent/tasks/${spendTask.id}/approve`, {
      confirm: false, approvalMode: "full",
    }, account, tables, 18);
    assert.equal(skipped.body.task.status, "waiting_approval");
    const forged = await routeOrchestration("POST", `/api/core-agent/tasks/${spendTask.id}/evidence`, {
      okToolCalls: 4, commands: 1, filesChanged: ["notes/paid.txt"],
    }, desktop, tables, 19);
    assert.equal(forged.status, 409);
    assert.equal(tables.coreTasks.get(spendTask.id).status, "waiting_approval");
    const spent = await routeOrchestration("POST", `/api/core-agent/tasks/${spendTask.id}/approve`, {
      confirm: true,
    }, account, tables, 20);
    assert.equal(spent.body.performed, true);
    assert.equal(spent.body.task.status, "completed");
    assert.ok(spent.body.execution.evidence.okToolCalls >= 1);

    const chat = routeCoreAgent("POST", `/api/core-agent/goals/${task.goalId}/tasks`, {
      title: "问问", brief: "只是问一句", doneWhen: "有一句回复",
    }, user, tables, 21).body.task;
    const later = routeCoreAgent("POST", `/api/core-agent/goals/${task.goalId}/tasks`, {
      title: "接着做", brief: "确认之后才做", doneWhen: "有记录",
    }, user, tables, 22).body.task;
    await allow(later, 23);
    setHostedCall(async () => ({ text: "任务已经完成" }));
    const chatted = await routeOrchestration("POST", `/api/core-agent/tasks/${chat.id}/dispatch`, {
      capabilityId: "company-hosted-chat", action: "converse",
    }, account, tables, 24);
    assert.equal(chatted.body.task.status, "waiting_approval");
    assert.equal(chatted.body.performed, false);
    assert.equal(JSON.stringify(chatted.body).includes("任务已经完成"), false);
    const quiet = await routeOrchestration("POST", `/api/core-agent/tasks/${chat.id}/approve`, {
      confirm: false,
    }, account, tables, 25);
    assert.equal(quiet.body.task.status, "waiting_approval");
    assert.notEqual(quiet.body.task.status, "completed");
    const confirmed = await routeOrchestration("POST", `/api/core-agent/tasks/${chat.id}/approve`, {
      confirm: true, approvalMode: "full",
    }, account, tables, 26);
    assert.equal(confirmed.body.performed, false);
    assert.equal(confirmed.body.task.status, "blocked");
    assert.notEqual(confirmed.body.task.status, "completed");
    assert.equal(JSON.stringify(confirmed.body).includes("任务已经完成"), false);
    assert.equal(confirmed.body.next.kind, "dispatch");
    assert.equal(confirmed.body.next.taskId, later.id);
    assert.equal(tables.coreTasks.get(later.id).status, "verifying");
    assert.notEqual(tables.coreTasks.get(later.id).status, "completed");
  } finally {
    setHostedCall(null);
    setRuntimeToolHost(null);
    coreDispatch.closeDispatchRuntimes();
  }
});
