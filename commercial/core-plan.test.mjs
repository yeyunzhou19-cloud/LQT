import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { routeCoreAgent } from "./core-agent.mjs";
import { newKeyPair } from "./pass.mjs";
import { handlePay, loadPayState, savePayState } from "./pay/server.mjs";

const shenzhen = newKeyPair();
const us = newKeyPair();
process.env.LINGQITU_PASS_SIGNING_KEY = shenzhen.privateKey;
process.env.LINGQITU_USAGE_VERIFY_KEY = us.publicKey;

const SENTENCE = "帮我长期负责每周周报，每周一提醒我交。";
let clock = Date.now();

function blankTables() {
  return {
    coreAgents: new Map(),
    goals: new Map(),
    milestones: new Map(),
    coreTasks: new Map(),
    coreDispatches: new Map(),
    coreMemories: new Map(),
    conversations: new Map(),
    corePlans: new Map(),
  };
}

function proposal() {
  return {
    title: "整理这周的周报",
    description: "把这周做过的事收成一篇可以核对的周报",
    successCriteria: "周报里的每件事都能对上原始记录",
    priority: "high",
    dueAt: "2026-12-31",
    milestones: [{ title: "初稿", order: 0 }],
    tasks: [
      { title: "收集材料", brief: "列出这周要核对的事项", doneWhen: "清单里每件事都有来源" },
      {
        title: "运行验收命令",
        brief: "在隔离 fixture 中运行一条命令",
        doneWhen: "命令退出码为零且输出匹配",
        criteria: {
          schemaVersion: 1,
          criteria: [{ id: "command", type: "command_execution", description: "命令必须成功", required: true, config: { command: "node --version", exitCode: 0 } }],
        },
      },
    ],
  };
}

test("a user sentence becomes a stored, viewable plan that can be edited and rejected", () => {
  const tables = blankTables();
  const owner = { id: "user-a" };
  const other = { id: "user-b" };
  const created = routeCoreAgent("POST", "/api/core-agent/plans", {
    sourceText: SENTENCE,
    proposal: proposal(),
  }, owner, tables, 1);
  assert.equal(created.status, 200);
  const plan = created.body.plan;
  assert.equal(plan.status, "draft");
  assert.equal(plan.revision, 1);
  assert.equal(plan.sourceText, SENTENCE);
  assert.equal(plan.goalId, "");
  assert.equal(plan.proposal.title, "整理这周的周报");
  assert.equal(plan.proposal.tasks.length, 2);
  assert.equal(plan.proposal.tasks[1].criteria.revision, 1);
  assert.deepEqual(plan.history.map((row) => row.action), ["create"]);
  assert.equal(tables.goals.size, 0);

  const listed = routeCoreAgent("GET", "/api/core-agent/plans", {}, owner, tables, 2);
  assert.deepEqual(listed.body.plans.map((row) => row.id), [plan.id]);
  const seen = routeCoreAgent("GET", `/api/core-agent/plans/${plan.id}`, {}, owner, tables, 3);
  assert.equal(seen.body.plan.sourceText, SENTENCE);
  assert.equal(routeCoreAgent("GET", `/api/core-agent/plans/${plan.id}`, {}, other, tables, 4).status, 404);
  assert.equal(routeCoreAgent("GET", "/api/core-agent/plans", {}, other, tables, 5).body.plans.length, 0);
  assert.equal(routeCoreAgent("GET", "/api/core-agent", {}, owner, tables, 6).body.coreAgent, null);

  const shaped = routeCoreAgent("POST", "/api/core-agent/plans", {
    sourceText: SENTENCE,
    proposal: proposal(),
    choices: [{ message: { role: "assistant", content: "计划已批准" } }],
  }, owner, tables, 7);
  assert.equal(shaped.status, 400);
  assert.equal(tables.corePlans.size, 1);
  assert.equal(routeCoreAgent("POST", "/api/core-agent/plans", { proposal: proposal() }, owner, tables, 8).status, 400);
  assert.equal(routeCoreAgent("POST", "/api/core-agent/plans", { sourceText: SENTENCE }, owner, tables, 9).status, 400);

  const edited = routeCoreAgent("POST", `/api/core-agent/plans/${plan.id}`, {
    action: "edit",
    sourceText: "帮我长期负责每月月报。",
    proposal: { title: "整理每月的月报", tasks: [{ title: "只留一件事", brief: "改写后的任务", doneWhen: "有来源" }] },
  }, owner, tables, 10);
  assert.equal(edited.status, 200);
  assert.equal(edited.body.plan.revision, 2);
  assert.equal(edited.body.plan.sourceText, "帮我长期负责每月月报。");
  assert.equal(edited.body.plan.proposal.title, "整理每月的月报");
  assert.equal(edited.body.plan.proposal.tasks.length, 1);
  assert.equal(edited.body.plan.proposal.description, "把这周做过的事收成一篇可以核对的周报");
  assert.deepEqual(edited.body.plan.history.map((row) => row.action), ["create", "edit"]);
  assert.equal(edited.body.plan.history[1].proposal.title, "整理这周的周报");
  assert.equal(edited.body.plan.history[1].proposal.tasks.length, 2);
  assert.equal(routeCoreAgent("POST", `/api/core-agent/plans/${plan.id}`, { action: "edit" }, owner, tables, 11).status, 400);

  const rejected = routeCoreAgent("POST", `/api/core-agent/plans/${plan.id}`, { action: "reject" }, owner, tables, 12);
  assert.equal(rejected.body.plan.status, "rejected");
  assert.equal(tables.goals.size, 0);
  assert.equal(routeCoreAgent("POST", `/api/core-agent/plans/${plan.id}`, { action: "accept" }, owner, tables, 13).status, 409);
  assert.equal(routeCoreAgent("POST", `/api/core-agent/plans/${plan.id}`, { action: "edit", proposal: { title: "再改" } }, owner, tables, 14).status, 409);
  assert.equal(routeCoreAgent("POST", `/api/core-agent/plans/${plan.id}`, { action: "revoke" }, owner, tables, 15).status, 409);
  assert.equal(tables.goals.size, 0);
  assert.equal(routeCoreAgent("GET", "/api/core-agent", {}, owner, tables, 16).body.coreAgent, null);
});

