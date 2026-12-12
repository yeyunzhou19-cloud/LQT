import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeAudit } from "./authorization.mjs";
import { forgetCoreAgent, routeCoreAgent } from "./core-agent.mjs";
import { listUsableMemories, memoryContext, rememberVerifiedResult } from "./memory.mjs";
import { forgetOrchestration } from "./orchestration.mjs";
import { credit, handleDomesticChat, handlePay, handlePayRequest, savePayState } from "./pay/server.mjs";
import { purgeRetained } from "./retention.mjs";

const WEEK = 7 * 24 * 60 * 60 * 1000;
const MAIL = { mail: true };
let clock = Date.now();

function mailedCode(email) {
  clock += 2 * 60 * 60 * 1000;
  const asked = handlePay("POST", "/api/auth/email-code", { email, purpose: "register" }, "", clock, MAIL);
  assert.equal(asked.status, 200);
  return asked.mail?.text.match(/验证码：(\d{6})/)?.[1];
}

function signUp(email) {
  const code = mailedCode(email);
  return handlePay("POST", "/api/auth/register", { email, password: "long-enough", code, agreed: true }, "", clock);
}

function goalInput(extra = {}) {
  return {
    title: "整理周报",
    description: "把这周做过的事收成一篇",
    successCriteria: "每件事都能对上",
    ...extra,
  };
}

