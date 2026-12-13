import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { routeCoreAgent } from "./core-agent.mjs";
import { CORE_EXPORT_EVIDENCE_POLICY, CORE_EXPORT_FILENAME, CORE_EXPORT_REDACTION, CORE_EXPORT_SCHEMA_VERSION } from "./core-export.mjs";
import { newKeyPair } from "./pass.mjs";
import { handlePay, handlePayRequest, loadPayState, savePayState } from "./pay/server.mjs";
import { storedCriteria } from "./task-criteria.mjs";
import { exportCoreAgent } from "../site/public/app/dispatch.js";
import { corePackageFile } from "../site/public/app/goals.js";

const shenzhen = newKeyPair();
const us = newKeyPair();
process.env.LINGQITU_PASS_SIGNING_KEY = shenzhen.privateKey;
process.env.LINGQITU_USAGE_VERIFY_KEY = us.publicKey;

const PAY = "http://127.0.0.1:8787";
const MAIL = { mail: true };
const MEMORY = "只有主人记得的句子";
const OTHER_TITLE = "别人的目标不要出现";
const SECRET_KEY = "sk-testsecretkey123";
const SECRET_EVENT = "runtime-secret-event";
const SMTP = "smtps://user:password@mail.example/secret";
const ENGINE_KEY = "sk-enginekeyshouldnotexport";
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

function goalInput(title) {
  return {
    title,
    description: "把这周做过的事收成一篇可以核对的周报",
    successCriteria: "周报里的每件事都能对上原始记录",
    priority: "high",
    dueAt: "2026-12-31",
    milestones: [{ title: "初稿", order: 0 }, { title: "定稿", order: 1 }],
    tasks: [{ title: "收集材料", brief: "列出这周要核对的事项", doneWhen: "清单里每件事都有来源" }],
  };
}

function blankTables() {
  return {
    coreAgents: new Map(),
    goals: new Map(),
    milestones: new Map(),
    coreTasks: new Map(),
    coreDispatches: new Map(),
    coreMemories: new Map(),
    conversations: new Map(),
  };
}