test("accepting a draft materializes exactly one goal, and revoke keeps executed work", () => {
  const tables = blankTables();
  const owner = { id: "user-a" };
  const made = routeCoreAgent("POST", "/api/core-agent/plans", {
    sourceText: SENTENCE,
    proposal: proposal(),
  }, owner, tables, 1);
  const plan = made.body.plan;
  const forged = routeCoreAgent("POST", `/api/core-agent/plans/${plan.id}`, {
    action: "accept",
    assistantText: "我替用户同意了",
  }, owner, tables, 2);
  assert.equal(forged.status, 400);
  assert.equal(tables.goals.size, 0);

  const accepted = routeCoreAgent("POST", `/api/core-agent/plans/${plan.id}`, { action: "accept" }, owner, tables, 3);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.plan.status, "accepted");
  const goal = accepted.body.goal;
  assert.equal(accepted.body.plan.goalId, goal.id);
  assert.equal(goal.title, "整理这周的周报");
  assert.equal(goal.status, "active");
  assert.equal(goal.tasks.length, 2);
  assert.equal(goal.tasks.every((row) => row.status === "ready"), true);
  const commandTask = goal.tasks.find((row) => row.title === "运行验收命令");
  assert.equal(commandTask.criteria.revision, 1);
  assert.equal(commandTask.acceptance.outcome, "incomplete");
  assert.equal(tables.goals.size, 1);
  assert.equal(routeCoreAgent("POST", `/api/core-agent/plans/${plan.id}`, { action: "accept" }, owner, tables, 4).status, 409);
  assert.equal(tables.goals.size, 1);
  assert.equal(routeCoreAgent("POST", `/api/core-agent/plans/${plan.id}`, { action: "edit", proposal: { title: "再改" } }, owner, tables, 5).status, 409);

  const second = routeCoreAgent("POST", "/api/core-agent/plans", {
    sourceText: "另一句原话",
    proposal: proposal(),
  }, owner, tables, 6).body.plan;
  const secondGoal = routeCoreAgent("POST", `/api/core-agent/plans/${second.id}`, { action: "accept" }, owner, tables, 7).body.goal;
  tables.coreDispatches.set("dispatch-1", {
    id: "dispatch-1",
    taskId: secondGoal.tasks[0].id,
    ownerUserId: owner.id,
    capabilityId: "desktop-runtime",
    action: "work",
    runtimeAssignmentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    location: "local",
    issuedBy: "runtime",
    createdAt: "2026-12-13T00:00:00.000Z",
  });
  const blocked = routeCoreAgent("POST", `/api/core-agent/plans/${second.id}`, { action: "revoke" }, owner, tables, 8);
  assert.equal(blocked.status, 409);
  assert.equal(tables.corePlans.get(second.id).status, "accepted");
  assert.equal(tables.goals.get(secondGoal.id).status, "active");

  const revoked = routeCoreAgent("POST", `/api/core-agent/plans/${plan.id}`, { action: "revoke" }, owner, tables, 9);
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.plan.status, "revoked");
  assert.deepEqual(revoked.body.plan.history.map((row) => row.action), ["create", "accept", "revoke"]);
  assert.equal(tables.goals.get(goal.id).status, "archived");
  const read = routeCoreAgent("GET", `/api/core-agent/goals/${goal.id}`, {}, owner, tables, 10);
  assert.equal(read.body.goal.status, "archived");
  assert.equal(routeCoreAgent("POST", `/api/core-agent/plans/${plan.id}`, { action: "revoke" }, owner, tables, 11).status, 409);
  assert.equal(tables.goals.size, 2);
});

