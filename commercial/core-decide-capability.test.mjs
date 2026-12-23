import assert from "node:assert/strict";
import test from "node:test";

import { routeCoreAgent } from "./core-agent.mjs";
import { setCoreRuntimePort, routeOrchestration } from "./orchestration.mjs";

function makeTables() {
  return {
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
    coreSideEffects: new Map(),
  };
}

function setupDesktopAndBots(tables, userId, now, bots) {
  tables.desktops.set("desk-1", { id: "desk-1", accountId: userId, tokenHash: "tok" });
  tables.localExecutions.set(userId, { enabled: true, confirmed: true });
  tables.coreInventories.set(userId, {
    desktopBots: {
      "desk-1": { seenAt: now, bots },
    },
    skills: [],
    mcps: [],
  });
}

function stubPort(dispatched) {
  return {
    tightenHandoff({ parent, requested }) {
      return { level: requested || parent || "auto", source: "own" };
    },
    async dispatchAssignment(req) {
      dispatched.push(req);
      return {
        id: `assign-${dispatched.length}`,
        status: "running",
        evidence: null,
      };
    },
    async readAssignment() {
      return null;
    },
    async cancelAssignment() {
      return { status: "cancelled" };
    },
  };
}

test("decide skips dependency-blocked ready task and dispatches unblocked prerequisite first", async () => {
  const now = 10_000;
  const user = { id: crypto.randomUUID() };
  const account = { user, surface: "web" };
  const tables = makeTables();
  const dispatched = [];
  setCoreRuntimePort(stubPort(dispatched));
  setupDesktopAndBots(tables, user.id, now, [
    { id: "bot-a", name: "通用助手", title: "通用", skills: ["research"] },
  ]);

  const made = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "新品发布",
    description: "先调研再写文案",
    successCriteria: "完成调研与文案",
    tasks: [
      { title: "撰写宣传文案", brief: "依赖调研结论", doneWhen: "文案定稿" },
      { title: "市场调研", brief: "收集竞品数据", doneWhen: "调研报告完成" },
    ],
  }, user, tables, now);
  const goal = made.body.goal;
  const copyTask = goal.tasks[0];
  const researchTask = goal.tasks[1];
  // First task depends on second task.
  tables.coreTasks.get(copyTask.id).dependsOnTaskIds = [researchTask.id];

  for (const t of [copyTask, researchTask]) {
    const g = await routeOrchestration("POST", "/api/core-agent/grants", {
      capability: "desktop-runtime",
      action: "work",
      resourceScope: `tasks/${t.id}.txt`,
      decisionMode: "auto",
    }, account, tables, now + 1);
    assert.equal(g.status, 200);
  }

  const decided = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, now + 2);
  assert.equal(decided.status, 200);
  assert.equal(decided.body.decided, "allowed");
  assert.equal(decided.body.task.id, researchTask.id);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].taskId, researchTask.id);

  // Now researchTask is running/verifying, copyTask is ready but blocked by researchTask.
  const second = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, now + 3);
  assert.equal(second.status, 200);
  assert.equal(second.body.decided, "blocked");
  assert.equal(second.body.performed, false);
  assert.deepEqual(second.body.blockingTaskIds, [researchTask.id]);
  assert.equal(dispatched.length, 1);

  // Follow-up must NOT claim decideable=true while only blocked ready tasks remain.
  const fu = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up`, {}, account, tables, now + 4);
  assert.equal(fu.status, 200);
  assert.equal(fu.body.followUp.decideable, false);
  assert.equal(fu.body.followUp.next.kind, "await_evidence");
});

test("decide prefers capability-matched granted bot over newer unqualified grant", async () => {
  const now = 20_000;
  const user = { id: crypto.randomUUID() };
  const account = { user, surface: "web" };
  const tables = makeTables();
  const dispatched = [];
  setCoreRuntimePort(stubPort(dispatched));
  setupDesktopAndBots(tables, user.id, now, [
    { id: "researcher", name: "调研 Bot", title: "市场调研", description: "竞品分析", skills: ["research"] },
    { id: "writer", name: "文案 Bot", title: "品牌文案", description: "写宣传稿", skills: ["copywriting"] },
  ]);

  const made = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "竞品分析",
    description: "调研竞品定价",
    successCriteria: "输出调研表",
    tasks: [{ title: "收集竞品定价", brief: "市场调研", doneWhen: "有数据" }],
  }, user, tables, now);
  const goal = made.body.goal;
  const task = goal.tasks[0];
  tables.coreTasks.get(task.id).requiredCapabilities = ["skill:research"];

  // Grant qualified researcher earlier (now + 1), unqualified writer later (now + 5).
  const g1 = await routeOrchestration("POST", "/api/core-agent/grants", {
    capability: "bot:researcher",
    action: "work",
    resourceScope: `tasks/${task.id}.txt`,
    decisionMode: "auto",
  }, account, tables, now + 1);
  assert.equal(g1.status, 200);

  const g2 = await routeOrchestration("POST", "/api/core-agent/grants", {
    capability: "bot:writer",
    action: "work",
    resourceScope: `tasks/${task.id}.txt`,
    decisionMode: "auto",
  }, account, tables, now + 5);
  assert.equal(g2.status, 200);

  const decided = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, now + 10);
  assert.equal(decided.status, 200);
  assert.equal(decided.body.decided, "allowed");
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].capabilityId, "bot:researcher");
});

test("decide stops with authorize for ungranted matching bot and blocked on stale capability gap", async () => {
  const now = 30_000;
  const user = { id: crypto.randomUUID() };
  const account = { user, surface: "web" };
  const tables = makeTables();
  const dispatched = [];
  setCoreRuntimePort(stubPort(dispatched));
  setupDesktopAndBots(tables, user.id, now, [
    { id: "researcher", name: "调研 Bot", title: "市场调研", skills: ["research"] },
    { id: "writer", name: "文案 Bot", title: "品牌文案", skills: ["copywriting"] },
  ]);

  const made = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "竞品分析",
    description: "调研竞品",
    successCriteria: "输出调研",
    tasks: [{ title: "收集竞品", brief: "市场调研", doneWhen: "有数据" }],
  }, user, tables, now);
  const goal = made.body.goal;
  const task = goal.tasks[0];
  tables.coreTasks.get(task.id).requiredCapabilities = ["skill:research"];

  // Only unqualified writer is granted; researcher is online but ungranted.
  const gWriter = await routeOrchestration("POST", "/api/core-agent/grants", {
    capability: "bot:writer",
    action: "work",
    resourceScope: `tasks/${task.id}.txt`,
    decisionMode: "auto",
  }, account, tables, now + 1);
  assert.equal(gWriter.status, 200);

  const authStop = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, now + 2);
  assert.equal(authStop.status, 200);
  assert.equal(authStop.body.decided, "authorize");
  assert.equal(authStop.body.performed, false);
  assert.equal(authStop.body.recommendedBotId, "researcher");
  assert.equal(dispatched.length, 0);

  // Now remove skill:research from researcher -> true capability gap.
  setupDesktopAndBots(tables, user.id, now + 3, [
    { id: "researcher", name: "调研 Bot", title: "市场调研", skills: [] },
    { id: "writer", name: "文案 Bot", title: "品牌文案", skills: ["copywriting"] },
  ]);
  const gapStop = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, now + 4);
  assert.equal(gapStop.status, 200);
  assert.equal(gapStop.body.decided, "blocked");
  assert.equal(gapStop.body.performed, false);
  assert.deepEqual(gapStop.body.missingCapabilities, ["skill:research"]);
  assert.equal(dispatched.length, 0);

  // Follow-up reflects the capability gap as blocked, not decideable.
  const fu = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up`, {}, account, tables, now + 5);
  assert.equal(fu.status, 200);
  assert.equal(fu.body.followUp.decideable, false);
  assert.equal(fu.body.followUp.attention.length, 1);
  assert.equal(fu.body.followUp.attention[0].kind, "blocked");
});

