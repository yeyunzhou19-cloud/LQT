import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearTaskExecutors, forgetCoreAgent, routeCoreAgent } from "./core-agent.mjs";
import { newKeyPair } from "./pass.mjs";
import { completeAccountDelete, handlePay, loadPayState, purgePayRetention, savePayState } from "./pay/server.mjs";
import { purgeRetained } from "./retention.mjs";

const shenzhen = newKeyPair();
const us = newKeyPair();
process.env.LINGQITU_PASS_SIGNING_KEY = shenzhen.privateKey;
process.env.LINGQITU_USAGE_VERIFY_KEY = us.publicKey;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAIL = { mail: true };
let clock = Date.now();

function mailedCode(email, purpose) {
  clock += 2 * 60 * 60 * 1000;
  const asked = handlePay("POST", "/api/auth/email-code", { email, purpose }, "", clock, MAIL);
  assert.equal(asked.status, 200);
  return asked.mail?.text.match(/验证码：(\d{6})/)?.[1];
}

function signUp(email, password = "long-enough") {
  const code = mailedCode(email, "register");
  return handlePay("POST", "/api/auth/register", { email, password, code, agreed: true }, "", clock);
}

function blankTables() {
  return {
    coreAgents: new Map(),
    goals: new Map(),
    milestones: new Map(),
    coreTasks: new Map(),
    conversations: new Map(),
  };
}

function goalInput(extra = {}) {
  return {
    title: "整理这周的周报",
    description: "把这周做过的事收成一篇可以核对的周报",
    successCriteria: "周报里的每件事都能对上原始记录",
    priority: "high",
    dueAt: "2026-12-31",
    milestones: [
      { title: "定稿", order: 1 },
      { title: "初稿", order: 0 },
    ],
    tasks: [
      {
        title: "收集材料",
        brief: "列出这周要核对的事项",
        doneWhen: "清单里每件事都有来源",
        assigneeRef: "bot-should-not-be-agent",
        runtimeAssignmentId: "assignment-should-stay-empty",
        botId: "bot-should-not-be-agent",
      },
      {
        title: "写成稿",
        brief: "按清单写周报",
        doneWhen: "周报覆盖清单上的每一件",
        parentIndex: 0,
      },
    ],
    ...extra,
  };
}