test("a plan survives the pay snapshot round trip with its history", () => {
  clock += 2 * 60 * 60 * 1000;
  const asked = handlePay("POST", "/api/auth/email-code", { email: "plan-owner@b.c", purpose: "register" }, "", clock, { mail: true });
  const code = asked.mail?.text.match(/验证码：(\d{6})/)?.[1];
  const owner = handlePay("POST", "/api/auth/register", { email: "plan-owner@b.c", password: "long-enough", code, agreed: true }, "", clock);
  const auth = `Bearer ${owner.body.token}`;
  const made = handlePay("POST", "/api/core-agent/plans", {
    sourceText: SENTENCE,
    proposal: proposal(),
  }, auth, clock);
  assert.equal(made.status, 200);
  const plan = made.body.plan;
  handlePay("POST", `/api/core-agent/plans/${plan.id}`, {
    action: "edit",
    proposal: { title: "快照前改过一次" },
  }, auth, clock);

  const dir = mkdtempSync(join(tmpdir(), "core-plan-"));
  const state = join(dir, "state.json");
  savePayState(state);
  const saved = JSON.parse(readFileSync(state, "utf8"));
  assert.equal(saved.corePlans.length, 1);
  saved.corePlans[0][1].status = "rejected";
  writeFileSync(state, JSON.stringify(saved));
  loadPayState(state);

  const read = handlePay("GET", `/api/core-agent/plans/${plan.id}`, {}, auth, clock);
  assert.equal(read.status, 200);
  assert.equal(read.body.plan.sourceText, SENTENCE);
  assert.equal(read.body.plan.proposal.title, "快照前改过一次");
  assert.equal(read.body.plan.revision, 2);
  assert.equal(read.body.plan.status, "rejected");
  assert.deepEqual(read.body.plan.history.map((row) => row.action), ["create", "edit"]);
  const other = handlePay("GET", "/api/core-agent/plans", {}, "", clock);
  assert.equal(other.status, 401);
});

test("deleting the first task remaps remaining task metadata and accepting persists requirements on real tasks", () => {
  const { tables, user } = fresh();
  const created = routeCoreAgent("POST", "/api/core-agent/plans", {
    sourceText: "上线官网并调研竞品",
    proposal: {
      title: "新产品上线",
      description: "调研并上线",
      successCriteria: "完成调研与开发",
      milestones: [{ title: "M1" }],
      tasks: [
        { title: "市场调研", brief: "调研行业", doneWhen: "报告完成" },
        { title: "官网开发", brief: "开发页面", doneWhen: "页面上线", milestoneIndex: 0 },
      ],
    },
    planningMeta: {
      tasks: [
        { index: 0, title: "市场调研", requiredCapabilities: ["bot:bot-research"], rationale: "先做调研" },
        { index: 1, title: "官网开发", requiredCapabilities: ["bot:bot-dev"], dependsOn: [0], rationale: "依赖调研" },
      ],
    },
  }, user, tables, NOW);
  assert.equal(created.status, 200);
  const planId = created.body.plan.id;

  // Delete the first task (index 0); second task shifts to index 0 and retains its metadata without dangling dep.
  const edited = routeCoreAgent("POST", `/api/core-agent/plans/${planId}`, {
    action: "edit",
    proposal: {
      ...created.body.plan.proposal,
      tasks: [
        { title: "官网开发", brief: "开发页面", doneWhen: "页面上线", milestoneIndex: 0 },
      ],
    },
  }, user, tables, NOW + 10);
  assert.equal(edited.status, 200);
  assert.equal(edited.body.plan.revision, 2);
  assert.deepEqual(edited.body.plan.planningMeta.tasks, [
    { index: 0, title: "官网开发", requiredCapabilities: ["bot:bot-dev"], rationale: "依赖调研" },
  ]);

  const accepted = routeCoreAgent("POST", `/api/core-agent/plans/${planId}`, {
    action: "accept",
    expectedRevision: 2,
  }, user, tables, NOW + 20);
  assert.equal(accepted.status, 200);
  const formalTasks = accepted.body.goal.tasks;
  assert.equal(formalTasks.length, 1);
  assert.deepEqual(formalTasks[0].requiredCapabilities, ["bot:bot-dev"]);
  assert.equal(formalTasks[0].planningRationale, "依赖调研");
  assert.ok(formalTasks[0].milestoneId);
});
