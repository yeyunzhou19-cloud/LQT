import assert from "node:assert/strict";
import test from "node:test";

import { routeCoreAgent } from "./core-agent.mjs";
import { setCoreRuntimePort, routeOrchestration, tickBotWork, recoverInterrupted } from "./orchestration.mjs";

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

async function scheduledFixture(mode = "auto", count = 1, chain = []) {
  const tables = makeTables();
  const user = { id: crypto.randomUUID() };
  const account = { user, surface: "web" };
  const dispatched = [];
  const adapter = stubPort(dispatched);
  setCoreRuntimePort({ ...adapter, async dispatchAssignment(req) {
    const result = await adapter.dispatchAssignment(req);
    return { ...result, status: "completed", location: "local", runtimeAssignmentId: chain.length ? crypto.randomUUID() : result.id };
  }, recordAssignmentEvidence(_db, _uid, runtimeAssignmentId, evidence) {
    return { runtimeAssignmentId, location: "local", status: "completed", evidence };
  } });
  user.turns = 5;
  tables.usersById = new Map([[user.id, user]]);
  let now = 1_000_000;
  const bots = chain.length ? chain.map((id) => ({ id, name: id })) : [{ id: "worker", name: "研究", skills: ["research"] }];
  const online = () => setupDesktopAndBots(tables, user.id, now, bots);
  online();
  const goal = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "调研", description: "查资料", successCriteria: "报告",
    tasks: chain.length ? chain.map((id) => ({
      title: id, brief: id, doneWhen: "提交文件",
      criteria: { schemaVersion: 1, criteria: [{
        id: "file-" + id, type: "file_output", required: true, description: "交付 " + id,
        config: { path: "notes/" + id + ".txt", equals: id },
      }] },
    })) : Array.from({ length: count }, (_, i) => ({ title: "资料" + i, brief: "研究", doneWhen: "记录" })),
  }, user, tables, now).body.goal;
  const path = "/api/core-agent/goals/" + goal.id;
  const post = (route, data, as = account) => routeOrchestration("POST", route, data, as, tables, now);
  const change = (action) => routeCoreAgent("POST", path, { action }, user, tables, now);
  change("enable-progress-check");
  for (const task of goal.tasks) {
    const index = chain.indexOf(task.title);
    if (index > 0) tables.coreTasks.get(task.id).dependsOnTaskIds = [goal.tasks.find((row) => row.title === chain[index - 1]).id];
    const grant = await post("/api/core-agent/grants", {
      capability: "bot:" + (chain[index] ?? "worker"), action: "work", decisionMode: mode, resourceScope: "tasks/" + task.id + ".txt",
    });
    assert.equal(grant.status, 200);
  }
  return {
    tables, dispatched, change, goal: tables.goals.get(goal.id),
    desktop: (route, body) => post(route, body, { user, surface: "desktop", desktopId: "desk-1" }),
    configure: (enabled = true, as, quotaLimit = 3) => post(path + "/bot-work", { enabled, confirm: true, quotaLimit }, as),
    advance(refresh = true) { now += 3600000; if (refresh) online(); },
    tick: (save = async () => {}) => tickBotWork(tables, save, () => now),
    revoke: () => post("/api/core-agent/grants/" + [...tables.coreGrants.keys()][0] + "/revoke", {}),
  };
}

test("periodic checks alone never execute, scheduled bot work is bounded and one-shot", async () => {
  const f = await scheduledFixture("auto", 4);
  f.advance();
  await f.tick();
  assert.equal(f.dispatched.length, 0);
  assert.equal((await f.configure(true, { surface: "web", user: { id: "other" } })).status, 404);
  assert.equal((await f.configure()).status, 200);
  assert.equal(f.goal.botWork.remaining, 3);
  await f.tick();
  assert.equal(f.dispatched.length, 0);
  for (let i = 1; i <= 3; i++) {
    f.advance();
    await Promise.all([f.tick(), f.tick()]);
    assert.equal(f.dispatched.length, i);
    assert.equal(f.goal.botWork.remaining, 3 - i);
    assert.equal(f.dispatched.at(-1).capabilityId, "bot:worker");
    assert.equal(f.dispatched.at(-1).level, "auto");
    const path = "/api/core-agent/tasks/" + f.dispatched.at(-1).taskId;
    const assignmentId = "assign-" + i;
    const opened = await f.desktop(path + "/desktop-turn", { event: "opened", assignmentId, quotaProtocol: 1 });
    assert.equal(opened.status, 200);
    const receipt = await f.desktop(path + "/evidence", {
      assignmentId, botId: "worker", okToolCalls: 1, toolCalls: 1, filesChanged: ["report.txt"],
    });
    assert.equal(receipt.status, 200);
    assert.equal(receipt.body.task.status, "completed");
    assert.equal(receipt.body.task.acceptance.outcome, "no_criteria");
    assert.equal(receipt.body.execution.verified, false);
    assert.equal(f.dispatched.length, i);
  }
  f.advance();
  await f.configure();
  await f.tick();
  assert.equal(f.dispatched.length, 3);
});