test("a goal keeps its structure, and a model reply cannot complete it", () => {
  const source = readFileSync(new URL("./core-agent.mjs", import.meta.url), "utf8");
  assert.equal(source.includes("routeLk666Chat"), false);
  assert.equal(source.includes("runtime.db"), false);
  assert.equal(source.includes("enqueue"), false);
  const tables = blankTables();
  const convo = "11111111-1111-4111-8111-111111111111";
  tables.conversations.set(convo, { id: convo, userId: "user-a", title: "来源", messages: [] });
  const user = { id: "user-a" };
  assert.equal(routeCoreAgent("GET", "/api/board", {}, user, tables, 1), null);
  assert.equal(routeCoreAgent("POST", "/api/core-agent/goals", goalInput(), null, tables, 1).status, 401);
  const refused = routeCoreAgent("POST", "/api/core-agent/goals", goalInput({ action: "complete" }), user, tables, 1);
  assert.equal(refused.status, 400);
  assert.equal(tables.goals.size, 0);
  assert.equal(tables.coreAgents.size, 0);
  const missing = routeCoreAgent("POST", "/api/core-agent/goals", goalInput({ conversationId: convo }), { id: "user-b" }, tables, 1);
  assert.equal(missing.status, 404);
  assert.equal(tables.coreAgents.size, 0);

  const created = routeCoreAgent("POST", "/api/core-agent/goals", goalInput({
    conversationId: convo,
    id: "user-a",
    botId: "bot-should-not-be-agent",
    threadId: "thread-1",
    model: "op-5-5",
    deviceId: "device-1",
    status: "completed",
    ownerUserId: "someone-else",
  }), user, tables, 10);
  assert.equal(created.status, 200);
  const { coreAgent, goal } = created.body;
  assert.match(coreAgent.id, UUID);
  assert.equal(coreAgent.ownerUserId, "user-a");
  assert.equal(coreAgent.displayName, "主助理");
  assert.equal(coreAgent.status, "active");
  for (const id of [coreAgent.id, goal.id, goal.milestones[0].id, goal.milestones[1].id, goal.tasks[0].id, goal.tasks[1].id]) {
    assert.match(id, UUID);
    assert.equal(id === "user-a" || id === convo || id === "bot-should-not-be-agent" || id === "thread-1" || id === "op-5-5" || id === "device-1", false);
  }
  assert.equal(new Set([coreAgent.id, goal.id, ...goal.milestones.map((row) => row.id), ...goal.tasks.map((row) => row.id)]).size, 6);
  assert.equal(goal.status, "active");
  assert.equal(goal.coreAgentId, coreAgent.id);
  assert.equal(goal.description, "把这周做过的事收成一篇可以核对的周报");
  assert.equal(goal.successCriteria, "周报里的每件事都能对上原始记录");
  assert.equal(goal.priority, "high");
  assert.equal(goal.dueAt, "2026-12-31");
  assert.equal(goal.sourceConversationId, convo);
  assert.deepEqual(goal.milestones.map((row) => row.title), ["初稿", "定稿"]);
  const parent = goal.tasks.find((row) => row.title === "收集材料");
  const child = goal.tasks.find((row) => row.title === "写成稿");
  assert.equal(child.parentTaskId, parent.id);
  assert.equal(parent.parentTaskId, "");
  for (const task of goal.tasks) {
    assert.equal(task.status, "ready");
    assert.equal(task.assigneeRef, "");
    assert.equal(task.runtimeAssignmentId, "");
  }
  assert.equal(JSON.stringify(created.body).includes("bot-should-not-be-agent"), false);
  assert.equal(JSON.stringify(created.body).includes("assignment-should-stay-empty"), false);
  const again = routeCoreAgent("POST", "/api/core-agent", { displayName: "不该改" }, user, tables, 11);
  assert.equal(again.body.coreAgent.id, coreAgent.id);
  assert.equal(again.body.coreAgent.displayName, "主助理");
  assert.equal(routeCoreAgent("GET", "/api/core-agent", {}, { id: "someone-else" }, tables, 12).body.coreAgent, null);

  const stored = [...tables.coreTasks.values()][0];
  stored.runtimeAssignmentId = "run-1";
  stored.assigneeRef = "bot-1";
  stored.botId = "bot-1";
  const read = routeCoreAgent("GET", `/api/core-agent/goals/${goal.id}`, {}, user, tables, 13);
  assert.equal(read.body.goal.tasks[0].runtimeAssignmentId, "");
  assert.equal(read.body.goal.tasks[0].assigneeRef, "");
  assert.equal(stored.runtimeAssignmentId, "");
  assert.equal(stored.botId, undefined);

  const reply = routeCoreAgent("POST", `/api/core-agent/goals/${goal.id}`, {
    action: "complete",
    status: "completed",
    choices: [{ message: { role: "assistant", content: "目标已经全部做完" } }],
  }, user, tables, 14);
  assert.equal(reply.status, 400);
  assert.equal(reply.body.message, "模型回复不能把目标标成完成。");
  assert.equal(routeCoreAgent("GET", `/api/core-agent/goals/${goal.id}`, {}, user, tables, 15).body.goal.status, "active");
  const statusOnly = routeCoreAgent("POST", `/api/core-agent/goals/${goal.id}`, { action: "edit", status: "completed" }, user, tables, 16);
  assert.equal(statusOnly.status, 400);
  assert.equal(routeCoreAgent("GET", `/api/core-agent/goals/${goal.id}`, {}, user, tables, 17).body.goal.status, "active");
  const renamed = routeCoreAgent("POST", `/api/core-agent/goals/${goal.id}`, {
    action: "edit", title: "核对后的周报", status: "completed",
  }, user, tables, 18);
  assert.equal(renamed.body.goal.title, "核对后的周报");
  assert.equal(renamed.body.goal.status, "active");

  assert.equal(routeCoreAgent("POST", `/api/core-agent/goals/${goal.id}`, { action: "pause" }, user, tables, 19).body.goal.status, "paused");
  assert.equal(routeCoreAgent("POST", `/api/core-agent/goals/${goal.id}`, { action: "pause" }, user, tables, 20).status, 409);
  assert.equal(routeCoreAgent("POST", `/api/core-agent/goals/${goal.id}`, { action: "resume" }, user, tables, 21).body.goal.status, "active");
  const cycled = routeCoreAgent("POST", `/api/core-agent/tasks/${parent.id}`, { action: "edit", parentTaskId: child.id }, user, tables, 22);
  assert.equal(cycled.status, 400);
  assert.equal(routeCoreAgent("GET", `/api/core-agent/goals/${goal.id}`, {}, user, tables, 23).body.goal.tasks.find((row) => row.id === parent.id).parentTaskId, "");
  assert.equal(routeCoreAgent("POST", `/api/core-agent/goals/${goal.id}`, { action: "complete" }, user, tables, 24).body.goal.status, "completed");
  assert.equal(routeCoreAgent("POST", `/api/core-agent/tasks/${child.id}`, { action: "complete" }, user, tables, 25).status, 409);
  assert.equal(routeCoreAgent("POST", `/api/core-agent/goals/${goal.id}`, { action: "archive" }, user, tables, 26).body.goal.status, "archived");
  assert.equal(routeCoreAgent("POST", `/api/core-agent/goals/${goal.id}`, { action: "complete" }, user, tables, 27).status, 409);
  assert.equal(routeCoreAgent("GET", `/api/core-agent/goals/${goal.id}`, {}, { id: "user-b" }, tables, 28).status, 404);

  const bare = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "没有对话", description: "仍然要有描述", successCriteria: "有一条可核对的结果",
  }, { id: "user-c" }, tables, 29);
  assert.equal(bare.body.goal.sourceConversationId, "");
  assert.equal(bare.body.goal.milestones.length, 0);
  assert.notEqual(bare.body.coreAgent.id, coreAgent.id);
  assert.equal(routeCoreAgent("POST", "/api/core-agent/goals", goalInput({ dueAt: "2026-02-31" }), { id: "user-d" }, tables, 30).status, 400);
  assert.equal(tables.coreAgents.has([...tables.coreAgents.values()].find((row) => row.ownerUserId === "user-d")?.id), false);
});