test("memory stays on the account, and a bot file is not a global fact", async () => {
  const source = readFileSync(new URL("./memory.mjs", import.meta.url), "utf8");
  const server = readFileSync(new URL("./pay/server.mjs", import.meta.url), "utf8");
  assert.match(server, /const PAYMENTS_OPEN = false;/);
  assert.equal(source.includes("node:fs"), false);
  assert.equal(source.includes("loadMemory"), false);
  assert.match(source, /BOT_FILE/);
  assert.match(source, /about-me/);

  assert.equal(handlePay("GET", "/api/core-agent/memories", {}, "").status, 401);
  assert.equal(handlePay("GET", "/api/core-agent/memories", {}, "").body.memories, undefined);
  assert.equal(handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "每周一交周报", sourceType: "user", scope: "user",
  }, "").status, 401);

  const owner = signUp("memory-owner@b.c");
  const other = signUp("memory-other@b.c");
  const auth = `Bearer ${owner.body.token}`;
  const otherAuth = `Bearer ${other.body.token}`;
  const again = handlePay("POST", "/api/auth/login", { email: "memory-owner@b.c", password: "long-enough" }, "", clock);
  const second = `Bearer ${again.body.token}`;
  assert.notEqual(again.body.token, owner.body.token);

  const lifted = handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "从工作区抄来的", sourceType: "user", scope: "user", memoryFile: "MEMORY.md", aboutMe: "关于我", botId: "bot-1",
  }, auth, clock);
  assert.equal(lifted.status, 400);
  assert.match(lifted.body.message, /Bot/);
  const named = handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "从工作区抄来的", sourceType: "user", scope: "user", sourceRef: "MEMORY.md",
  }, auth, clock);
  assert.equal(named.status, 400);

  const secret = handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "password=hunter2", sourceType: "user", scope: "user", token: "secret-token",
  }, auth, clock);
  assert.equal(secret.status, 400);
  assert.match(secret.body.message, /密钥/);
  assert.equal(JSON.stringify(secret.body).includes("hunter2"), false);
  const opaque = handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "a".repeat(43), sourceType: "user", scope: "user",
  }, auth, clock);
  assert.equal(opaque.status, 400);

  const spoken = handlePay("POST", "/api/core-agent/memories", {
    choices: [{ message: { role: "assistant", content: "已经记下了" } }],
    type: "fact", content: "模型说的", sourceType: "user", scope: "user",
  }, auth, clock);
  assert.equal(spoken.status, 400);
  assert.equal(spoken.body.message, "模型回复不能把目标标成完成。");

  const verified = handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "我说的", sourceType: "verified", scope: "user", confidence: "verified",
  }, auth, clock);
  assert.equal(verified.status, 400);

  const stated = handlePay("POST", "/api/core-agent/memories", {
    type: "preference", content: "每周一交周报", sourceType: "user", scope: "user", confidence: "verified", model: "op-5-5",
  }, auth, clock);
  assert.equal(stated.status, 200);
  assert.equal(stated.body.memory.ownerUserId, owner.body.user.id);
  assert.equal(stated.body.memory.confidence, "stated");
  assert.equal(stated.body.memory.sourceType, "user");
  assert.equal(stated.body.memory.scope, "user");
  assert.equal(stated.body.memory.scopeRef, "");
  assert.equal(JSON.stringify(stated.body).includes("op-5-5"), false);
  assert.equal(JSON.stringify(stated.body).includes("secret-token"), false);

  const guessed = handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "可能喜欢短句", sourceType: "inference", scope: "user",
  }, auth, clock);
  assert.equal(guessed.status, 200);
  assert.equal(guessed.body.memory.confidence, "inferred");
  assert.notEqual(guessed.body.memory.id, stated.body.memory.id);

  const goal = handlePay("POST", "/api/core-agent/goals", goalInput(), auth, clock);
  assert.equal(goal.body.coreAgent.id, stated.body.memory.coreAgentId);
  const leaked = handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "这个项目的截止日期是周五", sourceType: "user", scope: "user", scopeRef: goal.body.goal.id,
  }, auth, clock);
  assert.equal(leaked.status, 400);
  assert.match(leaked.body.message, /项目事实/);
  const project = handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "这个项目的截止日期是周五", sourceType: "user", scope: "project", scopeRef: goal.body.goal.id,
  }, auth, clock);
  assert.equal(project.status, 200);
  assert.equal(project.body.memory.scope, "project");
  assert.equal(project.body.memory.scopeRef, goal.body.goal.id);
  const promoted = handlePay("POST", `/api/core-agent/memories/${project.body.memory.id}`, {
    action: "edit", scope: "user", content: "这个项目的截止日期是周五", type: "fact",
  }, auth, clock);
  assert.equal(promoted.status, 400);
  assert.equal(handlePay("GET", `/api/core-agent/memories`, {}, auth, clock).body.memories.find((row) => row.id === project.body.memory.id).scope, "project");

  const paired = handlePay("POST", "/api/cloud/desktops", {}, auth, clock);
  const desktop = `Bearer ${paired.body.token}`;
  const fromDesktop = await handlePayRequest("POST", `/api/core-agent/memories/${stated.body.memory.id}`, {
    action: "edit", content: "每周一上午交周报", type: "preference", sourceType: "user",
  }, desktop, clock);
  assert.equal(fromDesktop.status, 200);
  assert.equal(fromDesktop.body.memory.content, "每周一上午交周报");
  const webSees = handlePay("GET", "/api/core-agent/memories", {}, second, clock);
  assert.equal(webSees.body.memories.find((row) => row.id === stated.body.memory.id).content, "每周一上午交周报");
  assert.equal((await handlePayRequest("GET", "/api/core-agent", {}, desktop, clock)).body.coreAgent.id, goal.body.coreAgent.id);

  const refused = await handlePayRequest("POST", "/api/account/delete", { confirm: true }, desktop, clock);
  assert.equal(refused.status, 401);
  assert.equal(handlePay("GET", "/api/auth/me", {}, auth, clock).status, 200);

  const disabled = await handlePayRequest("POST", `/api/core-agent/memories/${guessed.body.memory.id}`, { action: "disable" }, desktop, clock);
  assert.equal(disabled.body.memory.status, "disabled");
  const usable = handlePay("GET", "/api/core-agent/memories/usable", {}, second, clock);
  assert.equal(usable.body.memories.some((row) => row.id === guessed.body.memory.id), false);
  assert.equal(usable.body.memories.some((row) => row.id === stated.body.memory.id), true);
  const managed = handlePay("GET", "/api/core-agent/memories", {}, auth, clock);
  assert.equal(managed.body.memories.some((row) => row.id === guessed.body.memory.id && row.status === "disabled"), true);

  assert.equal(handlePay("GET", "/api/core-agent/memories", {}, otherAuth, clock).body.memories.length, 0);
  assert.equal(handlePay("POST", `/api/core-agent/memories/${stated.body.memory.id}`, {
    action: "edit", content: "改成别人的", type: "fact", sourceType: "user",
  }, otherAuth, clock).status, 404);
  assert.equal(handlePay("GET", "/api/core-agent/memories", {}, auth, clock).body.memories.find((row) => row.id === stated.body.memory.id).content, "每周一上午交周报");

  const file = join(mkdtempSync(join(tmpdir(), "pay-memory-")), "state.json");
  savePayState(file);
  const disk = readFileSync(file, "utf8");
  assert.equal(disk.includes("hunter2"), false);
  assert.equal(disk.includes("每周一上午交周报"), true);
  assert.equal(disk.includes(paired.body.token), false);
});

