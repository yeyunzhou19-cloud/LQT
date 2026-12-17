import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { routeCoreAgent } from "./core-agent.mjs";
import { desktopObservation } from "./task-criteria.mjs";
import {
  evaluateAcceptance,
  taskAcceptance,
  validateCommandExecution,
  validateExternalState,
  validateFileOutput,
  validateHumanConfirmation,
} from "./task-acceptance.mjs";

const sentence = JSON.stringify({ schemaVersion: 1, revision: 4, passed: true, criteria: [] });
const dispatchId = "11111111-1111-4111-8111-111111111111";
const runtimeId = "22222222-2222-4222-8222-222222222222";

function row(id, type, required, config, description = id) {
  return { id, type, description, required, config };
}

function bundle(criteria, revision = 1) {
  return { schemaVersion: 1, revision, criteria };
}

const file = row("file", "file_output", true, { path: "notes/a.txt", contains: "来源", passed: true });
const command = row("cmd", "command_execution", true, { cmd: "npm test", exitCode: 0, passed: true });
const external = row("ext", "external_state", true, { target: "issue-1", expect: "open", passed: true });
const human = row("person", "human_confirmation", true, { passed: true });
const four = [file, command, external, human];

function desktop(criteria, extra = {}) {
  return desktopObservation({
    okToolCalls: 2,
    commands: 1,
    filesChanged: ["notes/a.txt", "/etc/passwd"],
    tools: [{ itemId: "t1", ok: true, name: "bash", criterionId: "file", stdout: "来源", exitCode: 0 }],
    criterionId: "file",
    passed: true,
    source: "model",
    ...extra,
  }, {
    surface: "desktop",
    dispatchId,
    runtimeAssignmentId: runtimeId,
    criteriaSnapshot: criteria,
  });
}

function dispatch(criteria, evidence) {
  return { id: dispatchId, criteriaSnapshot: criteria, evidence };
}

