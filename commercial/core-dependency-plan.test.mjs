import assert from "node:assert/strict";
import test from "node:test";
import { buildExecutionPlan } from "./core-dependency-plan.mjs";

test("buildExecutionPlan computes topological waves, ready tasks, and blocked dependencies", () => {
  const plan = buildExecutionPlan([
    { id: "t1", title: "市场调研", status: "completed", requiredCapabilities: ["skill:research"] },
    { id: "t2", title: "竞品分析", status: "ready", dependsOnTaskIds: ["t1"], requiredCapabilities: ["skill:research"] },
    { id: "t3", title: "宣传文案", status: "ready", dependsOnTaskIds: ["t2"], requiredCapabilities: ["skill:writing"] },
    { id: "t4", title: "官网开发", status: "ready", dependsOnTaskIds: ["t2"], requiredCapabilities: ["skill:web-dev"] },
  ]);
  assert.deepEqual(plan.completedTaskIds, ["t1"]);
  assert.deepEqual(plan.readyTaskIds, ["t2"]);
  assert.equal(plan.blockedTasks.length, 2);
  assert.deepEqual(plan.blockedTasks.map((b) => b.taskId), ["t3", "t4"]);
  assert.deepEqual(plan.blockedTasks[0].blockingTitles, ["竞品分析"]);
  assert.equal(plan.waves.length, 3);
  assert.deepEqual(plan.waves[0].map((t) => t.taskId), ["t1"]);
  assert.deepEqual(plan.waves[1].map((t) => t.taskId), ["t2"]);
  assert.deepEqual(plan.waves[2].map((t) => t.taskId), ["t3", "t4"]);
  assert.deepEqual(plan.cycleTaskIds, []);
});

test("buildExecutionPlan detects cycles and excludes unknown side-effect tasks from ready list", () => {
  const plan = buildExecutionPlan([
    { id: "a", title: "A", status: "ready", dependsOnTaskIds: ["b"] },
    { id: "b", title: "B", status: "ready", dependsOnTaskIds: ["a"] },
    { id: "c", title: "C", status: "ready" },
  ], { unknownSideEffectTaskIds: new Set(["c"]) });
  assert.deepEqual(plan.cycleTaskIds, ["a", "b"]);
  assert.deepEqual(plan.unknownSideEffectTaskIds, ["c"]);
  assert.deepEqual(plan.readyTaskIds, []);
});