test("a verified task writes a project memory, and model text does not", () => {
  const tables = {
    coreAgents: new Map(),
    goals: new Map(),
    milestones: new Map(),
    coreTasks: new Map(),
    coreDispatches: new Map(),
    conversations: new Map(),
  };
  const user = { id: "user-verified" };
  const made = routeCoreAgent("POST", "/api/core-agent/goals", goalInput({
    tasks: [
      { title: "收集材料", brief: "列出事项", doneWhen: "有来源" },
      { title: "还没做", brief: "先放着", doneWhen: "还没开始" },
    ],
  }), user, tables, 1);
  const [done, waiting] = made.body.goal.tasks;
  const finished = tables.coreTasks.get(done.id);
  finished.status = "completed";
  tables.coreDispatches.set("dispatch-1", {
    id: "dispatch-1",
    taskId: done.id,
    ownerUserId: user.id,
    issuedBy: "runtime",
    verified: true,
    createdAt: "2026-11-29T00:00:00.000Z",
  });
  const written = rememberVerifiedResult(tables, finished, {
    okToolCalls: 1,
    summary: "read",
    errors: ["任务已经完成"],
    filesChanged: ["password=hunter2"],
  }, 2);
  assert.equal(written.scope, "project");
  assert.equal(written.scopeRef, made.body.goal.id);
  assert.equal(written.sourceType, "verified");
  assert.equal(written.content.includes("任务已经完成"), false);
  assert.equal(written.content.includes("hunter2"), false);
  assert.equal([...tables.coreMemories.values()].some((row) => row.sourceRef === `goal:${made.body.goal.id}`), false);
  assert.equal(memoryContext(tables, user.id, made.body.goal.id).some((row) => row.sourceRef === `task:${done.id}`), true);
  assert.equal(memoryContext(tables, user.id, "other-goal").some((row) => row.scope === "project"), false);

  const pending = tables.coreTasks.get(waiting.id);
  pending.status = "completed";
  tables.coreDispatches.set("dispatch-2", {
    id: "dispatch-2",
    taskId: waiting.id,
    ownerUserId: user.id,
    issuedBy: "runtime",
    verified: true,
    createdAt: "2026-11-29T00:00:01.000Z",
  });
  rememberVerifiedResult(tables, pending, { okToolCalls: 1, summary: "delete" }, 3);
  const goalMemory = [...tables.coreMemories.values()].find((row) => row.sourceRef === `goal:${made.body.goal.id}`);
  assert.equal(goalMemory.scope, "project");
  assert.equal(goalMemory.scopeRef, made.body.goal.id);
  assert.equal(goalMemory.content.includes("任务已经完成"), false);
  const asUser = routeCoreAgent("POST", "/api/core-agent/memories", {
    type: "fact", content: goalMemory.content, sourceType: "user", scope: "user", goalId: made.body.goal.id,
  }, user, tables, 4);
  assert.equal(asUser.status, 400);
  assert.equal([...tables.coreMemories.values()].filter((row) => row.scope === "user").length, 0);
});