test("scheduling never widens authorization or races a pause, disable, edit or revocation", async () => {
  for (const mode of ["ask", "full"]) assert.equal((await (await scheduledFixture(mode)).configure()).status, 409);
  for (const stop of [f => f.change("pause"), f => f.configure(false), f => f.revoke(),
    f => { [...f.tables.coreTasks.values()][0].brief = "改动"; }]) {
    const f = await scheduledFixture();
    await f.configure();
    f.advance();
    let saved = false;
    await f.tick(async () => { if (!saved) { saved = true; await stop(f); } });
    assert.equal(saved, true);
    assert.equal(f.dispatched.length, 0);
  }
});

test("offline, failed persistence and interrupted scheduled dispatch fail closed", async () => {
  const f = await scheduledFixture();
  await f.configure();
  f.advance(false);
  await f.tick();
  assert.equal(f.dispatched.length, 0);
  f.advance();
  let snapshot;
  await assert.rejects(f.tick(async () => {
    snapshot = structuredClone(f.tables);
    throw new Error("lost acknowledgement");
  }), /lost acknowledgement/);
  assert.equal(f.dispatched.length, 0);
  recoverInterrupted(snapshot);
  assert.equal([...snapshot.coreTasks.values()][0].blockingReason, "side_effect_unknown");
  await tickBotWork(snapshot, async () => {}, () => 20_000_000);
  assert.equal(f.dispatched.length, 0);
});

test("the desktop must still have the original authorization when opening scheduled work", async () => {
  for (const change of [f => f.change("pause"), f => f.configure(false), f => f.revoke(), f => f.change("disable-progress-check")]) {
    const f = await scheduledFixture();
    await f.configure();
    f.advance();
    await f.tick();
    assert.equal(f.dispatched.length, 1);
    await change(f);
    const opened = await f.desktop("/api/core-agent/tasks/" + f.dispatched[0].taskId + "/desktop-turn", {
      event: "opened", assignmentId: "assign-1", quotaProtocol: 1,
    });
    assert.equal(opened.status, 409);
    assert.notEqual([...f.tables.coreDispatches.values()][0].botTurnClaimed, true);
  }
});

test("scheduled work expires even if the grant is still valid and the service missed every tick", async () => {
  const f = await scheduledFixture();
  await f.configure();
  for (let i = 0; i < 24; i++) f.advance();
  await f.tick();
  assert.equal(f.dispatched.length, 0);
  assert.equal(f.goal.botWork.remaining, 0);
});

test("scheduled quota requires explicit bounds and stops on insufficient funds or legacy state", async () => {
  for (const invalid of [null, 0, 1.5, "1", 4]) {
    const f = await scheduledFixture();
    assert.equal((await f.configure(true, undefined, invalid)).status, 400);
    assert.equal(f.goal.botWork, undefined);
  }
  for (const legacy of [false, true]) {
    const f = await scheduledFixture("auto", 3);
    assert.equal((await f.configure(true, undefined, 1)).status, 200);
    assert.equal(f.goal.botWork.remaining, 1);
    assert.equal((await f.configure(true, undefined, 3)).status, 409);
    if (legacy) delete f.goal.botWork.quotaLimit;
    else f.tables.usersById.get(f.goal.ownerUserId).packs[0].remaining = 0;
    f.advance();
    await f.tick();
    assert.equal(f.dispatched.length, 0);
    assert.equal(f.goal.botWork.remaining, 0);
  }
});