test("the package is versioned and keeps one account's identity, goals, and task history", () => {
  const tables = blankTables();
  const owner = { id: "user-a" };
  const other = { id: "user-b" };
  const created = routeCoreAgent("POST", "/api/core-agent/goals", goalInput("整理这周的周报"), owner, tables, 1_700_000_000_000);
  assert.equal(created.status, 200);
  const goal = created.body.goal;
  const task = goal.tasks[0];
  const assignment = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  tables.coreDispatches.set("dispatch-live", {
    id: "dispatch-live",
    taskId: task.id,
    ownerUserId: owner.id,
    capabilityId: "desktop-runtime",
    action: "read",
    resourceScope: `tasks/${task.id}.txt`,
    runtimeAssignmentId: assignment,
    location: "local",
    issuedBy: "runtime",
    verified: true,
    runtimeStatus: "completed",
    createdAt: "2026-11-30T00:00:00.000Z",
    correlationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    apiKey: SECRET_KEY,
    authorization: "Bearer super-secret-token-value",
    events: [{ text: SECRET_EVENT }],
    rootAssignmentId: "root-should-not-export",
  });
  const opaque = "c".repeat(43);
  tables.coreDispatches.set("dispatch-later", {
    id: "dispatch-later",
    taskId: task.id,
    ownerUserId: owner.id,
    capabilityId: "company-hosted-chat",
    action: "converse",
    resourceScope: "api_key=abcdEFGH1234",
    runtimeAssignmentId: opaque,
    location: "cloud",
    issuedBy: "runtime",
    verified: false,
    runtimeStatus: "verifying",
    createdAt: "2026-11-30T01:00:00.000Z",
    correlationId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  });
  tables.coreDispatches.set("dispatch-retained", {
    id: "dispatch-retained",
    taskId: task.id,
    ownerUserId: owner.id,
    capabilityId: "retained-dispatch-hidden",
    action: "read",
    runtimeAssignmentId: assignment,
    location: "local",
    issuedBy: "runtime",
    createdAt: "2026-11-29T00:00:00.000Z",
    retainUntil: "2026-12-07T00:00:00.000Z",
  });
  tables.coreDispatches.set("dispatch-other", {
    id: "dispatch-other",
    taskId: task.id,
    ownerUserId: other.id,
    capabilityId: "other-dispatch-hidden",
    action: "read",
    runtimeAssignmentId: assignment,
    location: "cloud",
    issuedBy: "runtime",
    createdAt: "2026-11-30T02:00:00.000Z",
  });
  tables.coreMemories.set("memory-1", {
    id: "memory-1",
    ownerUserId: owner.id,
    content: MEMORY,
    type: "fact",
    sourceType: "user",
    confidence: "stated",
    status: "active",
    scope: "user",
    scopeRef: "",
    createdAt: "2026-11-30T00:00:00.000Z",
    updatedAt: "2026-11-30T00:00:00.000Z",
    history: [
      { content: "password=hunter2", sourceType: "inference", status: "invalid", at: "2026-11-01T00:00:00.000Z" },
      { content: "更早的一句", sourceType: "user", status: "invalid", at: "2026-11-02T00:00:00.000Z" },
    ],
  });
  tables.coreMemories.set("memory-secret", {
    id: "memory-secret",
    ownerUserId: owner.id,
    content: "password=hunter2",
    type: "fact",
    sourceType: "user",
    status: "active",
    scope: "user",
    createdAt: "2026-11-30T00:00:00.000Z",
    updatedAt: "2026-11-30T00:00:00.000Z",
  });
  tables.coreMemories.set("memory-other", {
    id: "memory-other",
    ownerUserId: other.id,
    content: "别人的记忆不要出现",
    type: "fact",
    sourceType: "user",
    status: "active",
    scope: "user",
    createdAt: "2026-11-30T00:00:00.000Z",
    updatedAt: "2026-11-30T00:00:00.000Z",
  });
  tables.coreMemories.set("memory-kept", {
    id: "memory-kept",
    ownerUserId: owner.id,
    content: "保留期里的记忆",
    type: "fact",
    status: "active",
    scope: "user",
    retainUntil: "2026-12-07T00:00:00.000Z",
    createdAt: "2026-11-29T00:00:00.000Z",
    updatedAt: "2026-11-29T00:00:00.000Z",
  });
  tables.coreMemories.set("memory-stale", {
    id: "memory-stale",
    ownerUserId: owner.id,
    content: "已经过期的句子",
    type: "fact",
    sourceType: "user",
    confidence: "stated",
    status: "active",
    scope: "user",
    validUntil: "2023-01-01T00:00:00.000Z",
    createdAt: "2023-01-01T00:00:00.000Z",
    updatedAt: "2023-01-01T00:00:00.000Z",
  });
  tables.coreAgents.get(created.body.coreAgent.id).engineKey = ENGINE_KEY;
  const parked = routeCoreAgent("POST", `/api/core-agent/goals/${goal.id}/tasks`, {
    title: "旧数据",
    brief: "快照里标成了 active",
    doneWhen: "读出来是待派发",
  }, owner, tables, 1_700_000_050_000);
  const stored = tables.coreTasks.get(task.id);
  stored.status = "active";
  stored.runtimeAssignmentId = "run-smuggled";
  stored.assigneeRef = "bot-1";
  const old = tables.coreTasks.get(parked.body.task.id);
  old.status = "active";
  old.runtimeAssignmentId = "run-old";
  old.assigneeRef = "bot-old";

  const exported = routeCoreAgent("GET", "/api/core-agent/export", {}, owner, tables, 1_700_000_111_000);
  assert.equal(exported.status, 200);
  assert.equal(exported.headers["content-disposition"], `attachment; filename="${CORE_EXPORT_FILENAME}"`);
  assert.equal(exported.headers["cache-control"], "no-store");
  const body = exported.body;
  assert.equal(body.schemaVersion, CORE_EXPORT_SCHEMA_VERSION);
  assert.equal(body.redaction, CORE_EXPORT_REDACTION);
  assert.equal(body.format, "core-agent");
  const remembered = body.memories.find((row) => row.id === "memory-1");
  assert.equal(remembered.content, MEMORY);
  assert.equal(remembered.ownerUserId, owner.id);
  assert.deepEqual(remembered.history.map((row) => row.content), ["更早的一句"]);
  const staleMemory = body.memories.find((row) => row.id === "memory-stale");
  assert.equal(staleMemory.expired, true);
  assert.equal(staleMemory.notice, "已过期，不再当作事实。");
  assert.equal(body.memories.every((row) => row.ownerUserId === owner.id), true);
  assert.equal(body.exportedAt, new Date(1_700_000_111_000).toISOString());
  assert.equal(body.identity.id, created.body.coreAgent.id);
  assert.equal(body.identity.ownerUserId, owner.id);
  assert.equal(body.identity.displayName, "主助理");
  assert.equal(body.goals.length, 1);
  assert.equal(body.goals[0].title, "整理这周的周报");
  assert.deepEqual(body.goals[0].milestones.map((row) => row.title), ["初稿", "定稿"]);
  const collected = body.taskHistory.tasks.find((row) => row.id === task.id);
  const oldView = body.taskHistory.tasks.find((row) => row.id === parked.body.task.id);
  assert.equal(collected.title, "收集材料");
  assert.equal(collected.status, "ready");
  assert.equal(collected.runtimeAssignmentId, assignment);
  assert.equal(collected.execution.location, "local");
  assert.equal(oldView.status, "ready");
  assert.equal(oldView.runtimeAssignmentId, "");
  assert.equal(oldView.execution, undefined);
  assert.deepEqual(body.taskHistory.dispatches.map((row) => row.id), ["dispatch-live", "dispatch-later"]);
  assert.equal(body.taskHistory.dispatches[0].runtimeAssignmentId, assignment);
  assert.equal(body.taskHistory.dispatches[0].capabilityId, "desktop-runtime");
  assert.equal(Object.hasOwn(body.taskHistory.dispatches[1], "runtimeAssignmentId"), false);
  assert.equal(Object.hasOwn(body.taskHistory.dispatches[1], "resourceScope"), false);
  const again = routeCoreAgent("GET", "/api/core-agent/export", {}, owner, tables, 1_700_000_111_000);
  assert.deepEqual(again.body, body);
  const text = JSON.stringify(body);
  for (const hidden of ["password=hunter2", "别人的记忆不要出现", "保留期里的记忆", SECRET_KEY, SECRET_EVENT, ENGINE_KEY, opaque, "super-secret-token-value", "root-should-not-export", "retained-dispatch-hidden", "other-dispatch-hidden", "api_key=abcdEFGH1234", "bot-1", "bot-old", "run-smuggled", "run-old", other.id]) {
    assert.equal(text.includes(hidden), false, hidden);
  }
  const otherPackage = routeCoreAgent("GET", "/api/core-agent/export", {}, other, tables, 1_700_000_111_000);
  assert.equal(otherPackage.body.identity, null);
  assert.equal(JSON.stringify(otherPackage.body).includes(MEMORY), false);
  assert.equal(otherPackage.body.memories.some((row) => row.content === "别人的记忆不要出现"), true);
  assert.equal(otherPackage.body.memories.every((row) => row.ownerUserId === other.id), true);
  assert.equal(routeCoreAgent("GET", "/api/core-agent/export", {}, null, tables, 1_700_000_111_000).status, 401);
  assert.equal(routeCoreAgent("POST", "/api/core-agent/export", { confirm: true }, owner, tables, 1_700_000_111_000).status, 404);
  assert.equal(tables.goals.size, 1);
});