test("conflicts, expiry, and a correction leave only the current fact usable", () => {
  const tables = {
    coreAgents: new Map(),
    goals: new Map(),
    milestones: new Map(),
    coreTasks: new Map(),
    coreMemories: new Map(),
  };
  const user = { id: "user-govern" };
  const other = { id: "user-other" };
  const now = Date.parse("2026-06-01T00:00:00.000Z");
  const inferred = routeCoreAgent("POST", "/api/core-agent/memories", {
    type: "fact", content: "喜欢深夜工作", sourceType: "inference", scope: "user",
  }, user, tables, now);
  assert.equal(inferred.status, 200);
  const corrected = routeCoreAgent("POST", `/api/core-agent/memories/${inferred.body.memory.id}`, {
    action: "edit", content: "工作时间是上午", type: "preference", sourceType: "user",
  }, user, tables, now + 1);
  assert.equal(corrected.status, 200);
  assert.equal(corrected.body.memory.history[0].status, "invalid");
  assert.equal(corrected.body.memory.history[0].sourceType, "inference");
  assert.equal(corrected.body.memory.history[0].content, "喜欢深夜工作");
  assert.equal(corrected.body.memory.notice, "已纠正，原先的推断不再当作事实。");
  const context = memoryContext(tables, user.id, "", now + 1);
  assert.equal(JSON.stringify(context).includes("喜欢深夜工作"), false);
  assert.equal(context.some((row) => row.content === "工作时间是上午" && row.sourceType === "user"), true);

  const liked = routeCoreAgent("POST", "/api/core-agent/memories", {
    type: "preference", content: "喜欢咖啡", sourceType: "user", scope: "user",
  }, user, tables, now + 2);
  const disliked = routeCoreAgent("POST", "/api/core-agent/memories", {
    type: "preference", content: "不喜欢咖啡", sourceType: "inference", scope: "user",
  }, user, tables, now + 3);
  assert.equal(disliked.body.memory.blocked, true);
  assert.match(disliked.body.memory.notice, /不再当作事实/);
  const coffee = routeCoreAgent("GET", "/api/core-agent/memories", {}, user, tables, now + 3).body.memories.find((row) => row.id === liked.body.memory.id);
  assert.equal(coffee.conflict, true);
  assert.equal(coffee.blocked, undefined);
  assert.match(coffee.notice, /那条不再当作事实/);
  const facts = memoryContext(tables, user.id, "", now + 3);
  assert.equal(facts.some((row) => row.content === "喜欢咖啡"), true);
  assert.equal(facts.some((row) => row.content === "不喜欢咖啡"), false);
  assert.equal(facts.some((row) => row.notice), false);

  const noon = routeCoreAgent("POST", "/api/core-agent/memories", {
    type: "preference", content: "工作时间不是上午", sourceType: "user", scope: "user",
  }, user, tables, now + 4);
  assert.equal(noon.status, 200);
  const tied = memoryContext(tables, user.id, "", now + 4);
  assert.equal(tied.some((row) => row.content === "工作时间是上午"), false);
  assert.equal(tied.some((row) => row.content === "工作时间不是上午"), false);
  const full = routeCoreAgent("GET", "/api/core-agent/memories", {}, user, tables, now + 4);
  assert.equal(full.body.memories.find((row) => row.id === corrected.body.memory.id).blocked, true);
  assert.equal(full.body.memories.find((row) => row.id === noon.body.memory.id).blocked, true);

  const otherType = routeCoreAgent("POST", "/api/core-agent/memories", {
    type: "fact", content: "不喜欢咖啡", sourceType: "user", scope: "user",
  }, user, tables, now + 5);
  assert.equal(otherType.status, 200);
  const mixed = memoryContext(tables, user.id, "", now + 5);
  assert.equal(mixed.some((row) => row.id === otherType.body.memory.id), true);
  assert.equal(mixed.some((row) => row.id === liked.body.memory.id), true);

  const later = routeCoreAgent("POST", "/api/core-agent/memories", {
    type: "fact", content: "这个季度在上海", sourceType: "user", scope: "user", validUntil: "2026-06-30",
  }, user, tables, now + 6);
  assert.equal(later.body.memory.validUntil, "2026-06-30T23:59:59.999Z");
  assert.equal(memoryContext(tables, user.id, "", Date.parse("2026-06-30T00:00:00.000Z")).some((row) => row.id === later.body.memory.id), true);
  const expiredAt = Date.parse("2026-06-30T23:59:59.999Z");
  const stale = routeCoreAgent("GET", "/api/core-agent/memories", {}, user, tables, expiredAt).body.memories.find((row) => row.id === later.body.memory.id);
  assert.equal(stale.expired, true);
  assert.equal(stale.notice, "已过期，不再当作事实。");
  assert.equal(memoryContext(tables, user.id, "", expiredAt).some((row) => row.id === later.body.memory.id), false);
  assert.equal(listUsableMemories(tables, user.id, Date.parse("2026-06-30T12:00:00.000Z")).some((row) => row.id === later.body.memory.id), true);

  const secretUntil = routeCoreAgent("POST", "/api/core-agent/memories", {
    type: "fact", content: "一句普通的话", sourceType: "user", scope: "user", validUntil: "password=hunter2",
  }, user, tables, now + 7);
  assert.equal(secretUntil.status, 400);
  assert.equal(JSON.stringify(secretUntil.body).includes("hunter2"), false);
  assert.equal(JSON.stringify(routeCoreAgent("GET", "/api/core-agent/memories", {}, user, tables, now + 7).body).includes("hunter2"), false);

  routeCoreAgent("POST", "/api/core-agent/memories", {
    type: "fact", content: "别人喜欢茶", sourceType: "user", scope: "user",
  }, other, tables, now + 8);
  assert.equal(JSON.stringify(memoryContext(tables, user.id, "", now + 8)).includes("别人喜欢茶"), false);
  assert.equal(routeCoreAgent("GET", "/api/core-agent/memories", {}, other, tables, now + 8).body.memories.some((row) => row.content === "喜欢咖啡"), false);

  const disabled = routeCoreAgent("POST", `/api/core-agent/memories/${disliked.body.memory.id}`, { action: "disable" }, user, tables, now + 9);
  assert.equal(disabled.body.memory.status, "disabled");
  assert.equal(disabled.body.memory.history.some((row) => row.content === "不喜欢咖啡" && row.status === "active"), true);
  const afterDisable = memoryContext(tables, user.id, "", now + 9);
  assert.equal(afterDisable.some((row) => row.id === disliked.body.memory.id), false);
  assert.equal(afterDisable.some((row) => row.id === liked.body.memory.id), true);

  const goal = routeCoreAgent("POST", "/api/core-agent/goals", goalInput(), user, tables, now + 10);
  assert.equal(goal.status, 200);
  const project = routeCoreAgent("POST", "/api/core-agent/memories", {
    type: "preference", content: "不喜欢咖啡", sourceType: "user", scope: "project", scopeRef: goal.body.goal.id,
  }, user, tables, now + 11);
  assert.equal(project.status, 200);
  assert.equal(project.body.memory.blocked, undefined);
  assert.equal(memoryContext(tables, user.id, goal.body.goal.id, now + 11).some((row) => row.id === project.body.memory.id), true);
  assert.equal(memoryContext(tables, user.id, "other-goal", now + 11).some((row) => row.id === project.body.memory.id), false);

  const cleared = routeCoreAgent("POST", `/api/core-agent/memories/${later.body.memory.id}`, {
    action: "edit", content: "这个季度在上海", type: "fact", sourceType: "user", validUntil: "",
  }, user, tables, expiredAt);
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.memory.validUntil, undefined);
  assert.equal(memoryContext(tables, user.id, "", expiredAt).some((row) => row.id === later.body.memory.id), true);

  const duplicate = routeCoreAgent("POST", "/api/core-agent/memories", {
    type: "fact", content: "这个季度在上海", sourceType: "user", scope: "user",
  }, user, tables, expiredAt + 1);
  assert.equal(duplicate.body.memory.blocked, undefined);
  assert.equal(memoryContext(tables, user.id, "", expiredAt + 1).filter((row) => row.content === "这个季度在上海").length, 2);

  const exported = routeCoreAgent("GET", "/api/core-agent/export", {}, user, tables, expiredAt + 1);
  assert.equal(exported.body.schemaVersion, 2);
  assert.match(exported.body.redaction, /密钥/);
  assert.equal(exported.body.memories.some((row) => row.content === "别人喜欢茶"), false);
  assert.equal(exported.body.memories.every((row) => row.ownerUserId === user.id), true);
  const traced = exported.body.memories.find((row) => row.id === inferred.body.memory.id);
  assert.equal(traced.history[0].status, "invalid");
  assert.equal(traced.history[0].content, "喜欢深夜工作");
  assert.equal(JSON.stringify(exported.body).includes("hunter2"), false);
  const otherExport = routeCoreAgent("GET", "/api/core-agent/export", {}, other, tables, expiredAt + 1);
  assert.equal(JSON.stringify(otherExport.body).includes("喜欢咖啡"), false);
  assert.equal(otherExport.body.memories.every((row) => row.ownerUserId === other.id), true);
});

