import assert from "node:assert/strict";
import test from "node:test";

import { generateCorePlan } from "./core-planner.mjs";
import { routeCoreAgent, storeGeneratedPlan } from "./core-agent.mjs";
import { coreAgentExport, CORE_EXPORT_SCHEMA_VERSION } from "./core-export.mjs";
import { formatMemoryContext, memoryContext, selectMemoryContext } from "./memory.mjs";
import { registryFor, setCoreRuntimePort, routeOrchestration } from "./orchestration.mjs";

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

test("S7-A end-to-end multi-bot lifecycle: memory -> plan metadata -> waves -> bot match -> decide -> reconcile -> export", async () => {
  const now = 100_000;
  const user = { id: crypto.randomUUID() };
  const stranger = { id: crypto.randomUUID() };
  const account = { user, surface: "web" };
  const strangerAccount = { user: stranger, surface: "web" };
  const tables = makeTables();

  // Paired desktop with 2 online bots and 1 offline desktop bot.
  tables.desktops.set("desk-online", { id: "desk-online", accountId: user.id, tokenHash: "tok-online" });
  tables.desktops.set("desk-offline", { id: "desk-offline", accountId: user.id, tokenHash: "tok-offline" });
  tables.localExecutions.set(user.id, { enabled: true, confirmed: true });
  tables.coreInventories.set(user.id, {
    desktopBots: {
      "desk-online": {
        seenAt: now,
        bots: [
          { id: "researcher", name: "调研助手", title: "市场调研", description: "竞品分析与调研", skills: ["research"] },
          { id: "writer", name: "文案助手", title: "品牌文案", description: "新品宣传文案", skills: ["copywriting"] },
        ],
      },
      "desk-offline": {
        seenAt: now - 120_000, // expired (>45s) -> offline
        bots: [
          { id: "coder", name: "开发助手", title: "前端开发", description: "官网开发上线", skills: ["coding"] },
        ],
      },
    },
    skills: ["research", "copywriting", "coding"].map((name) => ({ name, enabled: true })),
    mcps: [],
  });

  // Step 1: Ranked memory selection + untrusted framing drops secrets and expired entries.
  tables.coreMemories.set("m-1", { id: "m-1", ownerUserId: user.id, type: "preference", sourceType: "user", status: "active", scope: "user", scopeRef: "", content: "新品宣传文案保持简洁克制", updatedAt: new Date(now - 1000).toISOString() });
  tables.coreMemories.set("m-expired", { id: "m-expired", ownerUserId: user.id, type: "fact", sourceType: "user", status: "active", scope: "user", scopeRef: "", content: "过期的定价策略", validUntil: new Date(now - 5000).toISOString(), updatedAt: new Date(now - 6000).toISOString() });
  tables.coreMemories.set("m-secret", { id: "m-secret", ownerUserId: user.id, type: "fact", sourceType: "user", status: "active", scope: "user", scopeRef: "", content: "api_key=sk-supersecret123456", updatedAt: new Date(now - 500).toISOString() });
  const recalled = memoryContext(tables, user.id, "", now);
  const selectedMemories = selectMemoryContext(recalled, { query: "新品宣传文案", limit: 5, maxChars: 600 });
  assert.equal(selectedMemories.length, 1);
  assert.equal(selectedMemories[0].id, "m-1");
  const framedMemory = formatMemoryContext(selectedMemories);
  assert.ok(framedMemory.includes("新品宣传文案保持简洁克制"));
  assert.equal(framedMemory.includes("sk-supersecret"), false);

  const sourceText = "先调研市场，再写宣传文案，最后开发新品官网。";
  const proposal = {
    title: "新品官网发布",
    description: "完成市场调研、宣传文案和官网上线",
    successCriteria: "三项任务全部验收",
    milestones: [{ title: "首发里程碑" }],
    tasks: [
      { title: "市场调研", brief: "内部调研说明", doneWhen: "输出竞品报告", milestoneIndex: 0, requiredCapabilities: ["skill:research"], rationale: "第一步先调研" },
      { title: "宣传文案", brief: "内部文案说明", doneWhen: "输出首页文案", milestoneIndex: 0, requiredCapabilities: ["skill:copywriting"], rationale: "基于调研写文案", dependsOn: [0] },
      { title: "官网开发", brief: "内部开发说明", doneWhen: "官网可访问", milestoneIndex: 0, requiredCapabilities: ["skill:coding"], rationale: "文案定稿后开发官网", dependsOn: [1] },
    ],
  };
  const generated = await generateCorePlan({
    sourceText, capabilities: registryFor(tables, user.id, now),
    chatFn: async () => ({ text: JSON.stringify({ kind: "proposal", proposal }) }),
  });
  assert.equal(generated.ok, true, generated.message);
  const draft = storeGeneratedPlan(tables, user, sourceText, generated, now).body.plan;
  const path = `/api/core-agent/plans/${draft.id}`;
  const edited = routeCoreAgent("POST", path, {
    action: "edit", expectedRevision: draft.revision, taskKeys: draft.taskKeys,
    proposal: { ...draft.proposal, description: "发布官网并验收" },
  }, user, tables, now);
  assert.equal(edited.status, 200);
  assert.equal(tables.coreTasks.size, 0);
  assert.equal(tables.coreDispatches.size, 0);
  const made = routeCoreAgent("POST", path, {
    action: "accept", expectedRevision: edited.body.plan.revision,
  }, user, tables, now);
  assert.equal(made.status, 200);
  const goal = made.body.goal;
  const t1 = goal.tasks.find((t) => t.title === "市场调研");
  const t2 = goal.tasks.find((t) => t.title === "宣传文案");
  const t3 = goal.tasks.find((t) => t.title === "官网开发");
  assert.deepEqual(t3.dependsOnTaskIds, [t2.id]);
  assert.equal(t1.planningRationale, "第一步先调研");

  // Verify repeated GET preserves all planning metadata (regression guard for TASK_KEYS).
  const readAgain = routeCoreAgent("GET", `/api/core-agent/goals/${goal.id}`, {}, user, tables, now + 1);
  assert.equal(readAgain.status, 200);
  const t2View = readAgain.body.goal.tasks.find((t) => t.id === t2.id);
  assert.deepEqual(t2View.requiredCapabilities, ["skill:copywriting"]);
  assert.deepEqual(t2View.dependsOnTaskIds, [t1.id]);
  assert.equal(t2View.milestoneId, goal.milestones[0].id);

  // Step 3: Topological execution plan waves.
  const execPlan1 = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/execution-plan`, {}, account, tables, now + 2);
  assert.equal(execPlan1.status, 200);
  assert.equal(execPlan1.body.plan.waves.length, 3);
  assert.deepEqual(execPlan1.body.plan.readyTaskIds, [t1.id]);
  assert.equal(execPlan1.body.plan.blockedTasks.length, 2);

  // Step 4: Bot matching & cross-account isolation.
  const match1 = await routeOrchestration("GET", `/api/core-agent/tasks/${t1.id}/bot-matches`, {}, account, tables, now + 3);
  assert.equal(match1.status, 200);
  assert.equal(match1.body.match.status, "approval_required");
  assert.equal(match1.body.match.recommendedBotId, "researcher");

  const match2 = await routeOrchestration("GET", `/api/core-agent/tasks/${t2.id}/bot-matches`, {}, account, tables, now + 3);
  assert.equal(match2.status, 200);
  assert.equal(match2.body.match.status, "blocked_dependency");
  assert.deepEqual(match2.body.match.blockingTaskIds, [t1.id]);

  // Cross-account isolation on all orchestration routes.
  for (const [m, p] of [
    ["GET", `/api/core-agent/goals/${goal.id}/execution-plan`],
    ["GET", `/api/core-agent/goals/${goal.id}/follow-up`],
    ["POST", `/api/core-agent/goals/${goal.id}/follow-up/reconcile`],
    ["POST", `/api/core-agent/goals/${goal.id}/decide`],
    ["GET", `/api/core-agent/tasks/${t1.id}/bot-matches`],
  ]) {
    const denied = await routeOrchestration(m, p, {}, strangerAccount, tables, now + 3);
    assert.equal(denied.status, 404, `${m} ${p} must return 404 for stranger`);
  }

  // Step 5: Stub runtime port for controlled dispatch & reconcile verification.
  const liveAssignments = new Map();
  const dispatched = [];
  setCoreRuntimePort({
    tightenHandoff({ parent, requested }) {
      return { level: requested || parent || "auto", source: "own" };
    },
    async dispatchAssignment(req) {
      const id = crypto.randomUUID();
      dispatched.push({ id, ...req });
      const view = { runtimeAssignmentId: id, rootAssignmentId: id, location: req.location || "local", status: "running", evidence: null };
      liveAssignments.set(id, view);
      return view;
    },
    async readAssignment(_db, _userId, assignmentId) {
      return liveAssignments.get(assignmentId) ?? null;
    },
    async cancelAssignment() {
      return { status: "cancelled" };
    },
  });

  // Grant qualified researcher earlier and unqualified writer later on T1.
  await routeOrchestration("POST", "/api/core-agent/grants", {
    capability: "bot:researcher", action: "work", resourceScope: `tasks/${t1.id}.txt`, decisionMode: "auto",
  }, account, tables, now + 4);
  await routeOrchestration("POST", "/api/core-agent/grants", {
    capability: "bot:writer", action: "work", resourceScope: `tasks/${t1.id}.txt`, decisionMode: "auto",
  }, account, tables, now + 5);

  const goalPath = `/api/core-agent/goals/${goal.id}`;
  const change = (action) => routeCoreAgent("POST", goalPath, { action }, user, tables, now + 5);
  const step = (method, path, body = {}) => routeOrchestration(method, path, body, account, tables, now + 5);
  assert.equal(change("pause").body.goal.status, "paused");
  const beforePauseChecks = snapshot(tables);
  assert.equal((await step("POST", goalPath + "/decide")).status, 409);
  assert.equal((await step("POST", `/api/core-agent/tasks/${t1.id}/dispatch`, {
    capabilityId: "bot:researcher", action: "work",
  })).status, 409);
  assert.deepEqual((await step("GET", goalPath + "/execution-plan")).body.plan.readyTaskIds, []);
  const paused = (await step("GET", goalPath + "/follow-up")).body.followUp;
  assert.equal(paused.decideable, false);
  assert.match(paused.next.reason, /暂停/);
  assert.equal((await step("GET", "/api/core-agent/follow-up")).body.goals[0].decideable, false);
  assert.deepEqual(snapshot(tables), beforePauseChecks);
  assert.equal(dispatched.length, 0);
  assert.equal(change("resume").body.goal.status, "active");
  const d1 = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, now + 6);
  assert.equal(d1.status, 200);
  assert.equal(d1.body.decided, "allowed");
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].taskId, t1.id);
  assert.equal(dispatched[0].capabilityId, "bot:researcher");

  const d1Blocked = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, now + 7);
  assert.equal(d1Blocked.status, 200);
  assert.equal(d1Blocked.body.decided, "blocked");
  const blockedId = d1Blocked.body.task.id;
  assert.ok(blockedId === t2.id || blockedId === t3.id);
  assert.deepEqual(d1Blocked.body.blockingTaskIds, [blockedId === t2.id ? t1.id : t2.id]);
  assert.equal(dispatched.length, 1);

  // Step 6: Complete T1 in runtime store, verify GET follow-up stays read-only, then explicit reconcile settles T1.
  liveAssignments.set(dispatched[0].id, {
    runtimeAssignmentId: dispatched[0].id,
    rootAssignmentId: dispatched[0].id,
    location: "local",
    status: "completed",
    evidence: { toolCalls: 1, okToolCalls: 1, commands: 0, filesChanged: [`tasks/${t1.id}.txt`] },
  });
  const snapBeforeGet = snapshot(tables);
  const fuRead = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/follow-up`, {}, account, tables, now + 8);
  const accFuRead = await routeOrchestration("GET", "/api/core-agent/follow-up", {}, account, tables, now + 8);
  assert.equal(fuRead.status, 200);
  assert.equal(accFuRead.status, 200);
  assert.deepEqual(snapshot(tables), snapBeforeGet);
  assert.equal(tables.coreTasks.get(t1.id).status, "running");

  assert.equal(change("pause").status, 200);
  const rec1 = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/follow-up/reconcile`, {}, account, tables, now + 9);
  assert.equal(rec1.status, 200);
  assert.equal(tables.coreTasks.get(t1.id).status, "completed");

  assert.equal(dispatched.length, 1);
  assert.equal(change("resume").status, 200);

  // Now T2 is unblocked in Wave 2; without a grant, decide recommends writer.
  const execPlan2 = await routeOrchestration("GET", `/api/core-agent/goals/${goal.id}/execution-plan`, {}, account, tables, now + 10);
  assert.deepEqual(execPlan2.body.plan.readyTaskIds, [t2.id]);
  const d2NeedAuth = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, now + 11);
  assert.equal(d2NeedAuth.status, 200);
  assert.equal(d2NeedAuth.body.decided, "authorize");
  assert.equal(d2NeedAuth.body.recommendedBotId, "writer");

  // Grant writer on T2 and advance.
  await routeOrchestration("POST", "/api/core-agent/grants", {
    capability: "bot:writer", action: "work", resourceScope: `tasks/${t2.id}.txt`, decisionMode: "auto",
  }, account, tables, now + 12);
  const d2 = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/decide`, {}, account, tables, now + 13);
  assert.equal(d2.status, 200);
  assert.equal(d2.body.decided, "allowed");
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].taskId, t2.id);
  assert.equal(dispatched[1].capabilityId, "bot:writer");

  // Step 7: Simulate lost runtime record on T2 -> reconcile marks blocked with reason & account follow-up surfaces it.
  liveAssignments.delete(dispatched[1].id);
  const rec2 = await routeOrchestration("POST", `/api/core-agent/goals/${goal.id}/follow-up/reconcile`, {}, account, tables, now + 14);
  assert.equal(rec2.status, 200);
  assert.equal(tables.coreTasks.get(t2.id).status, "blocked");
  const accFuBlocked = await routeOrchestration("GET", "/api/core-agent/follow-up", {}, account, tables, now + 15);
  assert.equal(accFuBlocked.status, 200);
  assert.equal(accFuBlocked.body.summary.needsAttentionCount, 1);
  assert.equal(accFuBlocked.body.goals[0].goalId, goal.id);
  assert.equal(accFuBlocked.body.goals[0].attention.some((a) => a.taskId === t2.id && a.kind === "blocked"), true);
  assert.equal(JSON.stringify(accFuBlocked.body).includes("内部调研说明"), false);

  // Step 8: Export carries schemaVersion 2, identity, planning metadata, dispatches, and zero secrets.
  const tree = routeCoreAgent("GET", "/api/core-agent", {}, user, tables, now + 16).body.coreAgent;
  const exported = coreAgentExport(tree, tables, user.id, now + 17);
  assert.equal(exported.schemaVersion, CORE_EXPORT_SCHEMA_VERSION);
  assert.equal(exported.goals.length, 1);
  const expT2 = exported.goals[0].tasks.find((t) => t.id === t2.id);
  assert.deepEqual(expT2.requiredCapabilities, ["skill:copywriting"]);
  assert.deepEqual(expT2.dependsOnTaskIds, [t1.id]);
  assert.equal(expT2.planningRationale, "基于调研写文案");
  assert.equal(exported.taskHistory.dispatches.length, 2);
  assert.equal(JSON.stringify(exported).includes("tok-online"), false);
});