async function scheduledPay(t, f, limit) {
  const { createHash } = await import("node:crypto");
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { keySettings } = await import("./keys.mjs");
  const { handlePay, handlePayRequest, loadPayState, savePayState, startPayServer } = await import("./pay/server.mjs");
  const dir = mkdtempSync(join(tmpdir(), "lqt-quota-"));
  const file = join(dir, "state.json");
  const key = process.env.LINGQITU_PASS_SIGNING_KEY;
  t.after(() => {
    if (key === undefined) delete process.env.LINGQITU_PASS_SIGNING_KEY;
    else process.env.LINGQITU_PASS_SIGNING_KEY = key;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.LINGQITU_PASS_SIGNING_KEY = keySettings().shenzhen.LINGQITU_PASS_SIGNING_KEY;
  assert.equal((await f.configure(true, undefined, limit)).status, 200);
  f.advance();
  const session = createHash("sha256").update("budget-test").digest("hex");
  f.tables.sessions = new Map([[session, f.goal.ownerUserId]]);
  const token = crypto.randomUUID();
  f.tables.desktops.get("desk-1").tokenHash = createHash("sha256").update(token).digest("hex");
  writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(f.tables).map(([name, rows]) => [name, [...rows]]))));
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 4_570_000 });
  const env = { ...keySettings().shenzhen, LINGQITU_PAY_STATE: file };
  const restartAndTick = async () => {
    const server = await startPayServer(0, env);
    try {
      t.mock.timers.tick(30_000);
    } finally {
      server.close();
      await server.writerClosed;
    }
  };
  const desktop = (route, data) => handlePayRequest("POST", route, data, "Bearer " + token, Date.now());
  const request = (method, route, data) => handlePay(method, route, data, "Bearer budget-test", Date.now());
  const goal = () => request("GET", "/api/core-agent/goals/" + f.goal.id, {}).body.goal;
  const nextHour = async (bots) => {
    t.mock.timers.tick(3_570_000);
    if (bots) assert.equal((await desktop("/api/core-agent/inventory", { bots })).status, 200);
    savePayState(file);
    await restartAndTick();
  };
  await restartAndTick();
  return { desktop, request, goal, nextHour, dir,
    usage() {
      savePayState(file);
      return JSON.parse(readFileSync(file, "utf8")).modelUsage.map(([, row]) => row);
    },
    reload() { savePayState(file); loadPayState(file); } };
}

test("scheduled Bot billing binds one Pay turn, survives restart and shows actual holds and charges", async (t) => {
  const f = await scheduledFixture("auto", 3);
  const { desktop, request, goal, reload } = await scheduledPay(t, f, 1);
  assert.equal(f.dispatched.length, 1);
  const botTurn = { taskId: f.dispatched[0].taskId, assignmentId: "assign-1" };
  const path = "/api/core-agent/tasks/" + botTurn.taskId + "/desktop-turn";
  const claim = (data) => desktop(path, data);
  const body = { event: "opened", assignmentId: botTurn.assignmentId };
  assert.equal((await claim(body)).status, 409);
  assert.equal((await claim({ ...body, quotaProtocol: 1 })).status, 200);
  const open = (ref) => request("POST", "/api/cloud/tasks", { botTurn: ref });
  const view = () => goal().botWork;
  assert.equal(open({ ...botTurn, assignmentId: "wrong" }).status, 409);
  const opened = open(botTurn);
  assert.equal(opened.status, 200);
  assert.equal(opened.body.turns, 4);
  assert.equal(view().held, 1);
  assert.equal(view().charged, 0);
  reload();
  assert.equal(open(botTurn).status, 409);
  const settle = () => request("POST", "/api/cloud/tasks/" + opened.body.task.id + "/settle", { reached: true });
  assert.equal(settle().status, 200);
  assert.equal(settle().status, 200);
  assert.equal(view().held, 0);
  assert.equal(view().charged, 1);
  assert.equal(view().quotaLimit, 1);
  assert.equal(open(botTurn).status, 409);
});