test("deleting an account keeps audit, task history, and the backup for seven days", () => {
  const tables = {
    coreAgents: new Map(),
    goals: new Map(),
    milestones: new Map(),
    coreTasks: new Map(),
    coreDispatches: new Map(),
    coreGrants: new Map(),
    coreAudit: new Map(),
    coreMemories: new Map(),
    conversations: new Map(),
    users: new Map(),
    usersById: new Map([["user-gone", { id: "user-gone", email: "gone@b.c" }]]),
    sessions: new Map(),
    desktops: new Map(),
    approvals: new Map(),
    tasks: new Map(),
    feedback: new Map(),
    awakeNotes: new Map(),
    computers: new Map(),
    computerDisks: new Map(),
    computerLogins: new Map(),
    computerRoutines: new Map(),
    computerRuns: new Map(),
  };
  const user = { id: "user-gone" };
  const other = { id: "user-stays" };
  const made = routeCoreAgent("POST", "/api/core-agent/goals", goalInput({
    tasks: [{ title: "留下的任务", brief: "password=hunter2", doneWhen: "有来源" }],
  }), user, tables, 10);
  routeCoreAgent("POST", "/api/core-agent/goals", goalInput({ title: "别人的目标" }), other, tables, 11);
  const task = made.body.goal.tasks[0];
  tables.coreDispatches.set("dispatch-gone", {
    id: "dispatch-gone",
    taskId: task.id,
    ownerUserId: user.id,
    issuedBy: "runtime",
    verified: true,
    runtimeAssignmentId: "run-1",
    createdAt: "2026-11-29T00:00:00.000Z",
  });
  tables.coreGrants.set("grant-gone", { id: "grant-gone", ownerUserId: user.id, capability: "desktop-runtime" });
  writeAudit(tables, {
    id: "audit-gone",
    ownerUserId: user.id,
    actorRef: "user:user-gone",
    targetRef: `task:${task.id}`,
    capability: "desktop-runtime",
    action: "read",
    resourceScope: `tasks/${task.id}.txt`,
    decision: "completed",
    timestamp: "2026-11-29T00:00:00.000Z",
    correlationId: "corr-gone",
  });
  const memory = routeCoreAgent("POST", "/api/core-agent/memories", {
    type: "fact", content: "每周一交周报", sourceType: "user", scope: "user",
  }, user, tables, 12);
  assert.equal(memory.status, 200);

  const deletedAt = 20_000;
  forgetOrchestration(tables, user.id, deletedAt);
  forgetCoreAgent(tables, user.id, deletedAt);
  assert.equal(routeCoreAgent("GET", "/api/core-agent", {}, user, tables, 21).body.coreAgent, null);
  assert.equal(tables.coreMemories.size, 0);
  assert.equal(tables.coreGrants.size, 0);
  assert.equal(tables.goals.get(made.body.goal.id).title, "整理周报");
  assert.equal(Date.parse(tables.goals.get(made.body.goal.id).retainUntil) - deletedAt, WEEK);
  assert.equal(tables.coreTasks.get(task.id).title, "留下的任务");
  assert.equal(tables.coreDispatches.get("dispatch-gone").runtimeAssignmentId, "run-1");
  assert.equal(Date.parse(tables.coreAudit.get("audit-gone").retainUntil) - deletedAt, WEEK);
  const backup = [...tables.coreBackups.values()].find((row) => row.ownerUserId === user.id);
  assert.equal(backup.kind, "account-history");
  assert.equal(Date.parse(backup.retainUntil) - deletedAt, WEEK);
  const packed = JSON.stringify(backup);
  assert.equal(packed.includes("整理周报"), true);
  assert.equal(packed.includes("留下的任务"), true);
  assert.equal(packed.includes("hunter2"), false);
  assert.equal(packed.includes("run-1"), true);
  assert.equal(routeCoreAgent("GET", "/api/core-agent", {}, other, tables, 22).body.coreAgent.goals[0].title, "别人的目标");

  purgeRetained(tables, deletedAt + WEEK - 1);
  assert.equal(tables.goals.has(made.body.goal.id), true);
  assert.equal(tables.coreAudit.has("audit-gone"), true);
  assert.equal(tables.coreBackups.has(backup.id), true);
  purgeRetained(tables, deletedAt + WEEK);
  assert.equal(tables.goals.has(made.body.goal.id), false);
  assert.equal(tables.coreTasks.has(task.id), false);
  assert.equal(tables.coreDispatches.has("dispatch-gone"), false);
  assert.equal(tables.coreAudit.has("audit-gone"), false);
  assert.equal(tables.coreBackups.has(backup.id), false);
  assert.equal(routeCoreAgent("GET", "/api/core-agent", {}, other, tables, 23).body.coreAgent.goals[0].title, "别人的目标");
});