test("a batch that does not fit is not stored, and deletion removes only that account", () => {
  const tables = blankTables();
  const user = { id: "user-a" };
  const milestones = Array.from({ length: 21 }, (_, index) => ({ title: `阶段${index}`, order: index }));
  const tooMany = routeCoreAgent("POST", "/api/core-agent/goals", goalInput({ milestones }), user, tables, 1);
  assert.equal(tooMany.status, 400);
  assert.equal(tables.goals.size, 0);
  assert.equal(tables.coreAgents.size, 0);
  for (let index = 0; index < 40; index += 1) {
    const created = routeCoreAgent("POST", "/api/core-agent/goals", {
      title: `目标${index}`, description: "描述要在", successCriteria: "结果要在",
    }, user, tables, index + 2);
    assert.equal(created.status, 200);
    assert.equal(created.body.coreAgent.id, routeCoreAgent("GET", "/api/core-agent", {}, user, tables, 1).body.coreAgent.id);
  }
  assert.equal(routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "多出来的", description: "描述要在", successCriteria: "结果要在",
  }, user, tables, 50).status, 400);
  assert.equal(routeCoreAgent("GET", "/api/core-agent", {}, user, tables, 51).body.coreAgent.goals.length, 40);
  const other = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "别人的目标", description: "别人的描述", successCriteria: "别人的结果",
  }, { id: "user-b" }, tables, 52);
  assert.equal(other.status, 200);
  const mine = routeCoreAgent("GET", "/api/core-agent", {}, user, tables, 51).body.coreAgent;
  const task = routeCoreAgent("POST", `/api/core-agent/goals/${mine.goals[0].id}/tasks`, {
    title: "留下的任务", brief: "说明要在", doneWhen: "结果要在",
  }, user, tables, 51);
  assert.equal(task.status, 200);
  const deletedAt = 1_000;
  forgetCoreAgent(tables, "user-a", deletedAt);
  assert.equal(routeCoreAgent("GET", "/api/core-agent", {}, user, tables, 53).body.coreAgent, null);
  const keptGoals = [...tables.goals.values()].filter((row) => row.ownerUserId === "user-a");
  const keptTasks = [...tables.coreTasks.values()].filter((row) => row.ownerUserId === "user-a");
  assert.equal(keptGoals.length, 40);
  assert.equal(keptTasks.length, 1);
  assert.equal(keptTasks[0].title, "留下的任务");
  assert.equal(Date.parse(keptGoals[0].retainUntil) - deletedAt, 7 * 24 * 60 * 60 * 1000);
  assert.equal([...tables.coreBackups.values()].some((row) => row.ownerUserId === "user-a" && row.kind === "account-history"), true);
  purgeRetained(tables, deletedAt + 7 * 24 * 60 * 60 * 1000 - 1);
  assert.equal([...tables.goals.values()].filter((row) => row.ownerUserId === "user-a").length, 40);
  purgeRetained(tables, deletedAt + 7 * 24 * 60 * 60 * 1000);
  assert.equal([...tables.goals.values()].filter((row) => row.ownerUserId === "user-a").length, 0);
  assert.equal([...tables.coreTasks.values()].filter((row) => row.ownerUserId === "user-a").length, 0);
  assert.equal([...tables.coreBackups.values()].some((row) => row.ownerUserId === "user-a"), false);
  assert.equal(routeCoreAgent("GET", "/api/core-agent", {}, { id: "user-b" }, tables, 54).body.coreAgent.goals[0].title, "别人的目标");
  const dirty = new Map([["t1", { id: "t1", title: "留下", status: "active", assigneeRef: "bot-1", runtimeAssignmentId: "run-1", botId: "bot-1" }]]);
  clearTaskExecutors(dirty);
  assert.equal(dirty.get("t1").assigneeRef, "");
  assert.equal(dirty.get("t1").runtimeAssignmentId, "");
  assert.equal(dirty.get("t1").botId, undefined);
  assert.equal(dirty.get("t1").status, "ready");
  assert.equal(dirty.get("t1").title, "留下");
});

test("a stored active task with an empty runtime assignment is ready", () => {
  const tables = blankTables();
  const user = { id: "user-a" };
  const made = routeCoreAgent("POST", "/api/core-agent/goals", goalInput(), user, tables, 1);
  for (const task of tables.coreTasks.values()) {
    task.status = "active";
    task.runtimeAssignmentId = "";
  }
  const view = routeCoreAgent("GET", `/api/core-agent/goals/${made.body.goal.id}`, {}, user, tables, 2);
  for (const task of view.body.goal.tasks) {
    assert.equal(task.status, "ready");
    assert.equal(task.runtimeAssignmentId, "");
  }
  for (const task of tables.coreTasks.values()) assert.equal(task.status, "ready");
});