test("S7 scheduled handoff survives Pay reload, offline inventory and duplicate receipts within two quota units", async (t) => {
  const chain = ["research", "writer", "review"];
  const f = await scheduledFixture("auto", chain.length, chain);
  const { handleDesktopModel } = await import("./pay/server.mjs");
  const { mkdirSync, readFileSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  f.tables.usersById.get(f.goal.ownerUserId).total = 5;
  const { desktop, request, goal, nextHour, dir, usage } = await scheduledPay(t, f, 2);
  const env = {
    LQT_GATEWAY_ONLY: "1", LQT_OPENAI_API_KEY: "isolated-research-key", LQT_ANTHROPIC_API_KEY: "isolated-writer-key",
    LQT_MODEL_REGISTRY: JSON.stringify({
      version: 1, defaultModel: "gpt-fixture", bots: { research: "gpt-fixture", writer: "claude-fixture" },
      models: [
        { id: "gpt-fixture", provider: "openai", approved: true, enabled: true },
        { id: "claude-fixture", provider: "anthropic", approved: true, enabled: true },
      ],
    }),
  };
  const upstream = [];
  const fetchImpl = async (url, init) => {
    const input = JSON.parse(init.body);
    const claude = new URL(url).hostname === "api.anthropic.com";
    const value = claude ? "writer" : "research";
    upstream.push({ host: new URL(url).hostname, model: input.model, messages: input.messages });
    return Response.json(claude ? {
      content: [{ type: "tool_use", id: "write-2", name: "write", input: { value } }],
      usage: { input_tokens: 17, output_tokens: 6 },
    } : {
      choices: [{ message: { tool_calls: [{ id: "write-1", type: "function",
        function: { name: "write", arguments: JSON.stringify({ value }) } }] } }],
      usage: { prompt_tokens: 13, completion_tokens: 4 },
    });
  };
  const bots = chain.map((id) => ({ id, name: id }));
  const task = (id) => goal().tasks.find((row) => row.title === id);
  const finish = async (botId, step) => {
    const taskId = task(botId).id;
    const assignmentId = task(botId).runtimeAssignmentId;
    assert.ok(assignmentId);
    const path = "/api/core-agent/tasks/" + taskId;
    assert.equal(f.dispatched.length, step);
    assert.equal(f.dispatched.at(-1).capabilityId, "bot:" + botId);
    assert.equal(f.dispatched.at(-1).taskId, taskId);
    assert.equal((await desktop(path + "/desktop-turn", { event: "opened", assignmentId, quotaProtocol: 1 })).status, 200);
    const bill = request("POST", "/api/cloud/tasks", { botTurn: { taskId, assignmentId } });
    assert.equal(bill.status, 200);
    const messages = [{ role: "user", content: "fixture-" + botId }];
    const invoke = () => handleDesktopModel("POST", "/api/cloud/harness", {
      botId: "other", taskId: "other", threadId: "other", messages,
      tools: [{ type: "function", function: { name: "write", parameters: { type: "object", properties: { value: { type: "string" } } } } }],
    }, "Bearer budget-test", Date.now(), { env, fetchImpl, pass: bill.body.pass });
    const output = await invoke();
    assert.equal(output.status, 200);
    assert.equal((await invoke()).status, 409);
    const call = JSON.parse(output.body).choices[0].message.tool_calls[0];
    assert.equal(call.function.name, "write");
    const { value } = JSON.parse(call.function.arguments);
    assert.equal(value, botId);
    mkdirSync(join(dir, "notes"), { recursive: true });
    const file = "notes/" + botId + ".txt";
    const artifact = join(dir, file);
    writeFileSync(artifact, value);
    assert.equal(upstream.length, step);
    assert.deepEqual(upstream.at(-1).messages, messages);
    const row = usage().at(-1);
    assert.equal(row.userId, f.goal.ownerUserId);
    assert.equal(row.taskId, taskId);
    assert.equal(row.botId, botId);
    assert.equal(row.assignmentId, assignmentId);
    assert.equal(row.threadId, "bot-" + botId + "-task-" + taskId);
    assert.equal(row.billingTaskId, bill.body.task.id);
    assert.equal(request("POST", "/api/cloud/tasks/" + bill.body.task.id + "/settle", { reached: true }).status, 200);
    const waitingVersion = task(botId).stateVersion;
    assert.equal(task(botId).status, "verifying");
    const evidence = {
      observationId: crypto.randomUUID(), assignmentId, botId, threadId: "bot-" + botId + "-task-" + taskId,
      toolCalls: 1, okToolCalls: 1, tools: [{ itemId: call.id, name: call.function.name, ok: true }],
      filesChanged: [file], fileContents: [{ path: file, text: readFileSync(artifact, "utf8") }],
    };
    const report = (data) => desktop(path + "/evidence", data);
    assert.equal((await report({ ...evidence, botId: "other" })).status, 409);
    const receipt = await report(evidence);
    assert.equal(receipt.body.persisted, true);
    assert.equal(receipt.body.execution.verified, true);
    assert.equal(task(botId).acceptance.outcome, "completed");
    assert.equal(task(botId).projection.completionBasis, "structured_acceptance");
    assert.ok(task(botId).stateVersion > waitingVersion);
    return () => report(evidence);
  };
  assert.deepEqual(task("writer").dependsOnTaskIds, [task("research").id]);
  assert.deepEqual(task("review").dependsOnTaskIds, [task("writer").id]);
  const replay = await finish("research", 1);
  const version = task("research").stateVersion;
  assert.ok(version > 0);
  await nextHour();
  assert.equal(task("research").stateVersion, version);
  assert.equal(task("research").execution.verified, true);
  assert.equal(task("research").acceptance.outcome, "completed");
  assert.equal(f.dispatched.length, 1);
  assert.equal(goal().botWork.charged, 1);
  assert.equal(task("writer").status, "ready");
  await nextHour(bots);
  assert.equal((await replay()).body.conflictKind, "duplicate_persisted");
  assert.equal(task("research").stateVersion, version);
  assert.equal(goal().botWork.charged, 1);
  await finish("writer", 2);
  await nextHour(bots);
  assert.equal(f.dispatched.length, 2);
  assert.equal(goal().botWork.remaining, 0);
  assert.equal(goal().botWork.charged, 2);
  assert.equal(goal().botWork.held, 0);
  assert.equal(task("review").status, "ready");
  assert.equal(goal().status, "active");
  assert.deepEqual(upstream.map(row => row.host), ["api.openai.com", "api.anthropic.com"]);
  assert.deepEqual(usage().map(row => [row.botId, row.model, row.tokens.input, row.tokens.output]),
    [["research", "gpt-fixture", 13, 4], ["writer", "claude-fixture", 17, 6]]);
});