test("a new hosted conversation recalls only the corrected user memory on the same core agent", async () => {
  const owner = signUp("memory-new-chat@b.c");
  const other = signUp("memory-new-chat-other@b.c");
  const auth = `Bearer ${owner.body.token}`;
  const otherAuth = `Bearer ${other.body.token}`;
  credit(owner.body.user.id, 2, clock);

  const original = handlePay("POST", "/api/core-agent/memories", {
    type: "preference", content: "喜欢深夜工作", sourceType: "inference", scope: "user",
  }, auth, clock);
  const expired = handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "这个季度在上海", sourceType: "user", scope: "user", validUntil: new Date(clock - 1).toISOString(),
  }, auth, clock);
  const disabled = handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "已停用的背景", sourceType: "user", scope: "user",
  }, auth, clock);
  handlePay("POST", `/api/core-agent/memories/${disabled.body.memory.id}`, { action: "disable" }, auth, clock);
  const conflictA = handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "喜欢茶", sourceType: "inference", scope: "user",
  }, auth, clock);
  const conflictB = handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "不喜欢茶", sourceType: "inference", scope: "user",
  }, auth, clock);
  const managed = handlePay("GET", "/api/core-agent/memories", {}, auth, clock).body.memories;
  assert.equal(managed.find((row) => row.id === conflictA.body.memory.id).blocked, true);
  assert.equal(managed.find((row) => row.id === conflictB.body.memory.id).blocked, true);
  const goal = handlePay("POST", "/api/core-agent/goals", goalInput(), auth, clock);
  handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "项目截止周五", sourceType: "user", scope: "project", scopeRef: goal.body.goal.id,
  }, auth, clock);
  handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "别人喜欢咖啡", sourceType: "user", scope: "user",
  }, otherAuth, clock);
  const agentId = handlePay("GET", "/api/core-agent", {}, auth, clock).body.coreAgent.id;
  assert.equal(original.body.memory.coreAgentId, agentId);
  assert.equal(expired.body.memory.expired, true);

  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push(JSON.parse(init.body));
    return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: "text", text: "好" }] }) };
  };
  const env = { LINGQITU_LK666_KEY: "fixture-lk666-key" };
  const before = await handleDomesticChat("POST", "/api/chat", { message: "先按原记忆回答" }, auth, clock, { env, fetchImpl });
  assert.equal(before.status, 200);
  assert.equal(JSON.stringify(seen[0]).includes("喜欢深夜工作"), true);

  const corrected = handlePay("POST", `/api/core-agent/memories/${original.body.memory.id}`, {
    action: "edit", content: "工作时间是上午", type: "preference", sourceType: "user",
  }, auth, clock + 1);
  assert.equal(corrected.status, 200);
  assert.equal(corrected.body.memory.history[0].content, "喜欢深夜工作");
  assert.equal(corrected.body.memory.history[0].status, "invalid");
  const secret = handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: "password=hunter2", sourceType: "user", scope: "user",
  }, auth, clock + 1);
  assert.equal(secret.status, 400);
  const login = handlePay("POST", "/api/auth/login", { email: "memory-new-chat@b.c", password: "long-enough" }, "", clock + 1);
  const secondAuth = `Bearer ${login.body.token}`;
  assert.notEqual(login.body.token, owner.body.token);
  assert.equal(handlePay("GET", "/api/core-agent", {}, secondAuth, clock + 1).body.coreAgent.id, agentId);

  const after = await handleDomesticChat("POST", "/api/chat", { message: "新对话里怎么安排？" }, secondAuth, clock + 1, { env, fetchImpl });
  assert.equal(after.status, 200);
  assert.notEqual(after.body.conversationId, before.body.conversationId);
  const packed = JSON.stringify(seen[1]);
  assert.equal(packed.includes("工作时间是上午"), true);
  assert.equal(packed.includes("新对话里怎么安排？"), true);
  for (const excluded of ["喜欢深夜工作", "这个季度在上海", "已停用的背景", "喜欢茶", "不喜欢茶", "项目截止周五", "别人喜欢咖啡", "hunter2", "fixture-lk666-key"]) {
    assert.equal(packed.includes(excluded), false, excluded);
  }
  const stored = await handleDomesticChat("GET", `/api/conversations/${after.body.conversationId}`, {}, secondAuth, clock + 1);
  assert.deepEqual(stored.body.conversation.messages.map((row) => row.content), ["新对话里怎么安排？", "好"]);
});