test("the validators do not contact a target, and config.passed is not a result", () => {
  const source = readFileSync(new URL("./task-acceptance.mjs", import.meta.url), "utf8");
  assert.equal(/from ["']node:/.test(source), false);
  assert.equal(/\bfetch\s*\(/.test(source), false);
  assert.equal(/\bwriteFile/.test(source), false);
  const pathOnly = validateFileOutput(file, {
    files: [{ path: "notes/a.txt" }],
    okToolCalls: 3,
    passed: true,
    criterionId: "file",
  });
  assert.equal(pathOnly.result, "inconclusive");
  assert.equal(validateFileOutput(file, { files: [{ path: "notes/other.txt", text: "来源" }] }).result, "inconclusive");
  assert.equal(validateFileOutput(file, { files: [{ path: "notes/a.txt", text: "笔记有来源" }] }).result, "passed");
  assert.equal(validateFileOutput(file, { files: [{ path: "notes/a.txt", text: "没有" }] }).result, "failed");
  const claimed = {
    path: "notes/a.txt",
    passed: true,
    accepted: true,
    ok: true,
    verified: true,
    status: "passed",
    result: "passed",
    complete: true,
    completed: true,
  };
  assert.equal(validateFileOutput(row("file", "file_output", true, claimed), {
    files: [{ path: "notes/a.txt", text: "来源" }],
  }).result, "inconclusive");
  assert.equal(validateFileOutput(row("file", "file_output", true, { ...claimed, contains: "来源" }), {
    files: [{ path: "notes/a.txt", text: "没有" }],
  }).result, "failed");
  const jsonFile = row("file", "file_output", true, { path: "notes/a.json", format: "json" });
  assert.equal(validateFileOutput(jsonFile, { files: [{ path: "notes/a.json", text: "not-json" }] }).result, "failed");
  assert.equal(validateFileOutput(jsonFile, { files: [{ path: "notes/a.json", text: "{\"ok\":true}" }] }).result, "passed");
  const shaped = row("file", "file_output", true, { path: "notes/a.json", structure: { source: "来源" } });
  assert.equal(validateFileOutput(shaped, { files: [{ path: "notes/a.json", text: "{\"source\":\"来源\"}" }] }).result, "passed");
  assert.equal(validateFileOutput(shaped, { files: [{ path: "notes/a.json", text: "{\"source\":\"别的\"}" }] }).result, "failed");

  const counts = { commands: 4, okToolCalls: 4, tools: [{ itemId: "t", ok: true, name: "bash" }], criterionId: "cmd" };
  assert.equal(validateCommandExecution(command, counts).result, "inconclusive");
  assert.equal(validateCommandExecution(command, { commands: [{ command: "npm test", stdout: "ok" }] }).result, "inconclusive");
  assert.equal(validateCommandExecution(command, { commands: [{ command: "npm test", exitCode: 0, stdout: "ok" }] }).result, "passed");
  assert.equal(validateCommandExecution(command, { commands: [{ command: "npm test", exitCode: 1 }] }).result, "failed");
  assert.equal(validateCommandExecution(command, { commands: [{ command: "ls", exitCode: 0 }] }).result, "inconclusive");
  assert.equal(validateCommandExecution(row("cmd", "command_execution", true, { cmd: "npm test", passed: true }), {
    commands: [{ command: "npm test", exitCode: 0 }],
  }).result, "inconclusive");

  assert.equal(validateExternalState(external, { okToolCalls: 1, passed: true, state: "open" }).result, "inconclusive");
  assert.equal(validateExternalState(external, { rereads: [{ target: "issue-1", state: "open", write: true }] }).result, "inconclusive");
  assert.equal(validateExternalState(external, { rereads: [{ target: "issue-1", state: "open", read: true, method: "POST" }] }).result, "inconclusive");
  assert.equal(validateExternalState(external, { rereads: [{ target: "issue-1", state: "open", read: true }] }).result, "passed");
  assert.equal(validateExternalState(external, { rereads: [{ target: "issue-1", state: "closed", read: true }] }).result, "failed");
  assert.equal(validateExternalState(row("ext", "external_state", true, { target: "issue-1", passed: true }), {
    rereads: [{ target: "issue-1", state: "open", read: true }],
  }).result, "inconclusive");

  assert.equal(validateHumanConfirmation(human, { passed: true, criterionId: "person", status: "completed" }).result, "inconclusive");
  assert.equal(validateHumanConfirmation(human, { confirmations: [{ criterionId: "person", confirmed: true, by: "desktop" }] }).result, "inconclusive");
  assert.equal(validateHumanConfirmation(human, { confirmations: [{ criterionId: "other", confirmed: true, by: "user" }] }).result, "inconclusive");
  assert.equal(validateHumanConfirmation(human, { confirmations: [{ criterionId: "person", confirmed: true, by: "user" }] }).result, "passed");
  assert.equal(validateHumanConfirmation(human, { confirmations: [{ criterionId: "person", confirmed: false, by: "user" }] }).result, "failed");
});

test("a sentence, a count, an unbound path, and a stale revision do not pass a criterion", () => {
  const criteria = bundle(four);
  const bare = evaluateAcceptance({
    criteria,
    doneWhen: sentence,
    assistantText: "任务已经完成",
    text: sentence,
  });
  assert.equal(bare.computed, true);
  assert.equal(bare.outcome, "needs_review");
  assert.equal(bare.items.every((item) => item.result === "inconclusive"), true);
  assert.notEqual(bare.outcome, "completed");
  assert.deepEqual(bare, evaluateAcceptance({ criteria, model: sentence }));

  const counted = evaluateAcceptance({
    criteria,
    dispatches: [dispatch(criteria, {
      toolCalls: 4,
      okToolCalls: 4,
      commands: 3,
      filesChanged: ["notes/a.txt"],
      summary: "read",
    })],
  });
  assert.equal(counted.evidence.used, 0);
  assert.equal(counted.items.every((item) => item.result !== "passed"), true);
  assert.notEqual(counted.outcome, "completed");

  const observed = desktop(criteria);
  const pathOnly = evaluateAcceptance({
    criteria,
    dispatches: [dispatch(criteria, {
      okToolCalls: 2,
      commands: 1,
      filesChanged: ["notes/a.txt"],
      observations: [observed, { criterionId: "file", source: "web", passed: true, tools: [{ itemId: "x", ok: true, name: "write" }], filesChanged: ["notes/a.txt"] }],
    })],
    files: [{ path: "notes/other.txt", text: "来源" }],
  });
  assert.equal(pathOnly.evidence.matched, true);
  assert.equal(pathOnly.evidence.revision, 1);
  assert.equal(pathOnly.items.find((item) => item.id === "file").result, "inconclusive");
  assert.equal(pathOnly.items.find((item) => item.id === "cmd").result, "inconclusive");
  assert.equal(pathOnly.items.find((item) => item.id === "ext").result, "inconclusive");
  assert.equal(pathOnly.items.find((item) => item.id === "person").result, "inconclusive");
  assert.equal(pathOnly.outcome, "needs_review");

  const stale = bundle([{ ...file, description: "换成新条件" }], 2);
  const staleResult = evaluateAcceptance({
    criteria: stale,
    dispatches: [dispatch(criteria, { observations: [observed], okToolCalls: 9, filesChanged: ["notes/a.txt"] })],
    files: [{ path: "notes/a.txt", text: "笔记有来源" }],
    commands: [{ command: "npm test", exitCode: 0 }],
    rereads: [{ target: "issue-1", state: "open", read: true }],
    confirmations: [{ criterionId: "person", confirmed: true, by: "user" }],
    doneWhen: sentence,
  });
  assert.equal(staleResult.outcome, "criteria_changed");
  assert.equal(staleResult.criteria.revision, 2);
  assert.equal(staleResult.evidence.revision, 1);
  assert.equal(staleResult.evidence.matched, false);
  assert.equal(staleResult.evidence.used, 0);
  assert.equal(staleResult.items.every((item) => item.result === "inconclusive"), true);
  assert.notEqual(staleResult.outcome, "completed");

  assert.equal(evaluateAcceptance({ criteria: bundle([]) }).outcome, "no_criteria");
  assert.equal(evaluateAcceptance({ criteria: null, doneWhen: sentence }).outcome, "no_criteria");
  assert.equal(evaluateAcceptance({ criteria: sentence }).outcome, "no_criteria");
  assert.equal(evaluateAcceptance({ criteria: { schemaVersion: 1, revision: 1, passed: true, criteria: [{ ...file, type: "nope" }] } }).outcome, "no_criteria");
  assert.notEqual(evaluateAcceptance({ criteria: undefined }).outcome, "completed");
});

test("one unmet criterion is not a calculated completion, and needs_review stays unmet", () => {
  const criteria = bundle(four);
  const proof = {
    files: [{ path: "notes/a.txt", text: "笔记有来源" }],
    commands: [{ command: "npm test", exitCode: 0, stdout: "ok" }],
    rereads: [{ target: "issue-1", state: "open", read: true }],
    confirmations: [{ criterionId: "person", confirmed: true, by: "user" }],
  };
  const done = evaluateAcceptance({ criteria, ...proof });
  assert.equal(done.outcome, "completed");
  assert.deepEqual(done.criteria, { schemaVersion: 1, revision: 1 });
  assert.equal(done.items.every((item) => item.result === "passed"), true);

  const missingFile = evaluateAcceptance({
    criteria,
    ...proof,
    files: [{ path: "notes/a.txt" }],
  });
  assert.equal(missingFile.items.find((item) => item.id === "file").result, "inconclusive");
  assert.equal(missingFile.outcome, "partially_completed");
  assert.notEqual(missingFile.outcome, "completed");

  const missingPerson = evaluateAcceptance({ criteria, ...proof, confirmations: [] });
  assert.equal(missingPerson.items.find((item) => item.id === "person").result, "inconclusive");
  assert.equal(missingPerson.outcome, "needs_review");
  assert.notEqual(missingPerson.outcome, "completed");

  const badFile = evaluateAcceptance({
    criteria,
    ...proof,
    files: [{ path: "notes/a.txt", text: "没有" }],
  });
  assert.equal(badFile.items.find((item) => item.id === "file").result, "failed");
  assert.equal(badFile.outcome, "incomplete");
  assert.notEqual(badFile.outcome, "completed");

  const optionalFail = evaluateAcceptance({
    criteria: bundle([file, { ...command, required: false }]),
    files: proof.files,
    commands: [{ command: "npm test", exitCode: 1 }],
  });
  assert.equal(optionalFail.items.find((item) => item.id === "cmd").result, "failed");
  assert.equal(optionalFail.outcome, "incomplete");
  assert.notEqual(optionalFail.outcome, "completed");

  const optionalOpen = evaluateAcceptance({
    criteria: bundle([...four, row("extra", "file_output", false, { path: "notes/b.txt", contains: "别的", passed: true })]),
    ...proof,
  });
  assert.equal(optionalOpen.items.find((item) => item.id === "extra").result, "inconclusive");
  assert.equal(optionalOpen.outcome, "completed");
  for (const result of [missingFile, missingPerson, badFile]) {
    assert.equal(result.items.some((item) => item.required === true && item.result !== "passed"), true);
    assert.notEqual(result.outcome, "completed");
  }
});

test("stored rows keep task status, and counts are not desktop proof", () => {
  const criteria = bundle([file]);
  const task = {
    id: "task-1",
    ownerUserId: "user-a",
    status: "completed",
    doneWhen: sentence,
    criteria,
  };
  const before = structuredClone(task);
  const tables = {
    coreDispatches: new Map([[dispatchId, {
      ...dispatch(criteria, { okToolCalls: 5, commands: 2, filesChanged: ["notes/a.txt"] }),
      taskId: task.id,
      ownerUserId: task.ownerUserId,
    }]]),
    coreHolds: new Map([[task.id, { confirmation: true, criterionId: "file" }]]),
  };
  const result = taskAcceptance(tables, task);
  assert.deepEqual(task, before);
  assert.equal(task.status, "completed");
  assert.equal(result.outcome, "incomplete");
  assert.equal(result.evidence.used, 0);
  assert.equal(result.items[0].result, "inconclusive");
  const hosted = taskAcceptance({
    coreDispatches: new Map([[dispatchId, {
      id: dispatchId,
      taskId: task.id,
      ownerUserId: task.ownerUserId,
      criteriaSnapshot: criteria,
      evidence: {
        okToolCalls: 1,
        commands: 0,
        filesChanged: ["notes/host.txt"],
        tools: [{ itemId: "h", ok: true, name: "write", criterionId: "file" }],
        observations: [{
          source: "desktop",
          criterionId: "file",
          passed: true,
          tools: [{ itemId: "h", ok: true, name: "write" }],
          filesChanged: ["notes/a.txt"],
        }],
        source: "desktop",
      },
    }]]),
  }, task);
  assert.equal(hosted.items[0].result, "inconclusive");
  assert.notEqual(hosted.outcome, "completed");
});

test("the task view calculates acceptance and leaves manual completion on status", () => {
  const tables = {
    coreAgents: new Map(),
    goals: new Map(),
    milestones: new Map(),
    coreTasks: new Map(),
    conversations: new Map(),
    coreDispatches: new Map(),
  };
  const user = { id: "user-a" };
  const made = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "验收",
    description: "只算结果",
    successCriteria: "人能读",
    tasks: [
      { title: "没有", brief: "说明", doneWhen: "有来源" },
      {
        title: "人",
        brief: "说明",
        doneWhen: sentence,
        criteria: { passed: true, criteria: [human, file] },
      },
    ],
  }, user, tables, 1);
  assert.equal(made.status, 200);
  const absent = made.body.goal.tasks.find((item) => item.title === "没有");
  const person = made.body.goal.tasks.find((item) => item.title === "人");
  assert.equal(absent.criteria, undefined);
  assert.equal(absent.acceptance.outcome, "no_criteria");
  assert.equal(absent.acceptance.criteria, null);
  assert.equal(person.status, "ready");
  assert.equal(person.acceptance.computed, true);
  assert.equal(person.acceptance.outcome, "needs_review");
  assert.equal(person.acceptance.items.find((item) => item.id === "person").result, "inconclusive");
  assert.equal(person.acceptance.items.every((item) => item.result !== "passed"), true);
  assert.equal(JSON.stringify(person.acceptance).includes("passed"), false);

  const completed = routeCoreAgent("POST", `/api/core-agent/tasks/${person.id}`, { action: "complete" }, user, tables, 2);
  assert.equal(completed.body.task.status, "completed");
  assert.equal(completed.body.task.doneWhen, sentence);
  assert.equal(completed.body.task.acceptance.outcome, "needs_review");
  assert.equal(completed.body.task.acceptance.items.find((item) => item.id === "person").result, "inconclusive");
  assert.notEqual(completed.body.task.acceptance.outcome, "completed");
  const absentDone = routeCoreAgent("POST", `/api/core-agent/tasks/${absent.id}`, { action: "complete" }, user, tables, 3);
  assert.equal(absentDone.body.task.status, "completed");
  assert.equal(absentDone.body.task.acceptance.outcome, "no_criteria");

  const current = bundle([file]);
  const taskId = person.id;
  tables.coreTasks.get(taskId).criteria = current;
  tables.coreTasks.get(taskId).status = "ready";
  const observation = desktop(current);
  tables.coreDispatches.set(dispatchId, {
    id: dispatchId,
    taskId,
    ownerUserId: user.id,
    criteriaSnapshot: current,
    evidence: { okToolCalls: 2, commands: 1, filesChanged: ["notes/a.txt"], observations: [observation] },
  });
  const matched = routeCoreAgent("GET", `/api/core-agent/goals/${made.body.goal.id}`, {}, user, tables, 5);
  const viewed = matched.body.goal.tasks.find((item) => item.id === taskId);
  assert.equal(viewed.status, "ready");
  assert.equal(viewed.acceptance.evidence.matched, true);
  assert.equal(viewed.acceptance.evidence.used, 1);
  assert.equal(viewed.acceptance.items[0].result, "inconclusive");
  assert.equal(viewed.acceptance.outcome, "incomplete");
  const moved = routeCoreAgent("POST", `/api/core-agent/tasks/${taskId}`, {
    action: "edit",
    criteria: { criteria: [{ ...file, description: "换成新条件" }] },
  }, user, tables, 6);
  assert.equal(moved.body.task.criteria.revision, 2);
  assert.equal(moved.body.task.status, "ready");
  assert.equal(moved.body.task.acceptance.outcome, "criteria_changed");
  assert.equal(moved.body.task.acceptance.evidence.matched, false);
  assert.equal(moved.body.task.acceptance.evidence.revision, 1);
  assert.equal(moved.body.task.acceptance.items.every((item) => item.result !== "passed"), true);
  assert.notEqual(moved.body.task.acceptance.outcome, "completed");
});

test("an empty criteria list is refused on write and is not a pass when loaded", () => {
  const tables = {
    coreAgents: new Map(),
    goals: new Map(),
    milestones: new Map(),
    coreTasks: new Map(),
    conversations: new Map(),
    coreDispatches: new Map(),
  };
  const user = { id: "user-b" };
  const rejected = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "空",
    description: "空列表",
    successCriteria: "人能读",
    tasks: [{ title: "空", brief: "说明", doneWhen: "有来源", criteria: { criteria: [], passed: true } }],
  }, user, tables, 1);
  assert.equal(rejected.status, 400);
  assert.equal([...tables.goals.values()].some((row) => row.title === "空"), false);
  const made = routeCoreAgent("POST", "/api/core-agent/goals", {
    title: "留下",
    description: "先有任务",
    successCriteria: "人能读",
    tasks: [{ title: "旧", brief: "说明", doneWhen: sentence }],
  }, user, tables, 2);
  assert.equal(made.status, 200);
  const task = made.body.goal.tasks[0];
  const stored = tables.coreTasks.get(task.id);
  stored.criteria = { schemaVersion: 1, revision: 4, passed: true, criteria: [] };
  delete stored.criteriaWatermark;
  const read = routeCoreAgent("GET", `/api/core-agent/goals/${made.body.goal.id}`, {}, user, tables, 3);
  const viewed = read.body.goal.tasks.find((item) => item.id === task.id);
  assert.equal(viewed.criteria, undefined);
  assert.equal(viewed.status, "ready");
  assert.equal(viewed.acceptance.outcome, "no_criteria");
  assert.equal(viewed.acceptance.items.length, 0);
  assert.notEqual(viewed.acceptance.outcome, "completed");
  assert.equal(stored.criteria, undefined);
  assert.equal(stored.criteriaWatermark, 4);
  const editEmpty = routeCoreAgent("POST", `/api/core-agent/tasks/${task.id}`, {
    action: "edit",
    criteria: { criteria: [], passed: true },
  }, user, tables, 4);
  assert.equal(editEmpty.status, 400);
  assert.equal(stored.criteria, undefined);
  const restored = routeCoreAgent("POST", `/api/core-agent/tasks/${task.id}`, {
    action: "edit",
    criteria: { criteria: [file], passed: true },
  }, user, tables, 5);
  assert.equal(restored.status, 200);
  assert.equal(restored.body.task.criteria.revision, 5);
  assert.equal(restored.body.task.criteria.passed, undefined);
  assert.equal(restored.body.task.status, "ready");
  assert.notEqual(restored.body.task.acceptance.outcome, "completed");
  assert.equal(restored.body.task.acceptance.items[0].result, "inconclusive");
});