test("decide and follow-up block tasks with unknown side effect status", async () => {
  const now = 40_000;
  const user = { id: crypto.randomUUID() };
  const account = { user, surface: "web" };
  const tables = makeTables();
  const dispatched = [];
  setCoreRuntimePort(stubPort(dispatched));
  setupDesktopAndBots(tables, user.id, now, []);

  const made = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "发送通知",
    description: "避免重复副作用",
    successCriteria: "核对完成",
    tasks: [{ title: "核对通知状态", brief: "检查发送结果", doneWhen: "已核对" }],
  }, user, tables, now);
  const goal = made.body.goal;
  const task = goal.tasks[0];

  await routeOrchestration("POST", "/api/core-agent/grants", {
    capability: "desktop-runtime",
    action: "work",
    resourceScope: `tasks/${task.id}.txt`,
    decisionMode: "auto",
  }, account, tables, now + 1);

  tables.coreSideEffects.set("se-1", {
    id: "se-1",
    ownerUserId: user.id,
    taskId: task.id,
    status: "unknown",
  });

  const decided = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, now + 2);
  assert.equal(decided.status, 200);
  assert.equal(decided.body.decided, "blocked");
  assert.equal(decided.body.unknownSideEffect, true);
  assert.equal(dispatched.length, 0);

  const fu = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up`, {}, account, tables, now + 3);
  assert.equal(fu.status, 200);
  assert.equal(fu.body.followUp.decideable, false);
  assert.equal(fu.body.followUp.attention.length, 1);
  assert.equal(fu.body.followUp.attention[0].kind, "blocked");
});

test("GET /api/core-agent/goals/:id preserves planning metadata on tasks across reads", () => {
  const now = 50_000;
  const user = { id: crypto.randomUUID() };
  const tables = makeTables();
  const made = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "官网改版",
    description: "保留规划字段",
    successCriteria: "上线",
    tasks: [
      { title: "需求调研", brief: "收集用户反馈", doneWhen: "调研文档" },
      { title: "开发上线", brief: "实现页面", doneWhen: "部署成功" },
    ],
  }, user, tables, now);
  const goal = made.body.goal;
  const [t0, t1] = goal.tasks;
  const row1 = tables.coreTasks.get(t1.id);
  row1.requiredCapabilities = ["skill:coding"];
  row1.dependsOnTaskIds = [t0.id];
  row1.planningRationale = "需先完成需求调研";

  const read1 = routeCoreAgent("GET", `/api/core-agent/goals/${goal.id}`, {}, user, tables, now + 1);
  assert.equal(read1.status, 200);
  const read2 = routeCoreAgent("GET", `/api/core-agent/goals/${goal.id}`, {}, user, tables, now + 2);
  assert.equal(read2.status, 200);
  const view1 = read2.body.goal.tasks.find((t) => t.id === t1.id);
  assert.deepEqual(view1.requiredCapabilities, ["skill:coding"]);
  assert.deepEqual(view1.dependsOnTaskIds, [t0.id]);
  assert.equal(view1.planningRationale, "需先完成需求调研");
});


test("decide enforces revoked replay protection strictly on qualifying capability grants", async () => {
  const tables = makeTables();
  const account = { user: { id: "user-revoke-cap", email: "rev@example.com" } };
  const t0 = Date.parse("2026-12-23T08:00:00Z");
  setupDesktopAndBots(tables, account.user.id, t0, [
    { id: "bot-writer", name: "文案助手", status: "ready", skills: ["copywriting"] },
    { id: "bot-coder", name: "前端助手", status: "ready", skills: ["frontend-dev"] },
  ]);

  const created = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "撤销边界校验",
    description: "验证撤销校验仅作用于满足能力的授权",
    successCriteria: "撤销隔离正确",
    tasks: [
      { title: "开发任务", brief: "实现页面", doneWhen: "完成", requiredCapabilities: ["skill:frontend-dev"] },
    ],
  }, account.user, tables, t0);
  const goal = created.body.goal;
  const task = goal.tasks[0];
  tables.coreTasks.get(task.id).requiredCapabilities = ["skill:frontend-dev"];

  // Case A: Grant unqualified bot-writer and revoke it -> must NOT falsely return 403 revoked for bot-coder
  const gWriter = await routeOrchestration("POST", "/api/core-agent/grants", {
    capability: "bot:bot-writer",
    action: "work",
    resourceScope: `tasks/${task.id}.txt`,
    decisionMode: "auto",
  }, account, tables, t0 + 100);
  await routeOrchestration("POST", `/api/core-agent/grants/${gWriter.body.grant.id}/revoke`, {}, account, tables, t0 + 200);

  const resA = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, t0 + 300);
  assert.equal(resA.status, 200);
  assert.equal(resA.body.decided, "authorize");
  assert.equal(resA.body.recommendedBotId, "bot-coder");

  // Case B: Live unqualified grant on bot-writer + revoked qualifying grant on bot-coder -> MUST still return 403 revoked
  await routeOrchestration("POST", "/api/core-agent/grants", {
    capability: "bot:bot-writer",
    action: "work",
    resourceScope: `tasks/${task.id}.txt`,
    decisionMode: "auto",
  }, account, tables, t0 + 400);
  const gCoder = await routeOrchestration("POST", "/api/core-agent/grants", {
    capability: "bot:bot-coder",
    action: "work",
    resourceScope: `tasks/${task.id}.txt`,
    decisionMode: "auto",
  }, account, tables, t0 + 500);
  await routeOrchestration("POST", `/api/core-agent/grants/${gCoder.body.grant.id}/revoke`, {}, account, tables, t0 + 600);

  const resB = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, t0 + 700);
  assert.equal(resB.status, 403);
  assert.equal(resB.body.decided, "revoked");
});