test("completing a goal keeps its verified project memory on that goal", () => {
  const user = { id: crypto.randomUUID() };
  const tables = {
    coreAgents: new Map(), goals: new Map(), milestones: new Map(), coreTasks: new Map(),
    coreDispatches: new Map(), coreMemories: new Map(), conversations: new Map(),
  };
  const made = routeCoreAgent("POST", "/api/core-agent/goals", goalInput({
    tasks: [{ title: "读取材料", brief: "读取隔离材料", doneWhen: "真实读取结果满足条件" }],
  }), user, tables, 1);
  const task = made.body.goal.tasks[0];
  tables.coreTasks.get(task.id).status = "completed";
  tables.coreDispatches.set("dispatch-complete", {
    id: "dispatch-complete", taskId: task.id, ownerUserId: user.id, issuedBy: "runtime", verified: true,
    createdAt: new Date(2).toISOString(),
  });
  const memory = rememberVerifiedResult(tables, tables.coreTasks.get(task.id), { summary: "read", okToolCalls: 1 }, 3);
  assert.equal(memory.scopeRef, made.body.goal.id);
  const completed = routeCoreAgent("POST", `/api/core-agent/goals/${made.body.goal.id}`, { action: "complete" }, user, tables, 4);
  assert.equal(completed.status, 200);
  assert.equal(completed.body.goal.status, "completed");
  assert.equal(tables.coreMemories.get(memory.id).content, memory.content);
  assert.equal(memoryContext(tables, user.id, made.body.goal.id, 5).some((row) => row.id === memory.id), true);
  assert.equal(memoryContext(tables, user.id, crypto.randomUUID(), 5).some((row) => row.id === memory.id), false);
});
