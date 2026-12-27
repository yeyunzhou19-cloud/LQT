import assert from "node:assert/strict";
import test from "node:test";

import { routeCoreAgent } from "./core-agent.mjs";
import { coreAgentExport, CORE_EXPORT_SCHEMA_VERSION } from "./core-export.mjs";
import { checkDueGoals, routeOrchestration } from "./orchestration.mjs";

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
    coreMemories: new Map(),
  };
}

function snapshot(tables) {
  const dump = (m) => JSON.stringify([...(m?.entries?.() ?? [])].sort(([a], [b]) => String(a).localeCompare(String(b))));
  return {
    goals: dump(tables.goals),
    tasks: dump(tables.coreTasks),
    dispatches: dump(tables.coreDispatches),
    audit: dump(tables.coreAudit),
    memories: dump(tables.coreMemories),
  };
}

test("GET /api/core-agent/follow-up aggregates active goals by urgency, stays read-only, and isolates accounts", async () => {
  const now = 60_000;
  const user = { id: crypto.randomUUID() };
  const other = { id: crypto.randomUUID() };
  const account = { user, surface: "web" };
  const tables = makeTables();
  tables.desktops.set("desk-1", { id: "desk-1", accountId: user.id, tokenHash: "tok" });
  tables.localExecutions.set(user.id, { enabled: true, confirmed: true });

  // Goal 1: decideable (has live auto grant)
  const g1 = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "可推进目标", description: "已授权", successCriteria: "完成",
    tasks: [{ title: "执行步骤", brief: "内部机密说明不应泄露", doneWhen: "完成" }],
  }, user, tables, now).body.goal;
  await routeOrchestration("POST", "/api/core-agent/grants", {
    capability: "desktop-runtime", action: "work", resourceScope: `tasks/${g1.tasks[0].id}.txt`, decisionMode: "auto",
  }, account, tables, now + 1);

  // Goal 2: failed task (highest urgency)
  const g2 = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "失败目标", description: "执行失败", successCriteria: "恢复",
    tasks: [{ title: "失败步骤", brief: "失败上下文", doneWhen: "完成" }],
  }, user, tables, now + 2).body.goal;
  tables.coreTasks.get(g2.tasks[0].id).status = "failed";

  // Goal 3: completed goal (must be excluded from active follow-up summary)
  const g3 = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "已完成目标", description: "已结束", successCriteria: "结束",
    tasks: [{ title: "旧步骤", brief: "旧说明", doneWhen: "完成" }],
  }, user, tables, now + 3).body.goal;
  tables.goals.get(g3.id).status = "completed";

  // Other user's goal (must be isolated)
  routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "他人目标", description: "隔离测试", successCriteria: "隔离",
    tasks: [{ title: "他人步骤", brief: "他人内容", doneWhen: "完成" }],
  }, other, tables, now + 4);

  const before = snapshot(tables);
  const res = await routeOrchestration("GET", "/api/core-agent/follow-up", {}, account, tables, now + 10);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.deepEqual(snapshot(tables), before);
  assert.equal(res.body.summary.totalGoals, 2);
  assert.equal(res.body.summary.needsAttentionCount, 1);
  assert.equal(res.body.summary.decideableCount, 1);
  // Failed goal must sort ahead of decideable goal.
  assert.equal(res.body.goals[0].goalId, g2.id);
  assert.equal(res.body.goals[0].attention[0].kind, "failed");
  assert.equal(res.body.goals[1].goalId, g1.id);
  assert.equal(res.body.goals[1].decideable, true);
  // Must not leak task brief or other user's goal.
  const text = JSON.stringify(res.body);
  assert.equal(text.includes("内部机密说明不应泄露"), false);
  assert.equal(text.includes("他人目标"), false);
});