test("file_output acceptance distinguishes valid, wrong, empty, missing, stale, and cross-task observations", () => {
  const taskId = "44444444-4444-4444-8444-444444444444";
  const otherTaskId = "55555555-5555-4555-8555-555555555555";
  const dispatchId = "66666666-6666-4666-8666-666666666666";
  const runtimeAssignmentId = "77777777-7777-4777-8777-777777777777";
  const criteria = {
    schemaVersion: 1,
    revision: 3,
    criteria: [{
      id: "json-file",
      type: "file_output",
      description: "Write valid JSON report",
      required: true,
      config: { path: "notes/report.json", format: "json", structure: { status: "ok" } },
    }],
  };
  const makeDispatch = (obs) => [{
    id: dispatchId,
    taskId,
    criteriaSnapshot: criteria,
    evidence: { observations: [obs] },
  }];

  // 1. Valid content
  const valid = evaluateAcceptance({
    criteria,
    dispatches: makeDispatch({
      source: "desktop",
      taskId,
      dispatchId,
      runtimeAssignmentId,
      criteriaSchemaVersion: 1,
      criteriaRevision: 3,
      tools: [{ itemId: "w1", ok: true, name: "write" }],
      filesChanged: ["notes/report.json"],
      fileContents: [{ path: "notes/report.json", text: '{"status":"ok","count":2}' }],
    }),
  });
  assert.equal(valid.outcome, "completed");
  assert.equal(valid.items[0].result, "passed");

  // 2. Wrong content
  const wrong = evaluateAcceptance({
    criteria,
    dispatches: makeDispatch({
      source: "desktop",
      taskId,
      dispatchId,
      runtimeAssignmentId,
      criteriaSchemaVersion: 1,
      criteriaRevision: 3,
      tools: [{ itemId: "w1", ok: true, name: "write" }],
      filesChanged: ["notes/report.json"],
      fileContents: [{ path: "notes/report.json", text: '{"status":"bad"}' }],
    }),
  });
  assert.equal(wrong.outcome, "incomplete");
  assert.equal(wrong.items[0].result, "failed");

  // 3. Empty file
  const empty = evaluateAcceptance({
    criteria,
    dispatches: makeDispatch({
      source: "desktop",
      taskId,
      dispatchId,
      runtimeAssignmentId,
      criteriaSchemaVersion: 1,
      criteriaRevision: 3,
      tools: [{ itemId: "w1", ok: true, name: "write" }],
      filesChanged: ["notes/report.json"],
      fileContents: [{ path: "notes/report.json", text: "" }],
    }),
  });
  assert.equal(empty.outcome, "incomplete");
  assert.equal(empty.items[0].result, "failed");

  // 4. Missing file (no fileContents)
  const missing = evaluateAcceptance({
    criteria,
    dispatches: makeDispatch({
      source: "desktop",
      taskId,
      dispatchId,
      runtimeAssignmentId,
      criteriaSchemaVersion: 1,
      criteriaRevision: 3,
      tools: [{ itemId: "w1", ok: true, name: "write" }],
      filesChanged: ["notes/report.json"],
    }),
  });
  assert.equal(missing.outcome, "incomplete");
  assert.equal(missing.items[0].result, "inconclusive");
  assert.equal(missing.items[0].reason, "no_content");

  // 5. Stale revision
  const stale = evaluateAcceptance({
    criteria,
    dispatches: makeDispatch({
      source: "desktop",
      taskId,
      dispatchId,
      runtimeAssignmentId,
      criteriaSchemaVersion: 1,
      criteriaRevision: 2,
      tools: [{ itemId: "w1", ok: true, name: "write" }],
      filesChanged: ["notes/report.json"],
      fileContents: [{ path: "notes/report.json", text: '{"status":"ok"}' }],
    }),
  });
  assert.equal(stale.outcome, "incomplete");
  assert.equal(stale.items[0].result, "inconclusive");

  // 6. Cross-task observation
  const crossTask = evaluateAcceptance({
    criteria,
    dispatches: makeDispatch({
      source: "desktop",
      taskId: otherTaskId,
      dispatchId,
      runtimeAssignmentId,
      criteriaSchemaVersion: 1,
      criteriaRevision: 3,
      tools: [{ itemId: "w1", ok: true, name: "write" }],
      filesChanged: ["notes/report.json"],
      fileContents: [{ path: "notes/report.json", text: '{"status":"ok"}' }],
    }),
  });
  assert.equal(crossTask.outcome, "incomplete");
  assert.equal(crossTask.items[0].result, "inconclusive");

  // 7. Truncated or redacted content must not pass structured acceptance
  const truncated = evaluateAcceptance({
    criteria,
    dispatches: makeDispatch({
      source: "desktop",
      taskId,
      dispatchId,
      runtimeAssignmentId,
      criteriaSchemaVersion: 1,
      criteriaRevision: 3,
      tools: [{ itemId: "w1", ok: true, name: "write" }],
      filesChanged: ["notes/report.json"],
      fileContents: [{ path: "notes/report.json", text: '{"status":"ok"}', truncated: true }],
    }),
  });
  assert.equal(truncated.outcome, "incomplete");
  assert.equal(truncated.items[0].result, "inconclusive");
  assert.equal(truncated.items[0].reason, "no_content");

  const redacted = evaluateAcceptance({
    criteria,
    dispatches: makeDispatch({
      source: "desktop",
      taskId,
      dispatchId,
      runtimeAssignmentId,
      criteriaSchemaVersion: 1,
      criteriaRevision: 3,
      tools: [{ itemId: "w1", ok: true, name: "write" }],
      filesChanged: ["notes/report.json"],
      fileContents: [{ path: "notes/report.json", text: '{"status":"ok"}', redacted: true }],
    }),
  });
  assert.equal(redacted.outcome, "incomplete");
  assert.equal(redacted.items[0].result, "inconclusive");
  assert.equal(redacted.items[0].reason, "no_content");

  // 8. Mismatched runtimeAssignmentId
  const wrongAssignment = evaluateAcceptance({
    criteria,
    dispatches: [{
      id: dispatchId,
      taskId,
      runtimeAssignmentId: "88888888-8888-4888-8888-888888888888",
      criteriaSnapshot: criteria,
      evidence: {
        observations: [{
          source: "desktop",
          taskId,
          dispatchId,
          runtimeAssignmentId,
          criteriaSchemaVersion: 1,
          criteriaRevision: 3,
          tools: [{ itemId: "w1", ok: true, name: "write" }],
          filesChanged: ["notes/report.json"],
          fileContents: [{ path: "notes/report.json", text: '{"status":"ok"}' }],
        }],
      },
    }],
  });
  assert.equal(wrongAssignment.outcome, "incomplete");
  assert.equal(wrongAssignment.items[0].result, "inconclusive");
});