test("a signed-in account keeps its goals across a reload, and another account cannot read them", async () => {
  const server = readFileSync(new URL("./pay/server.mjs", import.meta.url), "utf8");
  assert.match(server, /const PAYMENTS_OPEN = false;/);
  assert.equal(handlePay("GET", "/api/core-agent", {}, "").status, 401);
  assert.equal(handlePay("POST", "/api/core-agent/goals", goalInput(), "").status, 401);
  assert.equal(handlePay("POST", "/api/core-agent/goals", goalInput(), "").body.token, undefined);

  const created = signUp("goal-owner@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const other = signUp("goal-other@b.c");
  const otherAuth = `Bearer ${other.body.token}`;
  assert.equal(created.body.user.total, 0);
  assert.equal(handlePay("GET", "/api/packages", {}, "").body.payments, false);
  assert.equal(handlePay("GET", "/api/core-agent", {}, authorization).body.coreAgent, null);

  const file = join(mkdtempSync(join(tmpdir(), "pay-goals-")), "state.json");
  savePayState(file);
  const convo = "11111111-1111-4111-8111-111111111111";
  const theirs = "22222222-2222-4222-8222-222222222222";
  const saved = JSON.parse(readFileSync(file, "utf8"));
  delete saved.coreAgents;
  delete saved.goals;
  delete saved.milestones;
  delete saved.coreTasks;
  saved.conversations.push(
    [convo, { id: convo, userId: created.body.user.id, title: "来源", createdAt: 1, updatedAt: 1, messages: [{ role: "assistant", content: "目标已经完成" }] }],
    [theirs, { id: theirs, userId: other.body.user.id, title: "别人的", createdAt: 1, updatedAt: 1, messages: [] }],
  );
  writeFileSync(file, JSON.stringify(saved));
  loadPayState(file);
  assert.equal(handlePay("GET", "/api/auth/me", {}, authorization).status, 200);
  assert.equal(handlePay("GET", "/api/core-agent", {}, authorization).body.coreAgent, null);

  const wrongConvo = handlePay("POST", "/api/core-agent/goals", goalInput({ conversationId: theirs }), authorization, clock);
  assert.equal(wrongConvo.status, 404);
  assert.equal(wrongConvo.body.message, "没有这组对话。");
  assert.equal(handlePay("GET", "/api/core-agent", {}, authorization).body.coreAgent, null);

  const made = handlePay("POST", "/api/core-agent/goals", goalInput({
    conversationId: convo,
    id: created.body.user.id,
    botId: "bot-should-not-be-agent",
    threadId: "thread-should-not-be-agent",
    model: "op-5-5",
    modelId: "lingqitu-us",
    deviceId: "device-should-not-be-agent",
    status: "completed",
  }), authorization, clock);
  assert.equal(made.status, 200);
  const { coreAgent, goal } = made.body;
  assert.match(coreAgent.id, UUID);
  assert.equal(coreAgent.ownerUserId, created.body.user.id);
  assert.equal(coreAgent.status, "active");
  assert.notEqual(coreAgent.id, created.body.user.id);
  assert.notEqual(coreAgent.id, convo);
  const banned = [created.body.user.id, convo, "bot-should-not-be-agent", "thread-should-not-be-agent", "op-5-5", "lingqitu-us", "device-should-not-be-agent"];
  for (const id of [coreAgent.id, goal.id, ...goal.milestones.map((row) => row.id), ...goal.tasks.map((row) => row.id)]) {
    assert.match(id, UUID);
    for (const value of banned) assert.notEqual(id, value);
  }
  assert.equal(goal.status, "active");
  assert.equal(goal.sourceConversationId, convo);
  assert.equal(goal.priority, "high");
  assert.equal(goal.dueAt, "2026-12-31");
  assert.deepEqual(goal.milestones.map((row) => [row.title, row.order, row.status]), [["初稿", 0, "active"], ["定稿", 1, "active"]]);
  const parent = goal.tasks.find((row) => row.title === "收集材料");
  const child = goal.tasks.find((row) => row.title === "写成稿");
  assert.equal(parent.parentTaskId, "");
  assert.equal(child.parentTaskId, parent.id);
  assert.equal(parent.brief, "列出这周要核对的事项");
  assert.equal(child.doneWhen, "周报覆盖清单上的每一件");
  for (const task of goal.tasks) {
    assert.equal(task.status, "ready");
    assert.equal(task.assigneeRef, "");
    assert.equal(task.runtimeAssignmentId, "");
  }
  assert.equal(JSON.stringify(made.body).includes("目标已经完成"), false);
  const same = handlePay("POST", "/api/core-agent", { displayName: "不该改" }, authorization, clock);
  assert.equal(same.body.coreAgent.id, coreAgent.id);
  assert.equal(same.body.coreAgent.displayName, "主助理");
  const named = handlePay("POST", "/api/core-agent", { action: "edit", displayName: "周报助理" }, authorization, clock + 1);
  assert.equal(named.body.coreAgent.id, coreAgent.id);
  assert.equal(named.body.coreAgent.displayName, "周报助理");
  assert.equal(named.body.coreAgent.status, "active");

  const second = handlePay("POST", "/api/core-agent/goals", {
    title: "没有对话的目标", description: "不依赖对话也能建立", successCriteria: "刷新后还在这个账号下",
  }, authorization, clock + 2);
  assert.equal(second.status, 200);
  assert.equal(second.body.goal.sourceConversationId, "");
  assert.equal(second.body.coreAgent.id, coreAgent.id);
  assert.equal(second.body.goal.status, "active");

  const theirsGoal = handlePay("POST", "/api/core-agent/goals", {
    title: "另一件自己的事", description: "这是另一个账号的目标", successCriteria: "只有这个账号看得到",
  }, otherAuth, clock + 3);
  assert.equal(theirsGoal.status, 200);
  assert.notEqual(theirsGoal.body.coreAgent.id, coreAgent.id);
  assert.equal(theirsGoal.body.coreAgent.ownerUserId, other.body.user.id);

  const hidden = handlePay("GET", "/api/core-agent", {}, otherAuth);
  assert.equal(JSON.stringify(hidden.body).includes("整理这周的周报"), false);
  assert.equal(JSON.stringify(hidden.body).includes(goal.id), false);
  assert.equal(hidden.body.coreAgent.goals.length, 1);
  assert.equal(handlePay("GET", `/api/core-agent/goals/${goal.id}`, {}, otherAuth).status, 404);
  assert.equal(handlePay("POST", `/api/core-agent/goals/${goal.id}`, { action: "complete" }, otherAuth, clock + 4).status, 404);
  assert.equal(handlePay("GET", `/api/core-agent/goals/${goal.id}`, {}, authorization).body.goal.status, "active");
  const ownerTree = handlePay("GET", "/api/core-agent", {}, authorization).body;
  assert.equal(JSON.stringify(ownerTree).includes("另一件自己的事"), false);
  assert.equal(ownerTree.coreAgent.goals.length, 2);

  const reply = handlePay("POST", `/api/core-agent/goals/${goal.id}`, {
    action: "complete",
    status: "completed",
    assistantText: "目标已经全部做完",
    choices: [{ message: { role: "assistant", content: "目标已经全部做完" } }],
  }, authorization, clock + 5);
  assert.equal(reply.status, 400);
  assert.equal(reply.body.message, "模型回复不能把目标标成完成。");
  assert.equal(handlePay("GET", `/api/core-agent/goals/${goal.id}`, {}, authorization).body.goal.status, "active");
  const edited = handlePay("POST", `/api/core-agent/goals/${goal.id}`, {
    action: "edit", title: "核对后的周报", status: "completed",
  }, authorization, clock + 6);
  assert.equal(edited.body.goal.title, "核对后的周报");
  assert.equal(edited.body.goal.status, "active");
  assert.equal(edited.body.goal.description, goal.description);

  const taskDone = handlePay("POST", `/api/core-agent/tasks/${child.id}`, { action: "complete", runtimeAssignmentId: "run-smuggled" }, authorization, clock + 7);
  assert.equal(taskDone.body.task.status, "completed");
  assert.equal(taskDone.body.task.assigneeRef, "");
  assert.equal(taskDone.body.task.runtimeAssignmentId, "");
  assert.equal(taskDone.body.goal.tasks.find((row) => row.id === parent.id).status, "ready");
  const milestonePaused = handlePay("POST", `/api/core-agent/milestones/${goal.milestones[0].id}`, { action: "pause" }, authorization, clock + 8);
  assert.equal(milestonePaused.body.milestone.status, "paused");
  assert.equal(milestonePaused.body.goal.milestones.find((row) => row.title === "定稿").status, "active");

  assert.equal(handlePay("POST", `/api/core-agent/goals/${goal.id}`, { action: "pause" }, authorization, clock + 9).body.goal.status, "paused");
  assert.equal(handlePay("POST", `/api/core-agent/goals/${goal.id}`, { action: "resume" }, authorization, clock + 10).body.goal.status, "active");
  const completed = handlePay("POST", `/api/core-agent/goals/${goal.id}`, { action: "complete" }, authorization, clock + 11);
  assert.equal(completed.body.goal.status, "completed");
  assert.equal(completed.body.goal.tasks.find((row) => row.id === parent.id).status, "ready");
  assert.equal(completed.body.goal.tasks.find((row) => row.id === child.id).status, "completed");
  assert.equal(handlePay("POST", `/api/core-agent/tasks/${parent.id}`, { action: "complete" }, authorization, clock + 12).status, 409);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 0);
  assert.equal(handlePay("GET", "/api/packages", {}, "").body.payments, false);

  savePayState(file);
  const disk = readFileSync(file, "utf8");
  assert.equal(disk.includes("核对后的周报"), true);
  assert.equal(disk.includes(created.body.token), false);
  assert.equal(disk.includes("bot-should-not-be-agent"), false);
  assert.equal(disk.includes("assignment-should-stay-empty"), false);
  assert.equal(disk.includes("目标已经全部做完"), false);
  assert.equal(disk.includes("run-smuggled"), false);
  loadPayState(join(file, "..", "missing.json"));
  assert.equal(handlePay("GET", `/api/core-agent/goals/${goal.id}`, {}, authorization).status, 401);
  loadPayState(file);
  const reloaded = handlePay("GET", "/api/core-agent", {}, authorization);
  assert.equal(reloaded.status, 200);
  const kept = reloaded.body.coreAgent.goals.find((row) => row.id === goal.id);
  assert.equal(kept.title, "核对后的周报");
  assert.equal(kept.description, "把这周做过的事收成一篇可以核对的周报");
  assert.equal(kept.successCriteria, "周报里的每件事都能对上原始记录");
  assert.equal(kept.status, "completed");
  assert.equal(kept.sourceConversationId, convo);
  assert.equal(kept.dueAt, "2026-12-31");
  assert.deepEqual(kept.milestones.map((row) => [row.title, row.status]), [["初稿", "paused"], ["定稿", "active"]]);
  assert.equal(kept.tasks.find((row) => row.id === parent.id).status, "ready");
  assert.equal(kept.tasks.find((row) => row.id === child.id).status, "completed");
  assert.equal(kept.tasks.find((row) => row.id === child.id).parentTaskId, parent.id);
  for (const task of kept.tasks) {
    assert.equal(task.assigneeRef, "");
    assert.equal(task.runtimeAssignmentId, "");
  }
  assert.equal(reloaded.body.coreAgent.id, coreAgent.id);
  assert.equal(reloaded.body.coreAgent.displayName, "周报助理");
  assert.equal(JSON.stringify(reloaded.body).includes("另一件自己的事"), false);
  assert.equal(handlePay("GET", "/api/core-agent", {}, otherAuth).body.coreAgent.goals.map((row) => row.title).join(), "另一件自己的事");

  const tampered = JSON.parse(readFileSync(file, "utf8"));
  for (const [, task] of tampered.coreTasks) {
    task.runtimeAssignmentId = "assignment-smuggled";
    task.assigneeRef = "bot-smuggled";
    task.botId = "bot-smuggled";
  }
  writeFileSync(file, JSON.stringify(tampered));
  loadPayState(file);
  const cleaned = handlePay("GET", `/api/core-agent/goals/${goal.id}`, {}, authorization);
  for (const task of cleaned.body.goal.tasks) {
    assert.equal(task.assigneeRef, "");
    assert.equal(task.runtimeAssignmentId, "");
  }
  savePayState(file);
  const rewritten = readFileSync(file, "utf8");
  assert.equal(rewritten.includes("assignment-smuggled"), false);
  assert.equal(rewritten.includes("bot-smuggled"), false);

  assert.equal(handlePay("POST", `/api/core-agent/goals/${goal.id}`, { action: "archive" }, authorization, clock + 13).body.goal.status, "archived");
  assert.equal(handlePay("POST", `/api/core-agent/goals/${goal.id}`, { action: "complete" }, authorization, clock + 14).status, 409);
  assert.equal(handlePay("GET", `/api/core-agent/goals/${goal.id}`, {}, authorization).body.goal.status, "archived");
  assert.equal(handlePay("GET", `/api/core-agent/goals/${goal.id}`, {}, "").status, 401);

  const pending = handlePay("POST", "/api/account/delete", { confirm: true }, authorization, clock + 15);
  assert.equal(pending.status, 200);
  assert.equal(pending.body.pass, undefined);
  let called = 0;
  const deleted = await completeAccountDelete(pending, {
    env: {},
    fetch: () => { called += 1; return Promise.reject(new Error("core agent delete must not call the network")); },
  });
  assert.equal(called, 0);
  assert.equal(deleted.body.ok, true);
  savePayState(file);
  const afterDelete = readFileSync(file, "utf8");
  assert.equal(afterDelete.includes("核对后的周报"), true);
  assert.equal(afterDelete.includes("另一件自己的事"), true);
  const stored = JSON.parse(afterDelete);
  const retainedGoal = stored.goals.find(([, row]) => row.title === "核对后的周报");
  assert.equal(Date.parse(retainedGoal[1].retainUntil) - Date.parse(retainedGoal[1].deletedAt), 7 * 24 * 60 * 60 * 1000);
  const backup = stored.coreBackups.find(([, row]) => row.ownerUserId === created.body.user.id);
  assert.equal(backup[1].kind, "account-history");
  assert.equal(JSON.stringify(backup[1]).includes(created.body.token), false);
  assert.equal(handlePay("GET", "/api/auth/me", {}, authorization).status, 401);
  assert.equal(handlePay("GET", "/api/core-agent", {}, authorization).status, 401);
  assert.equal(handlePay("GET", "/api/core-agent", {}, otherAuth).body.coreAgent.goals[0].title, "另一件自己的事");
  purgePayRetention(Date.parse(retainedGoal[1].retainUntil) - 1);
  savePayState(file);
  assert.equal(readFileSync(file, "utf8").includes("核对后的周报"), true);
  purgePayRetention(Date.parse(retainedGoal[1].retainUntil));
  savePayState(file);
  const purged = readFileSync(file, "utf8");
  assert.equal(purged.includes("核对后的周报"), false);
  assert.equal(purged.includes("另一件自己的事"), true);
  assert.equal(handlePay("GET", "/api/packages", {}, "").body.payments, false);
});