test("the package carries criteria, acceptance, state semantics, and cleaned evidence", () => {
  const tables = blankTables();
  const owner = { id: "user-a" };
  const input = goalInput("整理这周的周报");
  input.tasks[0].criteria = {
    schemaVersion: 1,
    criteria: [
      { id: "command", type: "command_execution", description: "周报脚本运行成功", required: true, config: { command: "node build-report.js", exitCode: 0, stdoutContains: "report-ok" } },
    ],
  };
  const created = routeCoreAgent("POST", "/api/core-agent/goals", input, owner, tables, 1_700_000_000_000);
  assert.equal(created.status, 200);
  const task = created.body.goal.tasks[0];
  const stored = tables.coreTasks.get(task.id);
  const criteria = storedCriteria(stored.criteria);
  assert.equal(criteria.revision, 1);
  const dispatchId = "99999999-9999-4999-8999-999999999999";
  const assignment = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  tables.coreDispatches.set(dispatchId, {
    id: dispatchId,
    taskId: task.id,
    ownerUserId: owner.id,
    capabilityId: "desktop-runtime",
    action: "run",
    resourceScope: `tasks/${task.id}.txt`,
    runtimeAssignmentId: assignment,
    location: "local",
    issuedBy: "runtime",
    verified: true,
    runtimeStatus: "completed",
    createdAt: "2026-11-30T00:00:00.000Z",
    correlationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    criteriaSnapshot: criteria,
    evidence: {
      commands: 2,
      toolCalls: 3,
      okToolCalls: 3,
      filesChanged: ["reports/week.md", "/etc/passwd", "../secret.txt"],
      commandResults: [
        { command: "node build-report.js", exitCode: 0, stdout: "report-ok\nAuthorization: Bearer abcdefghijklmnop\n-----BEGIN PRIVATE KEY-----\nMIIBsecret\n-----END PRIVATE KEY-----\ntoken=hunter2rest" },
        { command: "curl -H api_key=secretvalue https://example.com", exitCode: 0 },
      ],
      observations: [
        {
          source: "desktop",
          dispatchId,
          runtimeAssignmentId: assignment,
          criteriaRevision: 1,
          criteriaSchemaVersion: 1,
          desktopId: "desk-1",
          tools: [{ itemId: "tool-1", ok: true, name: "READ_FILE" }],
          filesChanged: ["reports/week.md"],
        },
      ],
    },
    apiKey: SECRET_KEY,
    events: [{ text: SECRET_EVENT }],
    modelText: "模型回复正文不要导出",
  });

  const exported = routeCoreAgent("GET", "/api/core-agent/export", {}, owner, tables, 1_700_000_111_000);
  assert.equal(exported.status, 200);
  const body = exported.body;
  assert.equal(body.schemaVersion, CORE_EXPORT_SCHEMA_VERSION);
  assert.equal(body.evidencePolicy, CORE_EXPORT_EVIDENCE_POLICY);

  const view = body.taskHistory.tasks.find((row) => row.id === task.id);
  assert.equal(view.criteria.schemaVersion, 1);
  assert.equal(view.criteria.revision, 1);
  assert.equal(view.criteria.criteria.length, 1);
  assert.equal(view.criteria.criteria[0].config.command, "node build-report.js");
  assert.equal(view.criteriaWatermark, 1);
  assert.equal(view.acceptance.computed, true);
  assert.equal(view.acceptance.outcome, "completed");
  assert.equal(view.acceptance.criteria.revision, 1);
  assert.equal(view.acceptance.items[0].result, "passed");
  assert.equal(view.stateSemantics.task.status, "ready");
  assert.equal(view.stateSemantics.runtime.status, "completed");
  assert.equal(view.stateSemantics.acceptance.outcome, "completed");
  assert.equal(view.stateSemantics.completion.basis, "none");
  assert.equal(view.stateSemantics.completion.verified, false);

  const dispatch = body.taskHistory.dispatches.find((row) => row.id === dispatchId);
  assert.equal(dispatch.criteriaSnapshot.revision, 1);
  assert.deepEqual(dispatch.criteriaSnapshot.criteria.map((row) => row.id), ["command"]);
  assert.equal(dispatch.evidence.commands, 2);
  assert.equal(dispatch.evidence.toolCalls, 3);
  assert.deepEqual(dispatch.evidence.filesChanged, ["reports/week.md"]);
  assert.equal(dispatch.evidence.commandResults.length, 1);
  assert.equal(dispatch.evidence.commandResults[0].command, "node build-report.js");
  assert.equal(dispatch.evidence.commandResults[0].exitCode, 0);
  assert.match(dispatch.evidence.commandResults[0].stdout, /report-ok/);
  assert.match(dispatch.evidence.commandResults[0].stdout, /\[redacted\]/);
  assert.equal(dispatch.evidence.observations.length, 1);
  assert.equal(dispatch.evidence.observations[0].source, "desktop");
  assert.equal(dispatch.evidence.observations[0].criteriaRevision, 1);
  assert.deepEqual(dispatch.evidence.observations[0].tools, [{ itemId: "tool-1", ok: true, name: "READ_FILE" }]);
  assert.deepEqual(dispatch.evidence.observations[0].filesChanged, ["reports/week.md"]);
  assert.equal(Object.hasOwn(dispatch, "events"), false);
  assert.equal(Object.hasOwn(dispatch, "modelText"), false);

  const text = JSON.stringify(body);
  for (const shown of ["report-ok", "evidencePolicy", "stateSemantics", "criteriaSnapshot"]) {
    assert.equal(text.includes(shown), true, shown);
  }
  for (const hidden of ["hunter2rest", "MIIBsecret", "abcdefghijklmnop", "secretvalue", "etc/passwd", "secret.txt", "模型回复正文不要导出", SECRET_EVENT, SECRET_KEY]) {
    assert.equal(text.includes(hidden), false, hidden);
  }
});

