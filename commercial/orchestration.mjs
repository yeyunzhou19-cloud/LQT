/** Dispatch a core-agent task through the existing runtime.
 * The pay snapshot keeps the dispatch id. The runtime store is the execution record.
 * Model text alone cannot mark the task completed. Spend, send, and delete still nod. */

import { tmpdir } from "node:os";
import { join } from "node:path";

import { accountPath, accountRuntimeDir, readAccountFile, removeAccountFile, writeAccountFile } from "./account-runtime.mjs";
import { actionRisk, createGrant, evaluatePolicy, matchingGrant, publicGrant, retainAccountAudit, revokeGrant, writeAudit } from "./authorization.mjs";
import { buildRegistry, findCapability, sanitizeInventory } from "./capability-registry.mjs";
import { routeCoreAgent } from "./core-agent.mjs";
import { memoryContext, rememberVerifiedResult } from "./memory.mjs";
import { retainOwned } from "./retention.mjs";

const NETWORK = "网络错误，稍后重试";
const NOT_NOW = "这一步现在不能做。";
const MODEL_REFUSAL = "模型回复不能把目标标成完成。";
const MODES = new Set(["ask", "edits", "auto", "full"]);
const RANK = { ask: 0, edits: 1, auto: 2, full: 3 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RUNNABLE = new Set(["read", "delete", "converse"]);

let port = null;
let rootDir = "";
let hostedCall = null;

export function setCoreRuntimePort(next) { port = next; }
export function setRuntimeRoot(dir) { rootDir = typeof dir === "string" ? dir : ""; }
export function setHostedCall(fn) { hostedCall = typeof fn === "function" ? fn : null; }

function runtimeRoot() {
  return rootDir || join(tmpdir(), "lingqitu-pay-runtimes");
}

function fallbackTighten({ parent, requested }) {
  if (requested === "custom" || parent === "custom") return { level: "ask", source: "tightened", refused: true };
  if (!Object.hasOwn(RANK, parent) || !Object.hasOwn(RANK, requested)) return { level: "ask", source: "tightened" };
  if (RANK[requested] > RANK[parent]) return { level: parent, source: "tightened" };
  return { level: requested, source: "own" };
}

async function handoffTighten() {
  const adapter = await runtimePort();
  return adapter?.tightenHandoff ?? fallbackTighten;
}

async function runtimePort() {
  if (port?.dispatchAssignment && port?.tightenHandoff && port?.readAssignment && port?.cancelAssignment) return port;
  try {
    const loaded = await import("../server/core-dispatch.ts");
    port = loaded;
    return loaded;
  } catch {
    return null;
  }
}

function fail(status, message) {
  return { status, body: { ok: false, message } };
}

function recordOf(body) {
  return body && typeof body === "object" && !Array.isArray(body) ? body : {};
}

function stamp(now) {
  return new Date(now).toISOString();
}

function pathId(raw) {
  try { return decodeURIComponent(String(raw ?? "")); } catch { return ""; }
}

function modelReply(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  if (Array.isArray(body.choices)) return true;
  if (typeof body.assistantText === "string" || typeof body.assistant === "string") return true;
  if (body.role === "assistant") return true;
  return Array.isArray(body.messages) && body.messages.some((row) => row && row.role === "assistant");
}

function ensureMaps(tables) {
  for (const name of ["coreDispatches", "coreGrants", "coreAudit", "coreInventories", "coreHolds"]) {
    if (!tables[name]) tables[name] = new Map();
  }
}

function agentFor(tables, userId) {
  let found = null;
  for (const row of tables.coreAgents?.values?.() ?? []) {
    if (!row || row.retainUntil || row.ownerUserId !== userId) continue;
    if (!found || String(row.createdAt) < String(found.createdAt)) found = row;
  }
  return found;
}

function desktopPaired(tables, userId) {
  for (const row of tables.desktops?.values?.() ?? []) if (row?.accountId === userId) return true;
  return false;
}

function registryFor(tables, userId) {
  return buildRegistry({
    desktopPaired: desktopPaired(tables, userId),
    localExecution: tables.localExecutions?.get(userId) ?? null,
    inventory: tables.coreInventories?.get(userId) ?? null,
  });
}

function actorOf(account) {
  if (account.surface === "desktop" && account.desktopId) return `desktop:${account.desktopId}`;
  return `user:${account.user.id}`;
}

function ownFile(task) {
  return `tasks/${task.id}.txt`;
}

function evidenceOk(view) {
  const evidence = view?.evidence;
  if (!evidence || view.status !== "completed") return false;
  const tools = Number(evidence.okToolCalls) || 0;
  const commands = Number(evidence.commands) || 0;
  const files = Array.isArray(evidence.filesChanged) ? evidence.filesChanged.length : 0;
  return tools > 0 || commands > 0 || files > 0;
}

function publicEvidence(evidence) {
  if (!evidence) return null;
  const summary = evidence.summary === "read" || evidence.summary === "delete" ? evidence.summary : "";
  return {
    toolCalls: Number(evidence.toolCalls) || 0,
    okToolCalls: Number(evidence.okToolCalls) || 0,
    commands: Number(evidence.commands) || 0,
    ...(summary ? { summary } : {}),
  };
}

function notifyFor(decision) {
  if (decision === "completed" || decision === "failed" || decision === "needs_approval") return decision;
  return "";
}

function audit(tables, account, fields, now) {
  const notifyKind = notifyFor(fields.decision);
  return writeAudit(tables, {
    id: crypto.randomUUID(),
    ownerUserId: account.user.id,
    actorRef: actorOf(account),
    targetRef: fields.targetRef,
    capability: fields.capability,
    action: fields.action,
    resourceScope: fields.resourceScope,
    decision: fields.decision,
    timestamp: stamp(now),
    correlationId: fields.correlationId,
    ...(notifyKind ? { notifyKind } : {}),
  });
}

function goalOf(tables, task) {
  const goal = tables.goals?.get(task.goalId);
  if (!goal || goal.retainUntil || goal.ownerUserId !== task.ownerUserId) return null;
  return goal;
}

function mutableGoal(goal) {
  return goal.status === "active" || goal.status === "paused";
}

function taskOf(tables, userId, taskId) {
  const id = UUID.test(taskId) ? taskId.toLowerCase() : "";
  const task = id ? tables.coreTasks?.get(id) : null;
  if (!task || task.retainUntil || task.ownerUserId !== userId) return null;
  return task;
}

function latestDispatch(tables, task) {
  let found = null;
  for (const row of tables.coreDispatches.values()) {
    if (!row || row.retainUntil || row.taskId !== task.id || row.ownerUserId !== task.ownerUserId || row.issuedBy !== "runtime") continue;
    if (!found || String(row.createdAt) > String(found.createdAt)) found = row;
  }
  return found;
}

function homeOf(userId) {
  return accountRuntimeDir(runtimeRoot(), userId);
}

async function readLive(row) {
  const adapter = await runtimePort();
  const home = homeOf(row.ownerUserId);
  if (!adapter || !home) return null;
  return adapter.readAssignment(home.runtimeDb, row.ownerUserId, row.runtimeAssignmentId, row.location);
}

function applyOutcome(task, view) {
  const verified = evidenceOk(view);
  if (view.status === "cancelled") task.status = "cancelled";
  else if (view.status === "failed") task.status = "failed";
  else if (view.status === "completed" && verified) task.status = "completed";
  else if (view.status === "completed") task.status = "verifying";
  else if (view.status === "needs_input") task.status = "waiting_approval";
  else task.status = "running";
  return verified;
}

async function executeAction(tables, userId, action, relative, task, signal) {
  if (action === "read") {
    writeAccountFile(runtimeRoot(), userId, relative, task.brief);
    const bytes = readAccountFile(runtimeRoot(), userId, relative);
    if (!bytes || bytes.toString("utf8") !== task.brief) return null;
    return { text: "", evidence: { toolCalls: 1, okToolCalls: 1, summary: "read" } };
  }
  if (action === "delete") {
    const removed = removeAccountFile(runtimeRoot(), userId, relative);
    if (!removed) return null;
    return { text: "", evidence: { toolCalls: 1, okToolCalls: 1, summary: "delete" } };
  }
  if (action === "converse") {
    if (!hostedCall) return null;
    const memories = memoryContext(tables, userId, task.goalId);
    const reply = await hostedCall({ brief: task.brief, doneWhen: task.doneWhen, memories, signal });
    const text = reply && typeof reply.text === "string" ? reply.text.slice(0, 2000) : "";
    return { text, evidence: undefined };
  }
  return null;
}

async function runDispatch(account, tables, task, capability, action, scope, level, now, correlationId) {
  if (action === "converse" && !hostedCall) return fail(409, NOT_NOW);
  const home = homeOf(account.user.id);
  const adapter = await runtimePort();
  if (!home || !adapter || !accountPath(runtimeRoot(), account.user.id, scope)) return fail(503, NETWORK);
  let view;
  try {
    view = await adapter.dispatchAssignment({
      userId: account.user.id,
      runtimeDbPath: home.runtimeDb,
      taskId: task.id,
      brief: task.brief,
      doneWhen: task.doneWhen,
      capabilityId: capability.id,
      level,
      location: capability.environment,
      execute: async (signal) => {
        const produced = await executeAction(tables, account.user.id, action, scope, task, signal);
        if (!produced) throw new Error("no execution");
        return produced;
      },
    });
  } catch {
    task.status = "failed";
    task.updatedAt = stamp(now);
    const row = audit(tables, account, {
      targetRef: `task:${task.id}`, capability: capability.id, action, resourceScope: scope, decision: "failed", correlationId,
    }, now);
    return { status: 502, body: { ok: false, message: "执行没有完成。", notify: row.notify ?? null } };
  }
  const verified = applyOutcome(task, view);
  task.updatedAt = stamp(now);
  const dispatch = {
    id: crypto.randomUUID(),
    taskId: task.id,
    ownerUserId: account.user.id,
    capabilityId: capability.id,
    action,
    resourceScope: scope,
    runtimeAssignmentId: view.runtimeAssignmentId,
    rootAssignmentId: view.rootAssignmentId,
    location: view.location,
    issuedBy: "runtime",
    verified,
    runtimeStatus: view.status,
    createdAt: stamp(now),
    correlationId,
  };
  tables.coreDispatches.set(dispatch.id, dispatch);
  if (verified && task.status === "completed") rememberVerifiedResult(tables, task, view.evidence, now);
  const decision = task.status === "completed" ? "completed" : task.status === "failed" ? "failed" : task.status === "running" ? "running" : "verifying";
  const row = audit(tables, account, {
    targetRef: `task:${task.id}`, capability: capability.id, action, resourceScope: scope, decision, correlationId,
  }, now);
  const goal = routeCoreAgent("GET", `/api/core-agent/goals/${task.goalId}`, {}, account.user, tables, now);
  return {
    status: 200,
    body: {
      ok: true,
      performed: verified,
      task: goal.body?.goal?.tasks?.find((item) => item.id === task.id) ?? null,
      goal: goal.body?.goal ?? null,
      execution: {
        runtimeAssignmentId: view.runtimeAssignmentId,
        location: view.location,
        verified,
        status: view.status,
        events: view.events,
        evidence: publicEvidence(view.evidence),
      },
      ...(row.notify ? { notify: row.notify } : {}),
    },
  };
}

async function dispatchTask(account, tables, taskId, body, now) {
  if (modelReply(body)) return fail(400, MODEL_REFUSAL);
  const task = taskOf(tables, account.user.id, taskId);
  if (!task) return fail(404, "没有这个任务。");
  const goal = goalOf(tables, task);
  if (!goal || !mutableGoal(goal)) return fail(409, NOT_NOW);
  if (["completed", "archived", "cancelled", "failed"].includes(task.status)) return fail(409, NOT_NOW);
  const list = registryFor(tables, account.user.id);
  const capability = findCapability(list, body.capabilityId);
  if (!capability || capability.availability !== "available") return fail(409, NOT_NOW);
  if (capability.environment !== "cloud" && capability.environment !== "local") return fail(409, NOT_NOW);
  const declared = capability.actions.find((row) => row.name === body.action);
  if (!declared) return fail(400, "没有这项操作。");
  const scope = ownFile(task);
  const parent = "full";
  const requested = MODES.has(body.approvalMode) ? body.approvalMode : parent;
  const grant = matchingGrant(tables.coreGrants, account.user.id, capability.id, body.action, scope, now);
  const policy = evaluatePolicy({
    action: body.action,
    parentLevel: parent,
    requestedLevel: requested,
    confirm: body.confirm === true,
    grant,
    resourceScope: scope,
    ownerUserId: account.user.id,
    now,
  }, await handoffTighten());
  const correlationId = crypto.randomUUID();
  if (!policy.allowed) {
    const decision = policy.path === "nod" ? "needs_approval" : "refused";
    if (policy.path === "nod") {
      task.status = "waiting_approval";
      task.updatedAt = stamp(now);
      tables.coreHolds.set(task.id, {
        taskId: task.id,
        ownerUserId: account.user.id,
        capabilityId: capability.id,
        action: body.action,
        resourceScope: scope,
      });
    }
    const row = audit(tables, account, {
      targetRef: `task:${task.id}`, capability: capability.id, action: body.action, resourceScope: scope, decision, correlationId,
    }, now);
    const read = routeCoreAgent("GET", `/api/core-agent/goals/${task.goalId}`, {}, account.user, tables, now);
    return {
      status: policy.path === "nod" ? 200 : 403,
      body: {
        ok: policy.path === "nod",
        performed: false,
        message: policy.reason,
        task: read.body?.goal?.tasks?.find((item) => item.id === task.id) ?? null,
        ...(row.notify ? { notify: row.notify } : {}),
      },
    };
  }
  if (!RUNNABLE.has(body.action)) return fail(409, NOT_NOW);
  return runDispatch(account, tables, task, capability, body.action, scope, policy.approvalMode, now, correlationId);
}

async function approveTask(account, tables, taskId, body, now) {
  if (modelReply(body)) return fail(400, MODEL_REFUSAL);
  const task = taskOf(tables, account.user.id, taskId);
  if (!task) return fail(404, "没有这个任务。");
  const hold = tables.coreHolds.get(task.id);
  if (!hold || hold.ownerUserId !== account.user.id || task.status !== "waiting_approval") return fail(409, NOT_NOW);
  if (body.confirm !== true) {
    const row = audit(tables, account, {
      targetRef: `task:${task.id}`, capability: hold.capabilityId, action: hold.action, resourceScope: hold.resourceScope,
      decision: "needs_approval", correlationId: crypto.randomUUID(),
    }, now);
    return { status: 200, body: { ok: true, performed: false, message: "这一步还没有点头。", ...(row.notify ? { notify: row.notify } : {}) } };
  }
  const list = registryFor(tables, account.user.id);
  const capability = findCapability(list, hold.capabilityId);
  if (!capability || capability.availability !== "available") return fail(409, NOT_NOW);
  const adapter = await runtimePort();
  if (!adapter) return fail(503, NETWORK);
  const policy = evaluatePolicy({
    action: hold.action,
    parentLevel: "full",
    requestedLevel: "full",
    confirm: true,
    grant: matchingGrant(tables.coreGrants, account.user.id, hold.capabilityId, hold.action, hold.resourceScope, now),
    resourceScope: hold.resourceScope,
    ownerUserId: account.user.id,
    now,
  }, adapter.tightenHandoff);
  if (!policy.allowed) return fail(403, policy.reason || NOT_NOW);
  tables.coreHolds.delete(task.id);
  return runDispatch(account, tables, task, capability, hold.action, hold.resourceScope, policy.approvalMode, now, crypto.randomUUID());
}

async function cancelTask(account, tables, taskId, now) {
  const task = taskOf(tables, account.user.id, taskId);
  if (!task) return fail(404, "没有这个任务。");
  if (["completed", "archived", "cancelled", "failed"].includes(task.status)) return fail(409, NOT_NOW);
  const correlationId = crypto.randomUUID();
  if (task.status === "waiting_approval") {
    tables.coreHolds.delete(task.id);
    task.status = "cancelled";
    task.updatedAt = stamp(now);
    audit(tables, account, {
      targetRef: `task:${task.id}`, capability: "", action: "cancel", resourceScope: ownFile(task), decision: "cancelled", correlationId,
    }, now);
    const read = routeCoreAgent("GET", `/api/core-agent/goals/${task.goalId}`, {}, account.user, tables, now);
    return { status: 200, body: { ok: true, task: read.body?.goal?.tasks?.find((item) => item.id === task.id) ?? null } };
  }
  const issued = latestDispatch(tables, task);
  if (!issued) {
    task.status = "cancelled";
    task.updatedAt = stamp(now);
    const read = routeCoreAgent("GET", `/api/core-agent/goals/${task.goalId}`, {}, account.user, tables, now);
    return { status: 200, body: { ok: true, task: read.body?.goal?.tasks?.find((item) => item.id === task.id) ?? null } };
  }
  const adapter = await runtimePort();
  const home = homeOf(account.user.id);
  if (!adapter || !home) return fail(503, NETWORK);
  const view = adapter.cancelAssignment(home.runtimeDb, account.user.id, issued.runtimeAssignmentId, issued.location);
  task.status = "cancelled";
  task.updatedAt = stamp(now);
  issued.runtimeStatus = view?.status ?? "cancelled";
  issued.verified = false;
  audit(tables, account, {
    targetRef: `task:${task.id}`, capability: issued.capabilityId, action: "cancel", resourceScope: issued.resourceScope, decision: "cancelled", correlationId,
  }, now);
  const read = routeCoreAgent("GET", `/api/core-agent/goals/${task.goalId}`, {}, account.user, tables, now);
  return { status: 200, body: { ok: true, task: read.body?.goal?.tasks?.find((item) => item.id === task.id) ?? null } };
}

async function executionOf(account, tables, taskId) {
  const task = taskOf(tables, account.user.id, taskId);
  if (!task) return fail(404, "没有这个任务。");
  const issued = latestDispatch(tables, task);
  if (!issued) return { status: 200, body: { ok: true, execution: null, task: { id: task.id, status: task.status } } };
  const live = await readLive(issued);
  if (live) {
    issued.runtimeStatus = live.status;
    issued.verified = evidenceOk(live);
    if (task.status !== "cancelled" && task.status !== "paused" && task.status !== "archived") applyOutcome(task, live);
  } else issued.verified = false;
  const read = routeCoreAgent("GET", `/api/core-agent/goals/${task.goalId}`, {}, account.user, tables, nowSafe());
  return {
    status: 200,
    body: {
      ok: true,
      task: read.body?.goal?.tasks?.find((item) => item.id === task.id) ?? null,
      execution: {
        runtimeAssignmentId: issued.runtimeAssignmentId,
        location: issued.location,
        verified: issued.verified === true,
        status: issued.runtimeStatus,
        events: live?.events ?? [],
        evidence: publicEvidence(live?.evidence),
      },
    },
  };
}

function nowSafe() {
  return Date.now();
}

function grantBody(account, tables, body, now) {
  const agent = agentFor(tables, account.user.id);
  if (!agent) return fail(404, "还没有主助理。");
  const list = registryFor(tables, account.user.id);
  if (!findCapability(list, body.capability)) return fail(400, "没有这项能力。");
  const risk = actionRisk(body.action);
  if (!risk.executable) return fail(400, "这一步不能由助理执行。");
  return createGrant(tables, account.user.id, {
    capability: body.capability,
    action: body.action,
    resourceScope: body.resourceScope,
    decisionMode: body.decisionMode,
    expiresAt: body.expiresAt,
    subjectRef: agent.id,
  }, now);
}

/** Null when `path` is not a dispatch, grant, or capability route. */
export async function routeOrchestration(method, path, body, account, tables, now = Date.now()) {
  if (typeof path !== "string") return null;
  const handled = path === "/api/core-agent/capabilities" || path === "/api/core-agent/inventory" || path === "/api/core-agent/grants"
    || /^\/api\/core-agent\/grants\/[^/]+\/revoke$/.test(path)
    || /^\/api\/core-agent\/tasks\/[^/]+\/(dispatch|execution|cancel|approve)$/.test(path);
  if (!handled) return null;
  ensureMaps(tables);
  if (!account?.user?.id) return fail(401, NETWORK);
  const input = recordOf(body);
  if (method === "GET" && path === "/api/core-agent/capabilities") {
    return { status: 200, body: { ok: true, capabilities: registryFor(tables, account.user.id) } };
  }
  if (method === "POST" && path === "/api/core-agent/inventory") {
    const clean = sanitizeInventory(input);
    tables.coreInventories.set(account.user.id, clean);
    return { status: 200, body: { ok: true, capabilities: registryFor(tables, account.user.id) } };
  }
  if (method === "GET" && path === "/api/core-agent/grants") {
    const grants = [...tables.coreGrants.values()].filter((row) => row?.ownerUserId === account.user.id).map(publicGrant);
    return { status: 200, body: { ok: true, grants } };
  }
  if (method === "POST" && path === "/api/core-agent/grants") return grantBody(account, tables, input, now);
  const revoke = path.match(/^\/api\/core-agent\/grants\/([^/]+)\/revoke$/);
  if (method === "POST" && revoke) return revokeGrant(tables, account.user.id, pathId(revoke[1]), now);
  const taskRoute = path.match(/^\/api\/core-agent\/tasks\/([^/]+)\/(dispatch|execution|cancel|approve)$/);
  if (!taskRoute) return fail(404, NETWORK);
  const taskId = pathId(taskRoute[1]);
  const leaf = taskRoute[2];
  if (method === "GET" && leaf === "execution") return executionOf(account, tables, taskId);
  if (method === "POST" && leaf === "dispatch") return dispatchTask(account, tables, taskId, input, now);
  if (method === "POST" && leaf === "cancel") return cancelTask(account, tables, taskId, now);
  if (method === "POST" && leaf === "approve") return approveTask(account, tables, taskId, input, now);
  return fail(404, NETWORK);
}

export function forgetOrchestration(tables, userId, deletedAt = Date.now()) {
  if (!tables || !userId) return;
  retainAccountAudit(tables, userId, deletedAt);
  retainOwned(tables, userId, deletedAt, ["coreDispatches"]);
  for (const name of ["coreGrants", "coreHolds"]) {
    const table = tables[name];
    if (!table) continue;
    for (const [key, row] of [...table.entries()]) if (row?.ownerUserId === userId) table.delete(key);
  }
  tables.coreInventories?.delete(userId);
}