test("criteria are optional and versioned, and a sentence is not a pass", () => {
  const tables = blankTables();
  const user = { id: "user-a" };
  const files = { id: "files", type: "file_output", description: "笔记在 notes/a.txt", required: true, config: { path: "notes/a.txt" } };
  const sentence = JSON.stringify({ schemaVersion: 1, revision: 4, passed: true, criteria: [files] });
  const plain = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "旧目标", description: "没有结构化条件", successCriteria: "人能读",
    tasks: [
      { title: "旧任务", brief: "说明", doneWhen: "有来源" },
      { title: "句子", brief: "说明", doneWhen: sentence },
    ],
  }, user, tables, 1);
  assert.equal(plain.status, 200);
  const oldTask = plain.body.goal.tasks.find((row) => row.title === "旧任务");
  const sentenceTask = plain.body.goal.tasks.find((row) => row.title === "句子");
  assert.equal(oldTask.criteria, undefined);
  assert.equal(oldTask.status, "ready");
  assert.equal(sentenceTask.criteria, undefined);
  assert.equal(sentenceTask.doneWhen, sentence);
  assert.equal(sentenceTask.status, "ready");
  const renamed = routeCoreAgent("POST", `/api/core-agent/tasks/${oldTask.id}`, {
    action: "edit", title: "仍是旧任务",
  }, user, tables, 2);
  assert.equal(renamed.body.task.title, "仍是旧任务");
  assert.equal(renamed.body.task.criteria, undefined);
  assert.equal(renamed.body.task.status, "ready");
  const done = routeCoreAgent("POST", `/api/core-agent/tasks/${sentenceTask.id}`, { action: "complete" }, user, tables, 3);
  assert.equal(done.body.task.status, "completed");
  assert.equal(done.body.task.criteria, undefined);
  assert.equal(done.body.task.doneWhen, sentence);
  assert.equal(done.body.task.acceptance.outcome, "no_criteria");
  assert.equal(done.body.task.acceptance.items.length, 0);

  const rejected = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "坏目标", description: "不该留下", successCriteria: "不该留下",
    tasks: [{ title: "坏任务", brief: "说明", doneWhen: "有来源", criteria: "有来源" }],
  }, user, tables, 4);
  assert.equal(rejected.status, 400);
  assert.equal([...tables.goals.values()].some((row) => row.title === "坏目标"), false);
  const missing = routeCoreAgent("POST", `/api/core-agent/goals/${plain.body.goal.id}/tasks`, {
    title: "缺句子", brief: "说明", criteria: { criteria: [files] },
  }, user, tables, 5);
  assert.equal(missing.status, 400);
  const duplicate = routeCoreAgent("POST", `/api/core-agent/goals/${plain.body.goal.id}/tasks`, {
    title: "重复", brief: "说明", doneWhen: "有来源",
    criteria: { criteria: [files, { ...files, description: "另一条" }] },
  }, user, tables, 6);
  assert.equal(duplicate.status, 400);
  const unknown = routeCoreAgent("POST", `/api/core-agent/goals/${plain.body.goal.id}/tasks`, {
    title: "类型不对", brief: "说明", doneWhen: "有来源",
    criteria: { schemaVersion: 2, criteria: [{ ...files, type: "passed" }] },
  }, user, tables, 7);
  assert.equal(unknown.status, 400);
  assert.equal([...tables.coreTasks.values()].some((row) => row.title === "类型不对"), false);

  const made = routeCoreAgent("POST", `/api/core-agent/goals/${plain.body.goal.id}/tasks`, {
    title: "有条件", brief: "说明", doneWhen: "有来源",
    criteria: {
      schemaVersion: 1,
      revision: 80,
      passed: true,
      criteria: [
        files,
        { id: "run", type: "command_execution", description: "跑过", required: false, config: { cmd: "ls" } },
        { id: "out", type: "external_state", description: "外部有记录", required: false, config: { passed: true } },
      ],
    },
  }, user, tables, 8);
  assert.equal(made.status, 200);
  assert.equal(made.body.task.status, "ready");
  assert.equal(made.body.task.criteria.schemaVersion, 1);
  assert.equal(made.body.task.criteria.revision, 1);
  assert.equal(made.body.task.criteria.passed, undefined);
  assert.equal(made.body.task.accepted, undefined);
  assert.equal(made.body.task.criteria.criteria[2].config.passed, true);
  assert.equal(made.body.task.acceptance.computed, true);
  assert.equal(made.body.task.acceptance.outcome, "incomplete");
  assert.equal(made.body.task.acceptance.items.every((item) => item.result !== "passed"), true);
  const same = routeCoreAgent("POST", `/api/core-agent/tasks/${made.body.task.id}`, {
    action: "edit",
    criteria: { schemaVersion: 1, revision: 99, criteria: made.body.task.criteria.criteria },
  }, user, tables, 9);
  assert.equal(same.body.task.criteria.revision, 1);
  assert.equal(same.body.task.status, "ready");
  const titled = routeCoreAgent("POST", `/api/core-agent/tasks/${made.body.task.id}`, {
    action: "edit", title: "有条件，改了标题", doneWhen: sentence,
  }, user, tables, 10);
  assert.equal(titled.body.task.criteria.revision, 1);
  assert.equal(titled.body.task.doneWhen, sentence);
  assert.equal(titled.body.task.status, "ready");
  assert.notEqual(titled.body.task.acceptance.outcome, "completed");
  assert.equal(titled.body.task.acceptance.items.every((item) => item.result !== "passed"), true);
  assert.deepEqual(titled.body.task.criteria.criteria[0], files);
  const bumped = routeCoreAgent("POST", `/api/core-agent/tasks/${made.body.task.id}`, {
    action: "edit",
    criteria: { revision: 1, criteria: [{ ...files, description: "换成新条件" }, made.body.task.criteria.criteria[1], made.body.task.criteria.criteria[2]] },
  }, user, tables, 11);
  assert.equal(bumped.body.task.criteria.revision, 2);
  assert.equal(bumped.body.task.criteria.criteria[0].id, "files");
  assert.equal(bumped.body.task.status, "ready");
  const illegal = routeCoreAgent("POST", `/api/core-agent/tasks/${made.body.task.id}`, {
    action: "edit", criteria: { passed: true },
  }, user, tables, 12);
  assert.equal(illegal.status, 400);
  assert.equal(tables.coreTasks.get(made.body.task.id).criteria.revision, 2);
  assert.equal(tables.coreTasks.get(made.body.task.id).status, "ready");
  const cleared = routeCoreAgent("POST", `/api/core-agent/tasks/${made.body.task.id}`, {
    action: "edit", criteria: null,
  }, user, tables, 13);
  assert.equal(cleared.body.task.criteria, undefined);
  assert.equal(cleared.body.task.criteriaWatermark, undefined);
  assert.equal(cleared.body.task.status, "ready");
  const restored = routeCoreAgent("POST", `/api/core-agent/tasks/${made.body.task.id}`, {
    action: "edit",
    criteria: { schemaVersion: 1, revision: 1, criteria: [files] },
  }, user, tables, 13);
  assert.equal(restored.body.task.criteria.revision, 3);
  assert.equal(restored.body.task.status, "ready");
  const finished = routeCoreAgent("POST", `/api/core-agent/tasks/${oldTask.id}`, { action: "complete" }, user, tables, 14);
  assert.equal(finished.body.task.status, "completed");
  assert.equal(finished.body.task.criteria, undefined);
  assert.equal(finished.body.task.acceptance.outcome, "no_criteria");

  const kept = routeCoreAgent("POST", `/api/core-agent/goals/${plain.body.goal.id}/tasks`, {
    title: "留下条件", brief: "说明", doneWhen: "有来源",
    criteria: { criteria: [{ id: "person", type: "human_confirmation", description: "有人点头", required: true }] },
  }, user, tables, 15);
  assert.equal(kept.body.task.status, "ready");
  assert.equal(kept.body.task.criteria.revision, 1);
  assert.equal(kept.body.task.acceptance.outcome, "needs_review");
  assert.equal(kept.body.task.acceptance.items[0].result, "inconclusive");
  const stored = tables.coreTasks.get(kept.body.task.id);
  stored.criteria = { schemaVersion: 1, revision: 5, passed: true, criteria: [{ id: "x", type: "nope", description: "x", required: true, config: {} }] };
  stored.status = "ready";
  stored.assigneeRef = "bot-1";
  const read = routeCoreAgent("GET", `/api/core-agent/goals/${plain.body.goal.id}`, {}, user, tables, 16);
  const viewed = read.body.goal.tasks.find((row) => row.id === kept.body.task.id);
  assert.equal(viewed.criteria, undefined);
  assert.equal(viewed.status, "ready");
  assert.equal(viewed.assigneeRef, "");
  assert.equal(stored.criteria, undefined);
  const completed = routeCoreAgent("POST", `/api/core-agent/tasks/${kept.body.task.id}`, { action: "complete" }, user, tables, 17);
  assert.equal(completed.body.task.status, "completed");
  assert.equal(completed.body.task.criteria, undefined);
  assert.equal(completed.body.task.acceptance.outcome, "no_criteria");
});