test("a signed-in web session and its paired desktop download the same package", async () => {
  const owner = signUp("export-owner@b.c");
  const other = signUp("export-other@b.c");
  const auth = `Bearer ${owner.body.token}`;
  const otherAuth = `Bearer ${other.body.token}`;
  const made = handlePay("POST", "/api/core-agent/goals", goalInput("整理这周的周报"), auth, clock);
  assert.equal(made.status, 200);
  const remembered = handlePay("POST", "/api/core-agent/memories", {
    type: "fact", content: MEMORY, sourceType: "user", scope: "user",
  }, auth, clock);
  assert.equal(remembered.status, 200);
  handlePay("POST", "/api/core-agent/goals", goalInput(OTHER_TITLE), otherAuth, clock);
  const task = made.body.goal.tasks[0];
  const parked = handlePay("POST", `/api/core-agent/goals/${made.body.goal.id}/tasks`, {
    title: "旧数据",
    brief: "快照里标成了 active",
    doneWhen: "读出来是待派发",
  }, auth, clock);
  assert.equal(parked.status, 200);
  const assignment = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const dir = mkdtempSync(join(tmpdir(), "core-export-"));
  const state = join(dir, "state.json");
  savePayState(state);
  const saved = JSON.parse(readFileSync(state, "utf8"));
  const stored = saved.coreTasks.find((row) => row[0] === parked.body.task.id);
  stored[1].status = "active";
  stored[1].runtimeAssignmentId = "";
  stored[1].assigneeRef = "bot-smuggled";
  const password = saved.users.find((row) => row[0] === "export-owner@b.c")[1].password;
  saved.usersById.find((row) => row[0] === owner.body.user.id)[1].smtpUrl = SMTP;
  saved.coreAgents.find((row) => row[0] === made.body.coreAgent.id)[1].engineKey = ENGINE_KEY;
  saved.coreDispatches.push(["dispatch-owner", {
    id: "dispatch-owner",
    taskId: task.id,
    ownerUserId: owner.body.user.id,
    capabilityId: "desktop-runtime",
    action: "read",
    resourceScope: `tasks/${task.id}.txt`,
    runtimeAssignmentId: assignment,
    location: "local",
    issuedBy: "runtime",
    verified: true,
    runtimeStatus: "completed",
    createdAt: "2026-11-30T03:00:00.000Z",
    correlationId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    apiKey: SECRET_KEY,
    events: [{ text: SECRET_EVENT }],
  }]);
  writeFileSync(state, JSON.stringify(saved));
  loadPayState(state);

  const anonymous = handlePay("GET", "/api/core-agent/export", {}, "", clock);
  assert.equal(anonymous.status, 401);
  assert.equal(JSON.stringify(anonymous.body).includes("整理这周的周报"), false);
  const posted = handlePay("POST", "/api/core-agent/export", { confirm: true }, auth, clock);
  assert.equal(posted.status, 404);
  const before = handlePay("GET", "/api/approvals", {}, auth, clock);
  const exported = handlePay("GET", "/api/core-agent/export", {}, auth, clock);
  const after = handlePay("GET", "/api/approvals", {}, auth, clock);
  assert.equal(exported.status, 200);
  assert.equal(exported.body.schemaVersion, CORE_EXPORT_SCHEMA_VERSION);
  assert.equal(exported.body.redaction, CORE_EXPORT_REDACTION);
  assert.equal(exported.body.format, "core-agent");
  assert.equal(exported.body.memories.some((row) => row.content === MEMORY && row.ownerUserId === owner.body.user.id), true);
  assert.equal(exported.body.identity.id, made.body.coreAgent.id);
  assert.equal(exported.body.identity.ownerUserId, owner.body.user.id);
  assert.equal(exported.body.goals[0].title, "整理这周的周报");
  assert.deepEqual(exported.body.goals[0].milestones.map((row) => row.title), ["初稿", "定稿"]);
  const historyTask = exported.body.taskHistory.tasks.find((row) => row.id === task.id);
  const parkedView = exported.body.taskHistory.tasks.find((row) => row.id === parked.body.task.id);
  assert.equal(historyTask.runtimeAssignmentId, assignment);
  assert.equal(parkedView.status, "ready");
  assert.equal(parkedView.runtimeAssignmentId, "");
  assert.equal(parkedView.assigneeRef, "");
  assert.equal(exported.body.taskHistory.dispatches[0].id, "dispatch-owner");
  assert.equal(exported.body.taskHistory.dispatches[0].runtimeAssignmentId, assignment);
  assert.equal(after.body.approvals.length, before.body.approvals.length);
  const text = JSON.stringify(exported.body);
  for (const hidden of [SECRET_KEY, SECRET_EVENT, SMTP, ENGINE_KEY, password, OTHER_TITLE, other.body.user.id, "bot-smuggled"]) {
    assert.equal(text.includes(hidden), false, hidden);
  }
  assert.equal(exported.body.memories.every((row) => row.ownerUserId === owner.body.user.id), true);
  const repeated = handlePay("GET", "/api/core-agent/export", {}, auth, clock);
  assert.deepEqual(repeated.body, exported.body);

  const hidden = handlePay("GET", "/api/core-agent/export", {}, otherAuth, clock);
  assert.equal(hidden.status, 200);
  assert.equal(JSON.stringify(hidden.body).includes("整理这周的周报"), false);
  assert.equal(JSON.stringify(hidden.body).includes(MEMORY), false);
  assert.equal(hidden.body.goals[0].title, OTHER_TITLE);
  assert.equal(handlePay("GET", `/api/core-agent/export/${owner.body.user.id}`, {}, otherAuth, clock).status, 404);

  const paired = handlePay("POST", "/api/cloud/desktops", {}, auth, clock);
  assert.equal(paired.status, 200);
  const desktop = `Bearer ${paired.body.token}`;
  const desk = await handlePayRequest("GET", "/api/core-agent/export", {}, desktop, clock);
  assert.equal(desk.status, 200);
  assert.deepEqual(desk.body, exported.body);
  const refused = await handlePayRequest("POST", "/api/account/delete", { confirm: true }, desktop, clock);
  assert.equal(refused.status, 401);
  const still = await handlePayRequest("GET", "/api/core-agent", {}, auth, clock);
  assert.equal(still.body.coreAgent.id, made.body.coreAgent.id);
  assert.equal(still.body.coreAgent.goals[0].title, "整理这周的周报");
  const me = handlePay("GET", "/api/auth/me", {}, auth, clock);
  assert.equal(me.status, 200);
  assert.equal(me.body.user.id, owner.body.user.id);

  const calls = [];
  const fetchImpl = async (url, init) => {
    const parsed = new URL(String(url));
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined;
    const authorization = new Headers(init?.headers).get("authorization") ?? "";
    calls.push({ method, path: parsed.pathname, body, authorization });
    const result = await handlePayRequest(method, parsed.pathname, body ?? {}, authorization, clock);
    return new Response(JSON.stringify(result.body), { status: result.status });
  };
  const downloaded = await exportCoreAgent({ fetchImpl, payOrigin: PAY, token: owner.body.token });
  assert.equal(downloaded.ok, true);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].path, "/api/core-agent/export");
  assert.equal(calls[0].body, undefined);
  assert.equal(calls[0].authorization, auth);
  assert.equal(downloaded.file.filename, "lingqitu-core-agent.json");
  assert.equal(downloaded.file.type, "application/json");
  assert.deepEqual(JSON.parse(downloaded.file.text), exported.body);
  const fromDesktop = await exportCoreAgent({ fetchImpl, payOrigin: PAY, token: paired.body.token });
  assert.equal(fromDesktop.ok, true);
  assert.deepEqual(fromDesktop.package, exported.body);
  assert.equal(calls[1].authorization, desktop);
  const signedOut = await exportCoreAgent({ fetchImpl, payOrigin: PAY, token: "" });
  assert.equal(signedOut.ok, false);
  assert.equal(calls.length, 2);

  const page = readFileSync(new URL("../site/public/app/index.html", import.meta.url), "utf8");
  const goals = page.indexOf('id="goals"');
  const button = page.indexOf('id="export-core"');
  const memories = page.indexOf('id="memories"');
  assert.ok(goals !== -1 && goals < button && button < memories);
  assert.match(page, /id="goals" hidden/);
  assert.match(page, /id="export-lead"/);
  assert.match(page, /导出这个账号的主助理身份、目标、任务记录和记忆，保存为 JSON 文件。密码、密钥和令牌不会写入文件。文件只下载到这个浏览器，不会发到邮箱。/);
  assert.match(page, />导出 JSON</);
  assert.match(page, /exportCoreAgent\(/);
  assert.match(page, /sayExport\("", false\)/);
  assert.equal(page.includes("操作这台电脑"), false);
  assert.match(page, /购买尚未开放：这里只展示套餐，不会打开支付宝，也不会自动扣款。/);
  assert.equal(page.includes("innerHTML"), false);
  const file = corePackageFile(exported.body);
  assert.equal(file.filename, CORE_EXPORT_FILENAME);
  assert.equal(readFileSync(new URL("./pay/server.mjs", import.meta.url), "utf8").includes("const PAYMENTS_OPEN = false;"), true);
  assert.equal(readFileSync(new URL("./core-export.mjs", import.meta.url), "utf8").includes("core-dispatch"), false);
});