test("coreAgentExport additively includes sanitized planning metadata under schemaVersion 2", () => {
  const now = 70_000;
  const user = { id: crypto.randomUUID() };
  const tables = makeTables();
  const made = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "导出测试", description: "保留规划字段", successCriteria: "可导出",
    milestones: [{ title: "阶段一" }],
    tasks: [
      { title: "调研", brief: "市场调研", doneWhen: "报告", milestoneIndex: 0 },
      { title: "文案", brief: "写文案", doneWhen: "成稿", milestoneIndex: 0 },
    ],
  }, user, tables, now);
  const goal = made.body.goal;
  const [t0, t1] = goal.tasks;
  const row1 = tables.coreTasks.get(t1.id);
  row1.requiredCapabilities = ["skill:copywriting", "sk-secret1234567890"];
  row1.dependsOnTaskIds = [t0.id];
  row1.planningRationale = "先调研后写文案";

  const tree = routeCoreAgent("GET", "/api/core-agent", {}, user, tables, now + 1).body.coreAgent;
  const pkg = coreAgentExport(tree, tables, user.id, now + 2);
  assert.equal(pkg.schemaVersion, CORE_EXPORT_SCHEMA_VERSION);
  const exportedTask1 = pkg.goals[0].tasks.find((t) => t.id === t1.id);
  assert.equal(exportedTask1.milestoneId, goal.milestones[0].id);
  assert.deepEqual(exportedTask1.requiredCapabilities, ["skill:copywriting"]);
  assert.deepEqual(exportedTask1.dependsOnTaskIds, [t0.id]);
  assert.equal(exportedTask1.planningRationale, "先调研后写文案");
});

test("periodic checks require owner opt-in, survive reload, coalesce missed hours and never dispatch", () => {
  const user = { id: crypto.randomUUID() };
  const tables = makeTables();
  tables.usersById = new Map([[user.id, user]]);
  const goal = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "进度", description: "检查", successCriteria: "完成",
    tasks: [{ title: "调研", brief: "整理资料", doneWhen: "生成报告" }],
  }, user, tables, 1).body.goal;
  const path = "/api/core-agent/goals/" + goal.id;
  const change = (action, now, owner = user) => routeCoreAgent("POST", path, { action }, owner, tables, now);
  const hour = 3600000;
  assert.equal(checkDueGoals(tables, 1), 0);
  assert.equal(change("enable-progress-check", 2, { id: "other" }).status, 404);
  assert.equal(change("enable-progress-check", 2).status, 200);
  assert.equal(checkDueGoals(tables, 2), 1);
  const read = (progressId, owner = user) => routeCoreAgent("POST", path, { action: "read-progress-check", progressId }, owner, tables, 3);
  const first = tables.goals.get(goal.id).progressCheck;
  assert.equal(first.unread, true);
  assert.equal(read(first.progressId, { id: "other" }).status, 404);
  assert.equal(read("wrong").status, 409);
  assert.equal(first.unread, true);
  assert.equal(read(first.progressId).body.goal.progressCheck.unread, false);
  assert.equal(read(first.progressId).status, 200);
  assert.equal(change("enable-progress-check", 3).body.goal.progressCheck.nextAt, hour + 2);
  assert.equal(checkDueGoals(tables, 3), 0);
  tables.goals = new Map(JSON.parse(JSON.stringify([...tables.goals])));
  assert.equal(change("pause", 4).status, 200);
  assert.equal(checkDueGoals(tables, hour + 2), 0);
  assert.equal(change("resume", 3 * hour).status, 200);
  assert.equal(checkDueGoals(tables, 3 * hour), 1);
  assert.equal(checkDueGoals(tables, 3 * hour), 0);
  const check = routeCoreAgent("GET", path, {}, user, tables, 3 * hour).body.goal.progressCheck;
  assert.equal(check.nextAt, 4 * hour);
  assert.equal(check.progressId, first.progressId);
  assert.equal(check.unread, false);
  assert.ok(check.reason);
  const tasks = tables.coreTasks;
  tables.coreTasks = null;
  for (const at of [4 * hour, 4 * hour + 60000, 4 * hour + 180000]) {
    assert.equal(checkDueGoals(tables, at), 1);
    assert.equal(checkDueGoals(tables, at), 0);
  }
  tables.coreTasks = tasks;
  const failed = tables.goals.get(goal.id).progressCheck;
  assert.equal(failed.unread, true);
  assert.notEqual(failed.progressId, first.progressId);
  assert.equal(read(first.progressId).status, 409);
  assert.equal(failed.unread, true);
  assert.equal(checkDueGoals(tables, 5 * hour), 0);
  assert.equal(change("disable-progress-check", 5 * hour).status, 200);
  assert.equal(change("enable-progress-check", 6 * hour).status, 200);
  assert.equal(change("disable-progress-check", 6 * hour).status, 200);
  assert.equal(checkDueGoals(tables, 7 * hour), 0);
  assert.equal(tables.coreDispatches.size, 0);
  assert.equal(tables.coreAudit.size, 0);
});
