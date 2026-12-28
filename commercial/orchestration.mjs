/** Dispatch a core-agent task through the existing runtime.
 * The pay snapshot keeps the dispatch id. The runtime store is the execution record.
 * Model text alone cannot mark the task completed. Spend, send, and delete still nod.
 * After that nod, spend debits one granted quota unit and send mails only the account address.
 * Work, skill run, and MCP tools use that same dispatch.
 * A paired desktop or a runtime tool host writes the execution evidence. This process does not invent it.
 * A dispatch row keeps a copy of the task criteria from that moment.
 * Desktop observations added beside the counts are filtered here. Structured criteria,
 * not counts, decide completion when a task has them; legacy no-criteria tasks keep the count path.
 * After a step, the next decision is another dispatch, a nod, or a blocked reason. */

import { refreshBalance, TASK_HOLD } from "./quota.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { debitGrantedQuota, deliverTaskSend } from "./account-effects.mjs";
import { accountPath, accountRuntimeDir, removeAccountFile } from "./account-runtime.mjs";
import { createGrant, decisionSamples, evaluatePolicy, grantRevoked, listAccountActivity, matchingGrant, publicGrant, publicStep, retainAccountAudit, revokeGrant, taskTurnRecords, writeAudit } from "./authorization.mjs";
import { buildRegistry, contractRisk, findCapability, sanitizeInventory } from "./capability-registry.mjs";
import { companyTaskTurnAllowed } from "./desktop-evidence.mjs";
import { routeCoreAgent } from "./core-agent.mjs";
import { matchTaskBots } from "./core-bot-matcher.mjs";
import { buildExecutionPlan } from "./core-dependency-plan.mjs";
import { attachObservations, cleanCommandResults, cleanRelativePaths, combineEvidence, criteriaSnapshot, desktopObservation, storedCriteria } from "./task-criteria.mjs";
import { taskAcceptance } from "./task-acceptance.mjs";
import { aggregateSideEffectStatus, claimOnce, computeContentDigest, computeIdempotencyKey, applyTaskTransition, confirmObservation, currentStateVersion, recordSideEffect, markObservationUnknown, releaseObservation, reserveObservation } from "./task-ledger.mjs";
import { memoryContext, rememberVerifiedResult } from "./memory.mjs";
import { retainOwned } from "./retention.mjs";

const NETWORK = "网络错误，稍后重试";
const NOT_NOW = "这一步现在不能做。";
const MODEL_REFUSAL = "模型回复不能把目标标成完成。";
const NOT_CONFIRMED = "这一步还没有点头。";
const REJECTED = "这一步已经拒绝。";
const REVOKED = "这项授权已经撤销。";
const INTERRUPTED = "这一步中断了，没有再次执行。";
const MIGRATE = "迁到云端要单独授权。";
const AWAIT_EVIDENCE = "等待已配对桌面回写执行证据。";
const NO_EVIDENCE = "没有可核验的执行证据。";
const THIN_EVIDENCE = "执行证据不足，这一步不能完成。";
const CONFIRM_REPLY = "模型回复不能把任务标成完成。确认后才会继续下一步。";
const CONFIRMED_NOT_DONE = "回复已经确认，但回复本身不是完成证据。";
const DESKTOP_ONLY = "只有已配对桌面可以回写执行证据。";
const MODES = new Set(["ask", "edits", "auto", "full"]);
const RANK = { ask: 0, edits: 1, auto: 2, full: 3 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let port = null;
let rootDir = "";
let hostedCall = null;
let hostedReadyCheck = () => false;
let toolHost = null;

export function setCoreRuntimePort(next) { port = next; }
export function setRuntimeRoot(dir) { rootDir = typeof dir === "string" ? dir : ""; }
export function setHostedCall(fn, ready) {
  hostedCall = typeof fn === "function" ? fn : null;
  hostedReadyCheck = hostedCall && typeof ready === "function" ? ready : () => Boolean(hostedCall);
}
export function setRuntimeToolHost(fn) { toolHost = typeof fn === "function" ? fn : null; }

function hostedReadyNow() {
  try { return hostedReadyCheck() === true; } catch { return false; }
}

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
  for (const name of ["coreDispatches", "coreGrants", "coreAudit", "coreInventories", "coreHolds", "coreEffects"]) {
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

const BOT_INVENTORY_TTL_MS = 45_000;

export function registryFor(tables, userId, now = Date.now(), opts = {}) {
  const inventory = tables.coreInventories?.get(userId) ?? {};
  const bots = new Map();
  const botDesktops = new Map();
  for (const [id, snapshot] of Object.entries(inventory.desktopBots ?? {})) {
    if (tables.desktops?.get(id)?.accountId !== userId) continue;
    const online = now - snapshot.seenAt < BOT_INVENTORY_TTL_MS;
    for (const bot of snapshot.bots) {
      if (bots.has(bot.id)) {
        botDesktops.delete(bot.id);
      } else {
        bots.set(bot.id, bot);
        botDesktops.set(bot.id, { id, online });
      }
    }
  }
  return buildRegistry({
    desktopPaired: desktopPaired(tables, userId),
    localExecution: tables.localExecutions?.get(userId) ?? null,
    inventory: { ...inventory, bots: [...bots.values()] },
    botDesktops,
    hostedReady: opts.hostedReady === undefined ? hostedReadyNow() : Boolean(opts.hostedReady),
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
  const commandResults = cleanCommandResults(evidence.commandResults).length;
  const files = Array.isArray(evidence.filesChanged) ? evidence.filesChanged.length : 0;
  return tools > 0 || commands > 0 || commandResults > 0 || files > 0;
}

function safeFiles(list) {
  return cleanRelativePaths(list);
}

function preserveEvidence(evidence, prior) {
  const counts = publicEvidence(evidence);
  if (!counts) return null;
  const attached = attachObservations(counts, evidence);
  if (attached?.observations) return attached;
  return attachObservations(counts, prior);
}

function publicEvidence(evidence) {
  if (!evidence || typeof evidence !== "object") return null;
  const summary = evidence.summary === "read" || evidence.summary === "delete" ? evidence.summary : "";
  const files = safeFiles(evidence.filesChanged);
  const commandResults = cleanCommandResults(evidence.commandResults);
  const view = {
    toolCalls: Number(evidence.toolCalls) || 0,
    okToolCalls: Number(evidence.okToolCalls) || 0,
    commands: Number(evidence.commands) || 0,
    filesChanged: files,
    ...(commandResults.length ? { commandResults } : {}),
  };
  if (!view.toolCalls && !view.okToolCalls && !view.commands && !commandResults.length && !files.length && !summary) return null;
  if (summary) view.summary = summary;
  return view;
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

const PAUSED_GOAL = "目标已暂停，恢复后才能继续派发。";

function dispatchBlocked(goal) {
  return fail(409, goal?.status === "paused" ? PAUSED_GOAL : NOT_NOW);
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

/** Last row with the greatest timestamp. Equal timestamps follow map order, which is write order. */
function laterWritten(candidate, found, field) {
  if (!found) return true;
  return String(candidate[field]) >= String(found[field]);
}

function latestDispatch(tables, task) {
  let found = null;
  for (const row of tables.coreDispatches.values()) {
    if (!row || row.retainUntil || row.taskId !== task.id || row.ownerUserId !== task.ownerUserId || row.issuedBy !== "runtime") continue;
    if (laterWritten(row, found, "createdAt")) found = row;
  }
  return found;
}

const TURN_KIND = new Set(["dispatched", "turn_opened", "turn_failed"]);

function dispatchTurn(tables, task, issued) {
  const target = `task:${task.id}`;
  let found = null;
  for (const row of tables.coreAudit?.values?.() ?? []) {
    if (!row || row.retainUntil || row.targetRef !== target || row.correlationId !== issued.correlationId) continue;
    if (!TURN_KIND.has(row.decision)) continue;
    if (!found || String(row.timestamp) >= String(found.timestamp)) found = row;
  }
  if (!found || typeof found.timestamp !== "string") return null;
  return { kind: found.decision, at: found.timestamp };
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

function acceptedEvidence(tables, task, view) {
  if (!evidenceOk(view) || !storedCriteria(task.criteria)) return false;
  return taskAcceptance(tables, task).outcome === "completed";
}

/** The old path can close a task on observed counts, but it is not structured verification. */
function legacyExecutionComplete(tables, task, view) {
  return !storedCriteria(task.criteria) && evidenceOk(view);
}

function applyOutcome(tables, task, view) {
  const prevStatus = task.status;
  const verified = acceptedEvidence(tables, task, view);
  const legacyComplete = legacyExecutionComplete(tables, task, view);
  if (view.status === "cancelled") task.status = "cancelled";
  else if (view.status === "failed") task.status = "failed";
  else if (view.status === "completed" && (verified || legacyComplete)) task.status = "completed";
  else if (view.status === "completed") task.status = "verifying";
  else if (view.status === "needs_input") task.status = "waiting_approval";
  else task.status = "running";
  if (task.status !== prevStatus) task.stateVersion = currentStateVersion(task) + 1;
  return verified;
}

function countOf(value) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 10000) return 0;
  return value;
}

function hostEvidence(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  return publicEvidence({
    toolCalls: countOf(body.toolCalls),
    okToolCalls: countOf(body.okToolCalls),
    commands: countOf(body.commands),
    filesChanged: body.filesChanged,
  });
}

function nextReadyTask(tables, task) {
  const rows = [];
  for (const row of tables.coreTasks.values()) {
    if (!row || row.retainUntil || row.goalId !== task.goalId || row.ownerUserId !== task.ownerUserId) continue;
    if (row.id === task.id || row.status !== "ready") continue;
    rows.push(row);
  }
  rows.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
  return rows[0] ?? null;
}

function liveRuntimeGrant(tables, userId, scope, now) {
  const list = registryFor(tables, userId);
  let found = null;
  for (const row of tables.coreGrants.values()) {
    if (!row || row.ownerUserId !== userId || row.resourceScope !== scope || row.revokedAt) continue;
    if (row.expiresAt && Date.parse(row.expiresAt) <= now) continue;
    const cap = findCapability(list, row.capability);
    const declared = cap?.actions.find((item) => item.name === row.action);
    const risk = contractRisk(declared);
    if (!declared || declared.executor !== "runtime" || risk.nod || !risk.executable) continue;
    if (!found || String(row.createdAt) > String(found.createdAt)) found = row;
  }
  return found;
}

async function executeAction(tables, userId, action, relative, task, signal, executor, capabilityId) {
  if (executor === "file" && action === "delete") {
    const removed = removeAccountFile(runtimeRoot(), userId, relative);
    if (!removed) return null;
    return { text: "", evidence: { toolCalls: 1, okToolCalls: 1, commands: 0, filesChanged: [relative], summary: "delete" } };
  }
  if (executor === "hosted") {
    if (!hostedCall) return null;
    const memories = memoryContext(tables, userId, task.goalId);
    const reply = await hostedCall({ userId, taskId: task.id, brief: task.brief, doneWhen: task.doneWhen, memories, signal });
    if (reply?.unavailable === true) return { unavailable: true };
    const text = reply && typeof reply.text === "string" ? reply.text.slice(0, 2000) : "";
    return { text, evidence: undefined };
  }
  if (executor === "runtime") {
    if (!toolHost) return { text: "", reported: false };
    let produced = null;
    try {
      produced = await toolHost({ userId, taskId: task.id, capabilityId, action, brief: task.brief, doneWhen: task.doneWhen, signal });
    } catch {
      return null;
    }
    if (!produced || produced.unavailable === true) return { text: "", reported: false };
    return { text: "", evidence: produced.evidence, reported: true };
  }
  return null;
}

function taskPhrase(task, tail) {
  const title = typeof task?.title === "string" ? task.title.trim() : "";
  return title ? `任务「${title}」${tail}` : tail;
}

function taskBody(tables, account, task, now) {
  const read = routeCoreAgent("GET", `/api/core-agent/goals/${task.goalId}`, {}, account.user, tables, now);
  return read.body?.goal?.tasks?.find((item) => item.id === task.id) ?? { id: task.id, title: task.title, status: task.status };
}

function latestDecision(tables, task, action) {
  let found = null;
  for (const row of tables.coreAudit.values()) {
    if (!row || row.retainUntil || row.ownerUserId !== task.ownerUserId) continue;
    if (row.targetRef !== `task:${task.id}` || row.action !== action) continue;
    if (laterWritten(row, found, "timestamp")) found = row;
  }
  return found?.decision || "";
}

function priorEffect(tables, task, action, scope) {
  let found = null;
  for (const row of tables.coreDispatches.values()) {
    if (!row || row.retainUntil || row.taskId !== task.id || row.ownerUserId !== task.ownerUserId) continue;
    if (row.action !== action || row.resourceScope !== scope) continue;
    if (row.sideEffect !== "pending" && row.sideEffect !== "done") continue;
    if (laterWritten(row, found, "createdAt")) found = row;
  }
  return found;
}

function localAttempt(tables, task) {
  for (const row of tables.coreDispatches.values()) {
    if (row && !row.retainUntil && row.taskId === task.id && row.ownerUserId === task.ownerUserId && row.location === "local") return true;
  }
  for (const row of tables.coreHolds.values()) {
    if (row && row.taskId === task.id && row.ownerUserId === task.ownerUserId && row.location === "local") return true;
  }
  return false;
}

function storedDone(row) {
  return Boolean(row && (row.sideEffect === "done" || row.verified === true) && evidenceOk({ status: "completed", evidence: row.evidence }));
}

function storedVerified(tables, task, row) {
  return storedDone(row) && acceptedEvidence(tables, task, { status: "completed", evidence: row.evidence });
}

function unavailableResult(account, tables, task, capability, action, scope, availability, now) {
  const offline = availability === "offline";
  task.status = offline ? "paused" : "blocked";
  task.updatedAt = stamp(now);
  const correlationId = crypto.randomUUID();
  const dispatchId = crypto.randomUUID();
  if (offline) {
    const refused = {
      id: dispatchId,
      taskId: task.id,
      ownerUserId: account.user.id,
      capabilityId: capability?.id || "",
      action,
      resourceScope: scope,
      runtimeAssignmentId: "",
      location: "local",
      issuedBy: "refused",
      verified: false,
      runtimeStatus: "offline",
      sideEffect: "none",
      createdAt: stamp(now),
      correlationId,
    };
    const snapshot = criteriaSnapshot(task.criteria);
    if (snapshot) refused.criteriaSnapshot = snapshot;
    tables.coreDispatches.set(dispatchId, refused);
  }
  const row = audit(tables, account, {
    targetRef: `task:${task.id}`,
    capability: capability?.id || "",
    action,
    resourceScope: scope,
    decision: offline ? "offline" : "blocked",
    correlationId,
  }, now);
  const message = offline
    ? taskPhrase(task, "的本地环境离线，没有在这台电脑上运行。")
    : taskPhrase(task, "需要的能力现在不可用。");
  return {
    status: 409,
    body: {
      ok: false,
      performed: false,
      message,
      availability: offline ? "offline" : "unavailable",
      task: taskBody(tables, account, task, now),
      ...(row.notify ? { notify: row.notify } : {}),
    },
  };
}

function refusal(account, tables, task, capabilityId, action, scope, decision, message, status, now) {
  const row = audit(tables, account, {
    targetRef: `task:${task.id}`, capability: capabilityId, action, resourceScope: scope, decision, correlationId: crypto.randomUUID(),
  }, now);
  return {
    status,
    body: {
      ok: false,
      performed: false,
      message,
      task: taskBody(tables, account, task, now),
      ...(row.notify ? { notify: row.notify } : {}),
    },
  };
}

function effectFailed(account, tables, task, capability, action, scope, reason, now) {
  task.status = "failed";
  task.updatedAt = stamp(now);
  const message = reason === "quota" ? "额度已用完。" : "执行没有完成。";
  const row = audit(tables, account, {
    targetRef: `task:${task.id}`, capability: capability.id, action, resourceScope: scope, decision: "failed", correlationId: crypto.randomUUID(),
  }, now);
  return {
    status: 502,
    body: {
      ok: false,
      performed: false,
      message,
      task: taskBody(tables, account, task, now),
      ...(row.notify ? { notify: row.notify } : {}),
    },
  };
}

function botClaim(task) {
  return { ownerUserId: task.ownerUserId, taskId: task.id, kind: "dispatch", payload: { source: "scheduled-bot" } };
}

function hasUnknownSideEffect(tables, task) {
  if (!task) return false;
  if (task.blockingReason === "side_effect_unknown") return true;
  if (tables.coreIdempotency?.get(computeIdempotencyKey(botClaim(task)))?.interrupted) return true;
  if (!tables?.coreDispatches || typeof tables.coreDispatches.values !== "function") return false;
  for (const row of tables.coreDispatches.values()) {
    if (!row || row.retainUntil || row.taskId !== task.id || row.ownerUserId !== task.ownerUserId) continue;
    if (row.sideEffectStatus === "unknown") return true;
    if (aggregateSideEffectStatus(tables, { ownerUserId: task.ownerUserId, taskId: task.id, dispatchId: row.id }) === "unknown") return true;
  }
  return false;
}

function unknownSideEffectRefusal(account, tables, task, now) {
  const prevStatus = task.status;
  task.status = "blocked";
  task.blockingReason = "side_effect_unknown";
  if (task.status !== prevStatus) task.stateVersion = currentStateVersion(task) + 1;
  task.updatedAt = stamp(now);
  return {
    status: 409,
    body: {
      ok: false,
      performed: false,
      reason: "side_effect_unknown",
      conflictKind: "terminal_rejected",
      blockingReason: "side_effect_unknown",
      message: NOT_NOW,
      task: taskBody(tables, account, task, now),
    },
  };
}

async function runDispatch(account, tables, task, capability, action, scope, level, now, correlationId, options = {}) {
  if (goalOf(tables, task)?.status !== "active") return dispatchBlocked(goalOf(tables, task));
  const initialStatus = task.status;
  if (!options.scheduled && tables.coreIdempotency?.get(computeIdempotencyKey(botClaim(task)))?.pending) return fail(409, NOT_NOW);
  const executor = options.executor;
  if (executor === "hosted" && !hostedReadyNow()) return unavailableResult(account, tables, task, capability, action, scope, "unavailable", now);
  if (hasUnknownSideEffect(tables, task)) {
    return unknownSideEffectRefusal(account, tables, task, now);
  }
  const prior = priorEffect(tables, task, action, scope);
  if (storedDone(prior)) {
    task.status = storedVerified(tables, task, prior) ? "completed" : "blocked";
    task.updatedAt = stamp(now);
    return { status: 409, body: { ok: false, performed: false, message: NOT_NOW, task: taskBody(tables, account, task, now) } };
  }
  if (prior?.sideEffect === "pending" && (executor === "effect" || executor === "file")) {
    task.status = "blocked";
    task.updatedAt = stamp(now);
    return refusal(account, tables, task, capability.id, action, scope, "blocked", INTERRUPTED, 409, now);
  }
  const home = homeOf(account.user.id);
  const adapter = await runtimePort();
  if (goalOf(tables, task)?.status !== "active") return dispatchBlocked(goalOf(tables, task));
  if (task.status !== initialStatus || (options.scheduled && !options.scheduled.valid())) return fail(409, NOT_NOW);
  if (!home || !adapter || !accountPath(runtimeRoot(), account.user.id, scope)) return fail(503, NETWORK);
  task.status = "running";
  task.updatedAt = stamp(now);
  let prepared = null;
  if (executor === "effect" && (action === "spend" || action === "send")) {
    prepared = action === "spend"
      ? debitGrantedQuota(tables, account.user, task.id, now)
      : await deliverTaskSend(tables, account.user, task, options.mailer, now);
    if (!prepared.ok) return effectFailed(account, tables, task, capability, action, scope, prepared.reason, now);
  }
  const shown = prepared ? publicEvidence(prepared.evidence) : null;
  const dispatch = {
    id: crypto.randomUUID(),
    taskId: task.id,
    ownerUserId: account.user.id,
    capabilityId: capability.id,
    ...(options.scheduled ? { scheduled: true, scheduleId: options.scheduled.scheduleId } : {}),
    ...(capability.desktopId ? { botDesktopId: capability.desktopId } : {}),
    action,
    resourceScope: scope,
    runtimeAssignmentId: "",
    location: capability.environment,
    issuedBy: "runtime",
    verified: Boolean(shown),
    runtimeStatus: "running",
    sideEffect: shown ? "done" : "pending",
    evidence: shown,
    createdAt: stamp(now),
    correlationId,
  };
  const snapshot = criteriaSnapshot(task.criteria);
  if (snapshot) dispatch.criteriaSnapshot = snapshot;
  tables.coreDispatches.set(dispatch.id, dispatch);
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
        const produced = prepared
          ? { text: "", evidence: prepared.evidence }
          : await executeAction(tables, account.user.id, action, scope, task, signal, executor, capability.id);
        if (!produced || produced.unavailable === true) throw new Error("no execution");
        const current = tables.coreTasks.get(task.id);
        const row = tables.coreDispatches.get(dispatch.id);
        if (!current || !row || current.status === "blocked" || current.status === "cancelled" || current.status === "failed" || current.status === "completed" || current.status === "paused") {
          throw new Error("interrupted");
        }
        const clean = publicEvidence(produced.evidence);
        row.sideEffect = "done";
        row.evidence = clean;
        row.reported = produced.reported === true;
        row.verified = evidenceOk({ status: "completed", evidence: clean });
        return { text: produced.text || "", ...(clean ? { evidence: clean } : {}) };
      },
    });
  } catch {
    const current = tables.coreTasks.get(task.id) ?? task;
    const row = tables.coreDispatches.get(dispatch.id);
    if (storedDone(row)) {
      const verified = storedVerified(tables, current, row);
      const legacyComplete = !verified && legacyExecutionComplete(tables, current, viewFromDispatch(row));
      current.status = verified || legacyComplete ? "completed" : "blocked";
      current.updatedAt = stamp(now);
      if (verified) rememberVerifiedResult(tables, current, row.evidence, now);
      if (!verified && !legacyComplete) row.next = { kind: "blocked", reason: THIN_EVIDENCE, taskId: task.id };
      return resultBody(account, tables, current, viewFromDispatch(row), verified || legacyComplete, now, correlationId, capability, action, scope, row.next);
    }
    if (current.status !== "blocked" && current.status !== "cancelled" && current.status !== "paused") {
      current.status = "failed";
      current.updatedAt = stamp(now);
    }
    if (row) row.runtimeStatus = "failed";
    const audited = audit(tables, account, {
      targetRef: `task:${task.id}`, capability: capability.id, action, resourceScope: scope, decision: "failed", correlationId,
    }, now);
    return { status: 502, body: { ok: false, performed: false, message: "执行没有完成。", notify: audited.notify ?? null } };
  }
  const current = tables.coreTasks.get(task.id) ?? task;
  if (current.status === "blocked" || current.status === "cancelled" || current.status === "failed" || current.status === "paused") {
    return { status: 200, body: { ok: true, performed: false, task: taskBody(tables, account, current, now) } };
  }
  dispatch.runtimeAssignmentId = view.runtimeAssignmentId;
  dispatch.rootAssignmentId = view.rootAssignmentId;
  dispatch.location = view.location;
  dispatch.runtimeStatus = view.status;
  dispatch.evidence = preserveEvidence(view.evidence, dispatch.evidence) ?? dispatch.evidence;
  const verified = applyOutcome(tables, current, view);
  const legacyComplete = current.status === "completed" && !verified;
  current.updatedAt = stamp(now);
  if (current.status === "completed") dispatch.sideEffect = "done";
  dispatch.verified = verified;
  if (verified && current.status === "completed") rememberVerifiedResult(tables, current, dispatch.evidence || view.evidence, now);
  if (!verified && !legacyComplete && executor === "hosted" && view.status === "completed") {
    current.status = "waiting_approval";
    tables.coreHolds.set(task.id, {
      taskId: task.id,
      ownerUserId: account.user.id,
      capabilityId: capability.id,
      action,
      resourceScope: scope,
      location: capability.environment,
      confirmation: true,
    });
    dispatch.next = { kind: "confirm", reason: CONFIRM_REPLY, taskId: task.id };
  } else if (!verified && !legacyComplete && (executor === "effect" || executor === "file") && view.status === "completed") {
    current.status = "blocked";
    dispatch.next = { kind: "blocked", reason: THIN_EVIDENCE, taskId: task.id };
  } else if (!verified && !legacyComplete && executor === "runtime" && view.status === "completed") {
    if (dispatch.reported === true) {
      current.status = "blocked";
      dispatch.next = { kind: "blocked", reason: THIN_EVIDENCE, taskId: task.id };
    } else if (desktopPaired(tables, account.user.id)) {
      current.status = "verifying";
      dispatch.next = { kind: "await_evidence", reason: AWAIT_EVIDENCE, taskId: task.id, action };
    } else {
      current.status = "blocked";
      dispatch.next = { kind: "blocked", reason: NO_EVIDENCE, taskId: task.id };
    }
  } else if (current.status === "completed" && executor === "runtime" && options.follow !== false) {
    dispatch.next = await followSame(account, tables, current, capability, action, now, options);
  }
  return resultBody(account, tables, current, view, verified || legacyComplete, now, correlationId, capability, action, scope, dispatch.next);
}

function viewFromDispatch(row) {
  return {
    runtimeAssignmentId: row.runtimeAssignmentId || "",
    location: row.location === "cloud" ? "cloud" : "local",
    status: "completed",
    events: [],
    evidence: row.evidence,
  };
}

function resultBody(account, tables, task, view, performed, now, correlationId, capability, action, scope, step, persisted = false) {
  const verified = taskAcceptance(tables, task).outcome === "completed";
  const decision = task.status === "completed" ? "completed" : task.status === "failed" ? "failed" : task.status === "blocked" ? "blocked" : task.status === "waiting_approval" ? "needs_approval" : task.status === "running" ? "running" : step?.kind === "await_evidence" ? "dispatched" : "verifying";
  const row = audit(tables, account, {
    targetRef: `task:${task.id}`, capability: capability.id, action, resourceScope: scope, decision, correlationId,
  }, now);
  const storedEvidence = tables.coreDispatches && [...tables.coreDispatches.values()].find((item) => item?.correlationId === correlationId)?.evidence;
  const counted = publicEvidence(view?.evidence);
  const evidence = counted ? attachObservations(counted, view?.evidence?.observations ? view.evidence : storedEvidence) : (storedEvidence || null);
  const next = publicStep(step);
  return {
    status: 200,
    body: {
      ok: true,
      ...(persisted ? { persisted: true } : {}),
      performed,
      task: taskBody(tables, account, task, now),
      goal: routeCoreAgent("GET", `/api/core-agent/goals/${task.goalId}`, {}, account.user, tables, now).body?.goal ?? null,
      execution: {
        runtimeAssignmentId: view?.runtimeAssignmentId || "",
        location: view?.location || capability.environment,
        verified,
        status: view?.status || task.status,
        events: view?.events || [],
        evidence,
        records: taskTurnRecords(tables, task.id),
        ...(next ? { next } : {}),
      },
      ...(next ? { next } : {}),
      ...(next?.reason ? { message: next.reason } : {}),
      ...(row.notify ? { notify: row.notify } : {}),
    },
  };
}

async function followSame(account, tables, task, capability, action, now, options) {
  const goal = goalOf(tables, task);
  if (goal?.status === "paused") return { kind: "blocked", reason: PAUSED_GOAL, taskId: task.id };
  if (!goal || !mutableGoal(goal)) return { kind: "done", reason: "这一步已经完成。", taskId: task.id };
  const next = nextReadyTask(tables, task);
  if (!next) return { kind: "done", reason: "这一步已经完成。", taskId: task.id };
  const list = registryFor(tables, account.user.id, now);
  const cap = findCapability(list, capability.id);
  const declared = cap?.actions.find((row) => row.name === action);
  const risk = contractRisk(declared);
  const scope = ownFile(next);
  if (!cap || !declared || declared.executor !== "runtime" || risk.nod || !risk.executable) {
    next.status = "blocked";
    next.updatedAt = stamp(now);
    audit(tables, account, {
      targetRef: `task:${next.id}`, capability: capability.id, action, resourceScope: scope, decision: "blocked", correlationId: crypto.randomUUID(),
    }, now);
    return { kind: "blocked", taskId: next.id, reason: "下一步不能继续派发。" };
  }
  if (cap.availability === "offline" || declared.availability === "offline") {
    next.status = "paused";
    next.updatedAt = stamp(now);
    audit(tables, account, {
      targetRef: `task:${next.id}`, capability: cap.id, action, resourceScope: scope, decision: "offline", correlationId: crypto.randomUUID(),
    }, now);
    return { kind: "blocked", taskId: next.id, capability: cap.id, action, resourceScope: scope, reason: "下一步的本地环境离线。" };
  }
  if (cap.availability === "unavailable" || declared.availability === "unavailable") {
    next.status = "blocked";
    next.updatedAt = stamp(now);
    audit(tables, account, {
      targetRef: `task:${next.id}`, capability: cap.id, action, resourceScope: scope, decision: "blocked", correlationId: crypto.randomUUID(),
    }, now);
    return { kind: "blocked", taskId: next.id, capability: cap.id, action, resourceScope: scope, reason: "下一步需要的能力现在不可用。" };
  }
  if (cap.environment === "cloud" && localAttempt(tables, next) && !matchingGrant(tables.coreGrants, account.user.id, cap.id, action, scope, now)) {
    return { kind: "authorize", taskId: next.id, capability: cap.id, action, resourceScope: scope, reason: MIGRATE };
  }
  const grant = matchingGrant(tables.coreGrants, account.user.id, cap.id, action, scope, now);
  if (!grant) return { kind: "authorize", taskId: next.id, capability: cap.id, action, resourceScope: scope, reason: "下一步还没有授权。" };
  const policy = evaluatePolicy({
    action, risk, parentLevel: "full", requestedLevel: "ask", confirm: false, grant, resourceScope: scope, ownerUserId: account.user.id, now,
  }, await handoffTighten());
  if (!policy.allowed) return { kind: "authorize", taskId: next.id, capability: cap.id, action, resourceScope: scope, reason: policy.reason || "下一步还没有授权。" };
  const ran = await runDispatch(account, tables, next, cap, action, scope, policy.approvalMode, now, crypto.randomUUID(), { ...options, executor: declared.executor, follow: false });
  if (ran.status !== 200) return { kind: "blocked", taskId: next.id, reason: ran.body?.message || "下一步没有派发出去。" };
  return {
    kind: ran.body?.next?.kind || "dispatch",
    taskId: next.id,
    capability: cap.id,
    action,
    resourceScope: scope,
    reason: ran.body?.next?.reason || "已派发下一步。",
  };
}

async function continueAfterConfirmation(account, tables, task, now) {
  const next = nextReadyTask(tables, task);
  if (!next) return { kind: "blocked", reason: CONFIRMED_NOT_DONE, taskId: task.id };
  const scope = ownFile(next);
  const grant = liveRuntimeGrant(tables, account.user.id, scope, now);
  if (!grant) {
    const desktop = findCapability(registryFor(tables, account.user.id, now), "desktop-runtime");
    const work = desktop?.actions.find((row) => row.name === "work");
    if (desktop?.availability === "available" && work?.availability === "available") {
      return { kind: "authorize", taskId: next.id, capability: "desktop-runtime", action: "work", resourceScope: scope, reason: `${CONFIRMED_NOT_DONE}下一步还没有授权。` };
    }
    return { kind: "blocked", reason: CONFIRMED_NOT_DONE, taskId: next.id };
  }
  const list = registryFor(tables, account.user.id, now);
  const cap = findCapability(list, grant.capability);
  const declared = cap?.actions.find((row) => row.name === grant.action);
  const risk = contractRisk(declared);
  if (!cap || !declared || declared.executor !== "runtime" || risk.nod || !risk.executable || cap.availability !== "available" || declared.availability !== "available") {
    return { kind: "blocked", reason: CONFIRMED_NOT_DONE, taskId: next.id };
  }
  const policy = evaluatePolicy({
    action: grant.action,
    risk,
    parentLevel: "full",
    requestedLevel: grant.decisionMode,
    confirm: false,
    grant,
    resourceScope: scope,
    ownerUserId: account.user.id,
    now,
  }, await handoffTighten());
  if (!policy.allowed) return { kind: "authorize", taskId: next.id, capability: cap.id, action: grant.action, resourceScope: scope, reason: policy.reason || `${CONFIRMED_NOT_DONE}下一步还没有授权。` };
  const ran = await runDispatch(account, tables, next, cap, grant.action, scope, policy.approvalMode, now, crypto.randomUUID(), { executor: declared.executor, follow: false });
  if (ran.status !== 200) return { kind: "blocked", taskId: next.id, reason: ran.body?.message || "下一步没有派发出去。" };
  return { kind: "dispatch", taskId: next.id, capability: cap.id, action: grant.action, resourceScope: scope, reason: "回复已经确认。已派发下一步，这一步仍要执行证据。" };
}

function parkNod(account, tables, task, capability, action, scope, now) {
  task.status = "waiting_approval";
  task.updatedAt = stamp(now);
  tables.coreHolds.set(task.id, {
    taskId: task.id,
    ownerUserId: account.user.id,
    capabilityId: capability.id,
    action,
    resourceScope: scope,
    location: capability.environment,
  });
  const row = audit(tables, account, {
    targetRef: `task:${task.id}`, capability: capability.id, action, resourceScope: scope, decision: "needs_approval", correlationId: crypto.randomUUID(),
  }, now);
  return {
    status: 200,
    body: {
      ok: true,
      performed: false,
      message: NOT_CONFIRMED,
      task: taskBody(tables, account, task, now),
      ...(row.notify ? { notify: row.notify } : {}),
    },
  };
}

async function dispatchTask(account, tables, taskId, body, now) {
  if (modelReply(body)) return fail(400, MODEL_REFUSAL);
  const task = taskOf(tables, account.user.id, taskId);
  if (!task) return fail(404, "没有这个任务。");
  const goal = goalOf(tables, task);
  if (goal?.status !== "active") return dispatchBlocked(goal);
  if (["completed", "archived", "cancelled", "failed", "running", "verifying"].includes(task.status)) return fail(409, NOT_NOW);
  if (hasUnknownSideEffect(tables, task)) return unknownSideEffectRefusal(account, tables, task, now);
  const list = registryFor(tables, account.user.id, now);
  const capability = findCapability(list, body.capabilityId);
  if (!capability) return fail(409, taskPhrase(task, "需要的能力现在不可用。"));
  if (capability.environment !== "cloud" && capability.environment !== "local") return fail(409, NOT_NOW);
  const declared = capability.actions.find((row) => row.name === body.action);
  if (!declared) return fail(400, "没有这项操作。");
  const scope = ownFile(task);
  if (capability.availability === "offline" || capability.availability === "unavailable") {
    return unavailableResult(account, tables, task, capability, body.action, scope, capability.availability, now);
  }
  if (declared.availability === "offline" || declared.availability === "unavailable") {
    return unavailableResult(account, tables, task, capability, body.action, scope, declared.availability, now);
  }
  const risk = contractRisk(declared);
  if (!risk.executable) return fail(409, NOT_NOW);
  const depState = dependencyStateOf(tables, task);
  if (depState.unknownSideEffect) return fail(409, "任务存在未知副作用状态，禁止重复派发。");
  if (depState.blocked) return fail(409, "前置依赖任务尚未完成，暂不可派发。");
  if (capability.kind === "bot" && Array.isArray(task.requiredCapabilities) && task.requiredCapabilities.length) {
    const check = matchTaskBots({
      task,
      capabilities: [capability],
      grants: [],
      dependencyState: depState,
      now,
    });
    const candidate = check.candidates[0];
    if (!candidate || !candidate.eligible) {
      return fail(409, candidate?.reasons?.join("；") || "所选 Bot 当前不满足任务能力要求或不可用。");
    }
  }
  if (risk.nod) {
    if (latestDecision(tables, task, body.action) === "rejected") {
      return refusal(account, tables, task, capability.id, body.action, scope, "rejected", REJECTED, 403, now);
    }
    if (grantRevoked(tables.coreGrants, account.user.id, capability.id, body.action, scope, now)) {
      return refusal(account, tables, task, capability.id, body.action, scope, "refused", REVOKED, 403, now);
    }
    const prior = priorEffect(tables, task, body.action, scope);
    if (prior?.sideEffect === "pending" || storedDone(prior)) {
      if (storedDone(prior)) task.status = storedVerified(tables, task, prior) ? "completed" : "blocked";
      else task.status = "blocked";
      task.updatedAt = stamp(now);
      return { status: 409, body: { ok: false, performed: false, message: storedDone(prior) ? NOT_NOW : INTERRUPTED, task: taskBody(tables, account, task, now) } };
    }
    if (task.status === "waiting_approval") {
      return { status: 200, body: { ok: true, performed: false, message: NOT_CONFIRMED, task: taskBody(tables, account, task, now) } };
    }
    return parkNod(account, tables, task, capability, body.action, scope, now);
  }
  if (capability.environment === "cloud" && localAttempt(tables, task)) {
    const grant = matchingGrant(tables.coreGrants, account.user.id, capability.id, body.action, scope, now);
    if (body.migrate !== true || !grant) return refusal(account, tables, task, capability.id, body.action, scope, "refused", MIGRATE, 403, now);
  }
  const parent = "full";
  const requested = MODES.has(body.approvalMode) ? body.approvalMode : parent;
  const grant = matchingGrant(tables.coreGrants, account.user.id, capability.id, body.action, scope, now);
  const policy = evaluatePolicy({
    action: body.action,
    risk,
    parentLevel: parent,
    requestedLevel: requested,
    confirm: body.confirm === true,
    grant,
    resourceScope: scope,
    ownerUserId: account.user.id,
    now,
  }, await handoffTighten());
  if (task.status === "waiting_approval") {
    return { status: 200, body: { ok: true, performed: false, message: NOT_CONFIRMED, task: taskBody(tables, account, task, now) } };
  }
  if (!policy.allowed) {
    const refused = refusal(account, tables, task, capability.id, body.action, scope, "refused", policy.reason || NOT_NOW, 403, now);
    if (policy.reason === "这一步还没有授权。") {
      refused.body.authorization = { capability: capability.id, action: body.action, resourceScope: scope, decisionMode: "ask" };
    }
    return refused;
  }
  return runDispatch(account, tables, task, capability, body.action, scope, policy.approvalMode, now, crypto.randomUUID(), { executor: declared.executor });
}

async function approveTask(account, tables, taskId, body, now, options = {}) {
  if (modelReply(body)) return fail(400, MODEL_REFUSAL);
  const task = taskOf(tables, account.user.id, taskId);
  if (!task) return fail(404, "没有这个任务。");
  const hold = tables.coreHolds.get(task.id);
  if (!hold || hold.ownerUserId !== account.user.id || task.status !== "waiting_approval") return fail(409, NOT_NOW);
  if (body.reject === true || body.decision === "reject") {
    tables.coreHolds.delete(task.id);
    task.status = "blocked";
    task.updatedAt = stamp(now);
    const row = audit(tables, account, {
      targetRef: `task:${task.id}`, capability: hold.capabilityId, action: hold.action, resourceScope: hold.resourceScope,
      decision: "rejected", correlationId: crypto.randomUUID(),
    }, now);
    return { status: 200, body: { ok: true, performed: false, message: REJECTED, task: taskBody(tables, account, task, now), ...(row.notify ? { notify: row.notify } : {}) } };
  }
  if (body.confirm !== true) {
    const row = audit(tables, account, {
      targetRef: `task:${task.id}`, capability: hold.capabilityId, action: hold.action, resourceScope: hold.resourceScope,
      decision: "needs_approval", correlationId: crypto.randomUUID(),
    }, now);
    return { status: 200, body: { ok: true, performed: false, message: NOT_CONFIRMED, task: taskBody(tables, account, task, now), ...(row.notify ? { notify: row.notify } : {}) } };
  }
  if (goalOf(tables, task)?.status !== "active") return dispatchBlocked(goalOf(tables, task));
  if (hold.confirmation === true) {
    tables.coreHolds.delete(task.id);
    task.status = "blocked";
    task.updatedAt = stamp(now);
    const row = audit(tables, account, {
      targetRef: `task:${task.id}`, capability: hold.capabilityId, action: hold.action, resourceScope: hold.resourceScope,
      decision: "blocked", correlationId: crypto.randomUUID(),
    }, now);
    const step = await continueAfterConfirmation(account, tables, task, now);
    const issued = latestDispatch(tables, task);
    if (issued) issued.next = step;
    const next = publicStep(step);
    return {
      status: 200,
      body: {
        ok: true,
        performed: false,
        message: CONFIRMED_NOT_DONE,
        task: taskBody(tables, account, task, now),
        goal: routeCoreAgent("GET", `/api/core-agent/goals/${task.goalId}`, {}, account.user, tables, now).body?.goal ?? null,
        ...(next ? { next } : {}),
        ...(row.notify ? { notify: row.notify } : {}),
      },
    };
  }
  const list = registryFor(tables, account.user.id, now);
  const capability = findCapability(list, hold.capabilityId);
  const declared = capability?.actions.find((row) => row.name === hold.action);
  if (!capability || capability.availability === "offline" || capability.availability === "unavailable") {
    return unavailableResult(account, tables, task, capability, hold.action, hold.resourceScope, capability?.availability === "offline" ? "offline" : "unavailable", now);
  }
  if (!declared || declared.availability === "offline" || declared.availability === "unavailable") {
    return unavailableResult(account, tables, task, capability, hold.action, hold.resourceScope, declared?.availability === "offline" ? "offline" : "unavailable", now);
  }
  const risk = contractRisk(declared);
  if (!risk.executable) return { status: 409, body: { ok: false, performed: false, message: NOT_NOW, task: taskBody(tables, account, task, now) } };
  if (grantRevoked(tables.coreGrants, account.user.id, hold.capabilityId, hold.action, hold.resourceScope, now)) {
    return refusal(account, tables, task, hold.capabilityId, hold.action, hold.resourceScope, "refused", REVOKED, 403, now);
  }
  const adapter = await runtimePort();
  if (!adapter) return fail(503, NETWORK);
  const policy = evaluatePolicy({
    action: hold.action,
    risk,
    parentLevel: "full",
    requestedLevel: "full",
    confirm: true,
    grant: matchingGrant(tables.coreGrants, account.user.id, hold.capabilityId, hold.action, hold.resourceScope, now),
    resourceScope: hold.resourceScope,
    ownerUserId: account.user.id,
    now,
  }, adapter.tightenHandoff);
  if (!policy.allowed) return { status: 403, body: { ok: false, performed: false, message: policy.reason || NOT_NOW, task: taskBody(tables, account, task, now) } };
  if (goalOf(tables, task)?.status !== "active") return dispatchBlocked(goalOf(tables, task));
  tables.coreHolds.delete(task.id);
  return runDispatch(account, tables, task, capability, hold.action, hold.resourceScope, policy.approvalMode, now, crypto.randomUUID(), { ...options, executor: declared.executor });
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
    audit(tables, account, { targetRef: `task:${task.id}`, capability: "", action: "cancel", resourceScope: ownFile(task), decision: "cancelled", correlationId }, now);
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
    issued.evidence = preserveEvidence(live.evidence, issued.evidence) ?? issued.evidence;
    issued.verified = acceptedEvidence(tables, task, live);
    const frozen = task.status === "cancelled" || task.status === "paused" || task.status === "archived" || task.status === "blocked" || task.status === "failed" || task.status === "waiting_approval" || task.status === "completed";
    if (!frozen) applyOutcome(tables, task, live);
    else if (task.status === "blocked" && issued.verified) {
      task.status = "completed";
      issued.sideEffect = "done";
      issued.verified = true;
      issued.evidence = preserveEvidence(live.evidence, issued.evidence);
    }
  } else issued.verified = false;
  if (task.status === "completed" && issued.verified) rememberVerifiedResult(tables, task, issued.evidence, nowSafe());
  const read = routeCoreAgent("GET", `/api/core-agent/goals/${task.goalId}`, {}, account.user, tables, nowSafe());
  const step = publicStep(issued.next);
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
        evidence: attachObservations(publicEvidence(live?.evidence), issued.evidence),
        records: taskTurnRecords(tables, task.id),
        ...(step ? { next: step } : {}),
      },
      ...(step ? { next: step } : {}),
    },
  };
}

function canonicalEvidenceContent(body, counts) {
  return {
    counts,
    tools: Array.isArray(body.tools) ? body.tools : (Array.isArray(body.observation?.tools) ? body.observation.tools : null),
    filesChanged: body.filesChanged ?? null,
    fileContents: body.fileContents ?? null,
    commandResults: body.commandResults ?? null,
  };
}

function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

function evidenceDigest(content) {
  // Pure JS deterministic hash (matches Node 18/24 without extra imports)
  const raw = stableStringify(content);
  let h1 = 0xdeadbeef ^ raw.length;
  let h2 = 0x41c6ce57 ^ raw.length;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `evd-${(h2 >>> 0).toString(16).padStart(8, "0")}${(h1 >>> 0).toString(16).padStart(8, "0")}`;
}

function validateEvidenceRequest(account, tables, task, issued, body, now) {
  const list = registryFor(tables, account.user.id, now);
  const capability = findCapability(list, issued.capabilityId);
  const declared = capability?.actions.find((row) => row.name === issued.action);
  const risk = contractRisk(declared);
  if (!capability || !declared || declared.executor !== "runtime" || risk.nod) return { ok: false, response: fail(409, NOT_NOW) };
  const expectedBotId = capability.kind === "bot" && typeof capability.id === "string" && capability.id.startsWith("bot:") ? capability.id.slice(4) : "";
  const expectedThreadId = expectedBotId ? `bot-${expectedBotId}-task-${task.id}` : `company-task-${task.id}`;
  if (body.assignmentId !== undefined && body.assignmentId !== issued.runtimeAssignmentId) return { ok: false, response: fail(409, NOT_NOW) };
  if (capability.kind === "bot" && (
    !issued.botTurnClaimed || issued.botDesktopId !== account.desktopId
    || capability.desktopId !== account.desktopId || body.assignmentId !== issued.runtimeAssignmentId
  )) return { ok: false, response: fail(409, NOT_NOW) };
  if (body.botId !== undefined && body.botId !== expectedBotId) return { ok: false, response: fail(409, NOT_NOW) };
  if (body.threadId !== undefined && body.threadId !== expectedThreadId) return { ok: false, response: fail(409, NOT_NOW) };
  const counts = hostEvidence(body);
  const content = canonicalEvidenceContent(body, counts);
  const contentDigest = evidenceDigest(content);
  const receiptInput = {
    ownerUserId: account.user.id,
    desktopId: account.desktopId || "",
    taskId: task.id,
    dispatchId: issued.id,
    runtimeAssignmentId: issued.runtimeAssignmentId,
    botId: expectedBotId,
    threadId: expectedThreadId,
    criteriaSchemaVersion: issued.criteriaSnapshot?.schemaVersion ?? null,
    criteriaRevision: issued.criteriaSnapshot?.revision ?? null,
    contentDigest,
  };
  return { ok: true, capability, expectedBotId, expectedThreadId, counts, content, contentDigest, receiptInput };
}

function receiptMatchesInput(existing, expected) {
  return existing.ownerUserId === expected.ownerUserId
    && existing.desktopId === expected.desktopId
    && existing.taskId === expected.taskId
    && existing.dispatchId === expected.dispatchId
    && existing.runtimeAssignmentId === expected.runtimeAssignmentId
    && existing.botId === expected.botId
    && existing.threadId === expected.threadId
    && existing.criteriaSchemaVersion === expected.criteriaSchemaVersion
    && existing.criteriaRevision === expected.criteriaRevision
    && existing.contentDigest === expected.contentDigest;
}

async function reportEvidence(account, tables, taskId, body, now) {
  if (account.surface !== "desktop") return fail(403, DESKTOP_ONLY);
  if (modelReply(body)) return fail(400, MODEL_REFUSAL);
  const task = taskOf(tables, account.user.id, taskId);
  if (!task) return fail(404, "没有这个任务。");
  const closed = () => ["completed", "archived", "cancelled", "failed", "waiting_approval", "paused"].includes(task.status);
  const observationId = typeof body.observationId === "string" ? body.observationId.trim() : "";
  const issued = latestDispatch(tables, task);
  if (!issued?.runtimeAssignmentId) return fail(409, NOT_NOW);
  const adapter = await runtimePort();
  // Re-check task & dispatch after awaiting runtimePort so concurrent cancellation or newer dispatch wins.
  if (taskOf(tables, account.user.id, taskId) !== task || latestDispatch(tables, task) !== issued) return fail(409, NOT_NOW);
  // Shared identity, association, and content-digest validation for both terminal ACK and active paths.
  const validated = validateEvidenceRequest(account, tables, task, issued, body, now);
  if (!validated.ok) return validated.response;
  const { capability, expectedBotId, expectedThreadId, counts, content, receiptInput } = validated;
  const home = homeOf(account.user.id);
  const fullReceipt = observationId ? { observationId, ...receiptInput } : undefined;

  if (closed()) {
    if (!observationId) return fail(409, NOT_NOW);
    // Check authoritative SQLite receipt first if available; fallback to Pay coreObservations.
    let dbReceipt = null;
    if (adapter?.readEvidenceReceipt && home) {
      try {
        dbReceipt = adapter.readEvidenceReceipt(home.runtimeDb, account.user.id, observationId);
      } catch {
        return fail(503, NETWORK);
      }
    }
    if (dbReceipt) {
      if (!receiptMatchesInput(dbReceipt, receiptInput)) {
        return { status: 409, body: { ok: false, error: NOT_NOW, reason: "identity_mismatch", conflictKind: "identity_mismatch" } };
      }
      return {
        status: 200,
        body: { ok: true, persisted: true, idempotent: true, conflictKind: "duplicate_persisted", task: taskBody(tables, account, task, now) },
      };
    }
    if (tables.coreObservations?.has?.(observationId)) {
      const preCheck = reserveObservation(tables, {
        observationId,
        ownerUserId: account.user.id,
        desktopId: account.desktopId || "",
        taskId: task.id,
        dispatchId: issued.id,
        runtimeAssignmentId: issued.runtimeAssignmentId,
        botId: expectedBotId,
        threadId: expectedThreadId,
        criteriaSchemaVersion: issued.criteriaSnapshot?.schemaVersion ?? null,
        criteriaRevision: issued.criteriaSnapshot?.revision ?? null,
        content,
      }, now);
      if (!preCheck.ok) {
        return { status: preCheck.status, body: { ok: false, error: NOT_NOW, reason: preCheck.reason, conflictKind: preCheck.conflictKind } };
      }
      if (preCheck.idempotent) {
        return {
          status: 200,
          body: { ok: true, persisted: true, idempotent: true, conflictKind: "duplicate_persisted", task: taskBody(tables, account, task, now) },
        };
      }
    }
    return fail(409, NOT_NOW);
  }

  let reservedObs = false;
  let reconciledView = null;
  if (observationId) {
    const obsPayload = {
      observationId,
      ownerUserId: account.user.id,
      desktopId: account.desktopId || "",
      taskId: task.id,
      dispatchId: issued.id,
      runtimeAssignmentId: issued.runtimeAssignmentId,
      botId: expectedBotId,
      threadId: expectedThreadId,
      criteriaSchemaVersion: issued.criteriaSnapshot?.schemaVersion ?? null,
      criteriaRevision: issued.criteriaSnapshot?.revision ?? null,
      content,
    };
    let obsReg = reserveObservation(tables, obsPayload, now);
    // Re-enter read-only reconciliation when a prior attempt left status = commit_unknown.
    if (!obsReg.ok && obsReg.needsReconcile) {
      if (!adapter?.readEvidenceReceipt || !home) {
        return { status: 503, body: { ok: false, error: NETWORK, reason: "commit_unknown" } };
      }
      let committed;
      try {
        committed = adapter.readEvidenceReceipt(home.runtimeDb, account.user.id, observationId);
      } catch {
        return { status: 503, body: { ok: false, error: NETWORK, reason: "commit_unknown" } };
      }
      if (committed) {
        if (!receiptMatchesInput(committed, receiptInput)) {
          return { status: 409, body: { ok: false, error: NOT_NOW, reason: "identity_mismatch", conflictKind: "identity_mismatch" } };
        }
        reconciledView = { ...JSON.parse(committed.resultJson), receiptDuplicate: true };
        reservedObs = true;
      } else {
        releaseObservation(tables, observationId);
        obsReg = reserveObservation(tables, obsPayload, now);
      }
    }
    if (!reconciledView) {
      if (!obsReg.ok) {
        return {
          status: obsReg.status,
          body: { ok: false, error: NOT_NOW, reason: obsReg.reason, conflictKind: obsReg.conflictKind },
        };
      }
      if (obsReg.idempotent) {
        return {
          status: 200,
          body: { ok: true, persisted: true, idempotent: true, conflictKind: "duplicate_persisted", task: taskBody(tables, account, task, now) },
        };
      }
      reservedObs = true;
    }
  }
  if (!reconciledView && (!adapter?.recordAssignmentEvidence || !home)) {
    if (reservedObs) releaseObservation(tables, observationId);
    return fail(503, NETWORK);
  }
  const location = issued.location === "cloud" ? "cloud" : "local";
  let view = reconciledView;
  if (!view) {
    try {
      view = adapter.recordAssignmentEvidence(home.runtimeDb, account.user.id, issued.runtimeAssignmentId, counts, location, fullReceipt);
    } catch (error) {
      if (error?.code === "EVIDENCE_IDENTITY_MISMATCH" || error?.conflictKind === "identity_mismatch") {
        if (reservedObs) releaseObservation(tables, observationId);
        return { status: 409, body: { ok: false, error: NOT_NOW, reason: "identity_mismatch", conflictKind: "identity_mismatch" } };
      }
      // Read-only reconciliation against authoritative SQLite receipt: never blindly release if commit outcome is unknown.
      if (reservedObs && adapter?.readEvidenceReceipt) {
        let committed;
        try {
          committed = adapter.readEvidenceReceipt(home.runtimeDb, account.user.id, observationId);
        } catch {
          markObservationUnknown(tables, observationId, now);
          return { status: 503, body: { ok: false, error: NETWORK, reason: "commit_unknown" } };
        }
        if (committed) {
          if (!receiptMatchesInput(committed, receiptInput)) {
            if (reservedObs) releaseObservation(tables, observationId);
            return { status: 409, body: { ok: false, error: NOT_NOW, reason: "identity_mismatch", conflictKind: "identity_mismatch" } };
          }
          view = { ...JSON.parse(committed.resultJson), receiptDuplicate: true };
        } else {
          releaseObservation(tables, observationId);
          return fail(503, NETWORK);
        }
      } else if (reservedObs) {
        markObservationUnknown(tables, observationId, now);
        return { status: 503, body: { ok: false, error: NETWORK, reason: "commit_unknown" } };
      } else {
        return fail(503, NETWORK);
      }
    }
  }
  if (!view) {
    if (reservedObs) releaseObservation(tables, observationId);
    return fail(409, NOT_NOW);
  }
  if (reservedObs) {
    confirmObservation(tables, observationId, { dispatchId: issued.id, runtimeAssignmentId: issued.runtimeAssignmentId }, now);
  }
  const observation = desktopObservation(body, {
    surface: account.surface,
    taskId: task.id,
    dispatchId: issued.id,
    runtimeAssignmentId: issued.runtimeAssignmentId,
    ...(expectedBotId ? { botId: expectedBotId } : {}),
    threadId: expectedThreadId,
    criteriaSnapshot: issued.criteriaSnapshot,
    desktopId: account.desktopId,
    turn: dispatchTurn(tables, task, issued),
  });
  const clean = combineEvidence(counts, observation, issued.evidence);
  issued.evidence = clean;
  issued.runtimeStatus = view.status;
  const verified = acceptedEvidence(tables, task, { ...view, evidence: clean });
  const legacyComplete = !verified && legacyExecutionComplete(tables, task, { ...view, evidence: clean });
  issued.verified = verified;
  const correlationId = issued.correlationId || crypto.randomUUID();
  if (verified || legacyComplete) {
    const guarded = applyTaskTransition(tables, task, "evidence_reported", { verified, legacyComplete }, { expectedStateVersion: currentStateVersion(task), now });
    if (!guarded.ok) {
      return { status: 409, body: { ok: false, error: NOT_NOW, reason: guarded.reason, conflictKind: "terminal_rejected" } };
    }
    issued.sideEffect = "done";
    recordSideEffect(tables, { ownerUserId: account.user.id, taskId: task.id, dispatchId: issued.id, operationId: "evidence_settlement", status: "done" }, now);
    if (verified) {
      const memClaim = claimOnce(tables, {
        ownerUserId: account.user.id,
        taskId: task.id,
        kind: "memory_write",
        payload: { dispatchId: issued.id, criteriaRevision: issued.criteriaSnapshot?.revision ?? null },
      }, now);
      if (memClaim.claimed) rememberVerifiedResult(tables, task, clean, now);
    }
    issued.next = issued.scheduled ? null : await followSame(account, tables, task, capability, issued.action, now, {});
    return resultBody(account, tables, task, { ...view, evidence: clean }, true, now, correlationId, capability, issued.action, issued.resourceScope, issued.next, true);
  }
  const prevBlockedStatus = task.status;
  task.status = "blocked";
  if (task.status !== prevBlockedStatus) task.stateVersion = currentStateVersion(task) + 1;
  task.updatedAt = stamp(now);
  issued.sideEffect = "done";
  issued.next = { kind: "blocked", reason: THIN_EVIDENCE, taskId: task.id };
  return resultBody(account, tables, task, { ...view, evidence: clean }, false, now, correlationId, capability, issued.action, issued.resourceScope, issued.next, true);
}

function nowSafe() {
  return Date.now();
}

function grantBody(account, tables, body, now) {
  const agent = agentFor(tables, account.user.id);
  if (!agent) return fail(404, "还没有主助理。");
  const list = registryFor(tables, account.user.id, now);
  const capability = findCapability(list, body.capability);
  if (!capability) return fail(400, "没有这项能力。");
  const declared = capability.actions.find((row) => row.name === body.action);
  if (!contractRisk(declared).executable) return fail(400, "这一步不能由助理执行。");
  return createGrant(tables, account.user.id, {
    capability: body.capability,
    action: body.action,
    resourceScope: body.resourceScope,
    decisionMode: body.decisionMode,
    expiresAt: body.expiresAt,
    subjectRef: agent.id,
  }, now);
}

function adoptCompleted(task, issued, evidence) {
  task.status = "completed";
  task.updatedAt = stamp(Date.now());
  if (!issued) return;
  issued.sideEffect = "done";
  issued.verified = true;
  issued.runtimeStatus = "completed";
  if (evidence) issued.evidence = preserveEvidence(evidence, issued.evidence);
}

function adoptLegacyCompleted(task, issued, evidence) {
  task.status = "completed";
  task.updatedAt = stamp(Date.now());
  if (!issued) return;
  issued.sideEffect = "done";
  issued.verified = false;
  issued.runtimeStatus = "completed";
  if (evidence) issued.evidence = preserveEvidence(evidence, issued.evidence);
}

/** A restarted snapshot keeps a finished side effect and does not run it again.
 * Interrupted work that cannot be adopted becomes blocked. */
export function recoverInterrupted(tables, now = Date.now()) {
  if (!tables?.coreTasks || typeof tables.coreTasks.values !== "function") return;
  ensureMaps(tables);
  for (const record of tables.coreIdempotency?.values() ?? []) {
    if (record.kind !== "dispatch" || !record.pending) continue;
    const task = tables.coreTasks.get(record.taskId);
    if (!task || task.ownerUserId !== record.ownerUserId || task.retainUntil || record.key !== computeIdempotencyKey(botClaim(task))) continue;
    const goal = goalOf(tables, task);
    if (goal?.botWork) goal.botWork.remaining = 0;
    if (!latestDispatch(tables, task)?.runtimeAssignmentId) {
      record.interrupted = true;
      task.blockingReason = "side_effect_unknown";
      if (task.status === "ready") {
        task.status = "blocked";
        task.stateVersion = currentStateVersion(task) + 1;
      }
    }
  }
  for (const task of tables.coreTasks.values()) {
    if (!task || task.retainUntil || (task.status !== "running" && task.status !== "verifying")) continue;
    const issued = latestDispatch(tables, task);
    if (storedVerified(tables, task, issued)) {
      adoptCompleted(task, issued, issued.evidence);
      task.updatedAt = stamp(now);
      rememberVerifiedResult(tables, task, issued.evidence, now);
      continue;
    }
    if (storedDone(issued) && legacyExecutionComplete(tables, task, { status: "completed", evidence: issued.evidence })) {
      adoptLegacyCompleted(task, issued, issued.evidence);
      task.updatedAt = stamp(now);
      continue;
    }
    let live = null;
    if (issued?.runtimeAssignmentId && port?.reconcileAssignment) {
      const home = homeOf(task.ownerUserId);
      const location = issued.location === "cloud" ? "cloud" : "local";
      if (home) {
        try { live = port.reconcileAssignment(home.runtimeDb, task.ownerUserId, issued.runtimeAssignmentId, location); } catch { live = null; }
      }
    }
    if (live && issued) issued.evidence = preserveEvidence(live.evidence, issued.evidence) ?? issued.evidence;
    if (live && acceptedEvidence(tables, task, live)) {
      adoptCompleted(task, issued, live.evidence);
      task.updatedAt = stamp(now);
      rememberVerifiedResult(tables, task, issued.evidence, now);
      continue;
    }
    if (live && legacyExecutionComplete(tables, task, live)) {
      adoptLegacyCompleted(task, issued, live.evidence);
      task.updatedAt = stamp(now);
      continue;
    }
    if (issued?.sideEffectStatus === "unknown") {
      const prevUnknownStatus = task.status;
      task.status = "blocked";
      if (task.status !== prevUnknownStatus) task.stateVersion = currentStateVersion(task) + 1;
      task.blockingReason = "side_effect_unknown";
      task.updatedAt = stamp(now);
      continue;
    }
    if (task.status === "verifying" && issued?.sideEffect === "done") continue;
    if (live?.status === "failed" || live?.status === "cancelled") {
      const prevLiveStatus = task.status;
      task.status = live.status;
      if (task.status !== prevLiveStatus) task.stateVersion = currentStateVersion(task) + 1;
      task.updatedAt = stamp(now);
      continue;
    }
    const prevRecStatus = task.status;
    task.status = "blocked";
    if (task.status !== prevRecStatus) task.stateVersion = currentStateVersion(task) + 1;
    task.updatedAt = stamp(now);
    audit(tables, { user: { id: task.ownerUserId }, surface: "web" }, {
      targetRef: `task:${task.id}`,
      capability: issued?.capabilityId || "",
      action: issued?.action || "recover",
      resourceScope: issued?.resourceScope || ownFile(task),
      decision: "blocked",
      correlationId: issued?.correlationId || crypto.randomUUID(),
    }, now);
  }
}

function withinBudget(work) {
  return Number.isSafeInteger(work?.quotaLimit) && work.quotaLimit >= TASK_HOLD && work.quotaLimit <= 3
    && Array.isArray(work.billingIds) && (work.billingIds.length + 1) * TASK_HOLD <= work.quotaLimit;
}

// A released hold can still receive a late usage report. Never recycle its budget slot.
export function botBillingTarget(tables, user, ref, now) {
  if (typeof ref?.taskId !== "string" || typeof ref.assignmentId !== "string" || !ref.assignmentId) return null;
  const task = taskOf(tables, user.id, ref.taskId);
  if (task?.status !== "verifying") return null;
  const issued = latestDispatch(tables, task);
  if (!issued?.botTurnClaimed || issued.runtimeAssignmentId !== ref.assignmentId) return null;
  if (!issued.scheduled) return { issued };
  const goal = goalOf(tables, task);
  const work = goal?.botWork;
  if (goal?.status !== "active" || !goal.progressCheck || !withinBudget(work) || work.id !== issued.scheduleId
      || !(work.expiresAt > now) || issued.billingId || hasUnknownSideEffect(tables, task)
      || !work.bindings?.[task.id] || botBinding(tables, task, registryFor(tables, user.id, now), now) !== work.bindings[task.id]) return null;
  return { issued, work };
}

function noteDesktopTurn(account, tables, taskId, body, now) {
  if (account.surface !== "desktop") return fail(403, DESKTOP_ONLY);
  const checking = body?.event === "check";
  const reserving = body?.event === "reserve";
  const event = checking || reserving || body?.event === "opened" ? "turn_opened" : body?.event === "failed" ? "turn_failed" : "";
  if (!event) return fail(400, NOT_NOW);
  const task = taskOf(tables, account.user.id, taskId);
  if (!task) return fail(404, "没有这个任务。");
  if (task.status !== "verifying") return fail(409, NOT_NOW);
  const issued = latestDispatch(tables, task);
  if (!issued?.runtimeAssignmentId) return fail(409, NOT_NOW);
  const capability = findCapability(registryFor(tables, account.user.id, now), issued.capabilityId);
  const declared = capability?.actions.find((row) => row.name === issued.action);
  if (!declared || declared.executor !== "runtime" || !companyTaskTurnAllowed(issued.action)) return fail(409, NOT_NOW);
  if ((checking || reserving) && capability.kind !== "bot") return fail(409, NOT_NOW);
  let approvalMode;
  if (capability.kind === "bot") {
    if (issued.botDesktopId !== account.desktopId || capability.desktopId !== account.desktopId
      || body.assignmentId !== issued.runtimeAssignmentId) return fail(409, NOT_NOW);
    if (event === "turn_opened") {
      const grant = matchingGrant(tables.coreGrants, account.user.id, issued.capabilityId, issued.action, issued.resourceScope, now);
      if (capability.availability !== "available" || !grant) return fail(409, NOT_NOW);
      if (checking) {
        if (!issued.botClaimId || issued.botClaimId !== body.claimId ||
            (!issued.botTurnClaimed && !(issued.botClaimUntil > now)) ||
            issued.botClaimMode !== grant.decisionMode) return fail(409, NOT_NOW);
        if (issued.botTurnClaimed) return { status: 200, body: { checked: true, approvalMode: grant.decisionMode } };
      } else if (issued.botTurnClaimed || issued.botClaimUntil > now) {
        return fail(409, NOT_NOW);
      }
      if (reserving) {
        if (typeof body.claimId !== "string" || !/^[a-f0-9-]{36}$/i.test(body.claimId)) return fail(400, NOT_NOW);
        issued.botClaimId = body.claimId;
        issued.botClaimUntil = now + 60000;
        issued.botClaimMode = grant.decisionMode;
        return { status: 200, body: { reserved: true, approvalMode: grant.decisionMode } };
      }
      if (!checking) delete issued.botClaimId;
      if (issued.scheduled) {
        const goal = goalOf(tables, task);
        const work = goal?.botWork;
        if (body.quotaProtocol !== 1 || !withinBudget(work) || refreshBalance(account.user, now) < TASK_HOLD
            || goal?.status !== "active" || !work?.id || !(work.expiresAt > now) || work.id !== issued.scheduleId || !goal.progressCheck
            || grant.decisionMode !== "auto" || !work.bindings?.[task.id] || hasUnknownSideEffect(tables, task)
            || dependencyStateOf(tables, task).blocked
            || botBinding(tables, task, registryFor(tables, account.user.id, now), now) !== work.bindings[task.id]) {
          return fail(409, NOT_NOW);
        }
      }
      issued.botTurnClaimed = true;
      approvalMode = grant.decisionMode;
    }
  }
  audit(tables, account, {
    targetRef: `task:${task.id}`,
    capability: issued.capabilityId,
    action: issued.action,
    resourceScope: issued.resourceScope,
    decision: event,
    correlationId: issued.correlationId || crypto.randomUUID(),
  }, now);
  return {
    status: 200,
    body: { ok: true, performed: false, event, ...(checking ? { checked: true } : {}), ...(approvalMode ? { approvalMode } : {}), task: taskBody(tables, account, task, now) },
  };
}

function decideAudit(tables, account, agentId, fields, now) {
  const notifyKind = notifyFor(fields.decision);
  return writeAudit(tables, {
    id: crypto.randomUUID(),
    ownerUserId: account.user.id,
    actorRef: `core-agent:${agentId}`,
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

function parseTaskRequirements(task) {
  const raw = Array.isArray(task?.requiredCapabilities) ? task.requiredCapabilities : [];
  const requiredBots = [];
  const requiredSkills = [];
  const requiredCapIds = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cap = item.trim();
    if (!cap) continue;
    if (cap.startsWith("bot:")) requiredBots.push(cap.slice(4));
    else if (cap.startsWith("skill:")) requiredSkills.push(cap.slice(6));
    else requiredCapIds.push(cap);
  }
  return {
    hasRequirements: requiredBots.length > 0 || requiredSkills.length > 0 || requiredCapIds.length > 0,
    requiredBots: [...new Set(requiredBots)],
    requiredSkills: [...new Set(requiredSkills)],
    requiredCapIds: [...new Set(requiredCapIds)],
  };
}

function capabilitySatisfiesTask(capability, req) {
  if (!req.hasRequirements) return true;
  if (!capability) return false;
  if (req.requiredBots.length > 0) {
    if (capability.kind !== "bot" || !req.requiredBots.includes(String(capability.botId || ""))) return false;
  }
  if (req.requiredSkills.length > 0) {
    if (capability.kind !== "bot") return false;
    const skills = new Set(Array.isArray(capability.skills) ? capability.skills : []);
    for (const skill of req.requiredSkills) {
      if (!skills.has(skill)) return false;
    }
  }
  if (req.requiredCapIds.length > 0 && req.requiredBots.length === 0 && req.requiredSkills.length === 0) {
    if (!req.requiredCapIds.includes(capability.id)) return false;
  }
  return true;
}

function nextDecideableTask(tables, goal) {
  const rows = [];
  for (const row of tables.coreTasks.values()) {
    if (!row || row.retainUntil || row.goalId !== goal.id || row.ownerUserId !== goal.ownerUserId) continue;
    if (row.status !== "ready") continue;
    rows.push(row);
  }
  rows.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
  let firstBlocked = null;
  for (const row of rows) {
    const dep = dependencyStateOf(tables, row);
    if (!dep.blocked && !dep.unknownSideEffect) {
      return { task: row, blockedTask: null, dep: null };
    }
    if (!firstBlocked || (dep.unknownSideEffect && !firstBlocked.dep.unknownSideEffect)) {
      firstBlocked = { task: null, blockedTask: row, dep };
    }
  }
  return firstBlocked ?? { task: null, blockedTask: null, dep: null };
}

/** Pick the best live grant on the task scope. When the task declares
 * `requiredCapabilities`, only grants satisfying those hard requirements
 * qualify (preferring online, matcher-ranked bots); legacy tasks without
 * `requiredCapabilities` keep the latest-live-grant behavior. */
function pickGrantedAction(tables, userId, task, list, now) {
  const scope = typeof task === "string" ? task : ownFile(task);
  const req = typeof task === "string"
    ? { hasRequirements: false, requiredBots: [], requiredSkills: [], requiredCapIds: [] }
    : parseTaskRequirements(task);
  const liveCandidates = [];
  let revoked = null;
  let matchingRevoked = null;
  for (const row of tables.coreGrants.values()) {
    if (!row || row.ownerUserId !== userId || row.resourceScope !== scope) continue;
    const capability = findCapability(list, row.capability);
    const declared = capability?.actions.find((item) => item.name === row.action);
    const risk = contractRisk(declared);
    if (!capability || !declared || !risk.executable) continue;
    const candidate = { grant: row, capability, declared, risk };
    if (row.revokedAt || (row.expiresAt && Date.parse(row.expiresAt) <= now)) {
      if (row.revokedAt) {
        if (!revoked || String(row.createdAt) > String(revoked.grant.createdAt)) revoked = candidate;
        if (req.hasRequirements && capabilitySatisfiesTask(capability, req) && (!matchingRevoked || String(row.createdAt) > String(matchingRevoked.grant.createdAt))) {
          matchingRevoked = candidate;
        }
      }
      continue;
    }
    liveCandidates.push(candidate);
  }
  if (!req.hasRequirements) {
    let live = null;
    for (const candidate of liveCandidates) {
      if (!live || String(candidate.grant.createdAt) > String(live.grant.createdAt)) live = candidate;
    }
    return { live, revoked, liveCount: liveCandidates.length, capabilityMismatch: false, match: null };
  }
  const grants = [...(tables.coreGrants?.values?.() ?? [])].filter((g) => g?.ownerUserId === userId);
  const match = typeof task === "object" && task ? matchTaskBots({ task, capabilities: list, grants, now }) : null;
  const matching = liveCandidates.filter((c) => capabilitySatisfiesTask(c.capability, req));
  if (matching.length > 0) {
    const rankByCap = new Map();
    if (Array.isArray(match?.candidates)) {
      match.candidates.forEach((c, idx) => rankByCap.set(c.capabilityId, idx));
    }
    matching.sort((a, b) => {
      const aAvail = a.capability.availability === "available" && a.declared.availability === "available" ? 0 : 1;
      const bAvail = b.capability.availability === "available" && b.declared.availability === "available" ? 0 : 1;
      if (aAvail !== bAvail) return aAvail - bAvail;
      const aRank = rankByCap.has(a.capability.id) ? rankByCap.get(a.capability.id) : Number.MAX_SAFE_INTEGER;
      const bRank = rankByCap.has(b.capability.id) ? rankByCap.get(b.capability.id) : Number.MAX_SAFE_INTEGER;
      if (aRank !== bRank) return aRank - bRank;
      return String(b.grant.createdAt).localeCompare(String(a.grant.createdAt));
    });
    return { live: matching[0], revoked: matchingRevoked, liveCount: matching.length, capabilityMismatch: false, match };
  }
  return {
    live: null,
    revoked: matchingRevoked,
    liveCount: 0,
    capabilityMismatch: liveCandidates.length > 0 || match?.status === "no_match",
    match,
  };
}

function decideGoalBody(tables, account, goal, now) {
  return routeCoreAgent("GET", `/api/core-agent/goals/${goal.id}`, {}, account.user, tables, now).body?.goal ?? null;
}

function decideStop(tables, account, agentId, goal, task, pick, decision, decided, step, message, status, now, extra = null) {
  const row = decideAudit(tables, account, agentId, {
    targetRef: `task:${task.id}`,
    capability: pick?.capability?.id || "",
    action: pick?.grant?.action || "",
    resourceScope: ownFile(task),
    decision,
    correlationId: crypto.randomUUID(),
  }, now);
  const next = publicStep(step);
  return {
    status,
    body: {
      ok: status < 400,
      decided,
      performed: false,
      message,
      task: taskBody(tables, account, task, now),
      goal: decideGoalBody(tables, account, goal, now),
      ...(next ? { next } : {}),
      ...(row.notify ? { notify: row.notify } : {}),
      ...extra,
    },
  };
}

/** The Core Agent picks one next step inside live grants on that goal.
 * Anything outside them stops: high-risk actions still nod, revoked or
 * expired grants stop the replay, dependency/side-effect blockers and
 * missing capabilities stop cleanly, and a missing grant asks for authorization.
 * The decision itself is audited as the Core Agent; the approval mode it
 * hands to the runtime is tightened, never widened. */
async function decideGoalNext(account, tables, goalId, body, now, scheduled) {
  if (modelReply(body)) return fail(400, MODEL_REFUSAL);
  const id = UUID.test(goalId) ? goalId.toLowerCase() : "";
  const goal = id ? tables.goals?.get(id) : null;
  if (!goal || goal.retainUntil || goal.ownerUserId !== account.user.id) return fail(404, "没有这个目标。");
  if (goal.status !== "active") return dispatchBlocked(goal);
  const agentId = agentFor(tables, account.user.id)?.id || "";
  const picked = nextDecideableTask(tables, goal);
  if (!picked.task && picked.blockedTask) {
    const blockedTask = picked.blockedTask;
    const reason = picked.dep.unknownSideEffect
      ? "任务存在未知副作用状态，暂不可自主派发。"
      : "前置依赖任务尚未完成，暂不可派发。";
    const extra = picked.dep.unknownSideEffect
      ? { unknownSideEffect: true }
      : { blockingTaskIds: picked.dep.blockingTaskIds };
    return decideStop(tables, account, agentId, goal, blockedTask, null, "blocked", "blocked",
      { kind: "blocked", reason, taskId: blockedTask.id }, reason, 200, now, extra);
  }
  const task = picked.task;
  if (!task) {
    return {
      status: 200,
      body: {
        ok: true,
        decided: "done",
        performed: false,
        message: "这个目标下没有可决定的下一步。",
        goal: decideGoalBody(tables, account, goal, now),
      },
    };
  }
  const scope = ownFile(task);
  const list = registryFor(tables, account.user.id, now);
  const { live, revoked, liveCount, capabilityMismatch, match } = pickGrantedAction(tables, account.user.id, task, list, now);
  if (!live) {
    if (revoked && liveCount === 0) {
      return decideStop(tables, account, agentId, goal, task, revoked, "revoked", "revoked",
        { kind: "blocked", reason: REVOKED, taskId: task.id }, REVOKED, 403, now);
    }
    if (match && (match.status === "approval_required" || match.status === "multiple_candidates")) {
      const reason = "存在匹配的在线专业 Bot，但该任务尚未授予对应执行授权。";
      return decideStop(tables, account, agentId, goal, task, null, "blocked", "authorize",
        { kind: "authorize", reason, taskId: task.id }, reason, 200, now,
        { recommendedBotId: match.recommendedBotId, missingCapabilities: [] });
    }
    if (capabilityMismatch) {
      const reason = "缺少满足任务所需能力的可用授权执行者。";
      return decideStop(tables, account, agentId, goal, task, null, "blocked", "blocked",
        { kind: "blocked", reason, taskId: task.id }, reason, 200, now,
        { missingCapabilities: match?.missingCapabilities ?? [] });
    }
    return decideStop(tables, account, agentId, goal, task, null, "blocked", "authorize",
      { kind: "authorize", reason: "下一步还没有授权。", taskId: task.id }, "下一步还没有授权。", 200, now);
  }
  if (live.risk.nod) {
    return decideStop(tables, account, agentId, goal, task, live, "needs_approval", "confirm",
      { kind: "confirm", reason: NOT_CONFIRMED, taskId: task.id }, NOT_CONFIRMED, 200, now);
  }
  if (live.capability.availability !== "available" || live.declared.availability !== "available") {
    const offline = live.capability.availability === "offline" || live.declared.availability === "offline";
    const reason = offline ? "下一步的本地环境离线。" : "下一步需要的能力现在不可用。";
    return decideStop(tables, account, agentId, goal, task, live, "blocked", "blocked",
      { kind: "blocked", reason, taskId: task.id, capability: live.capability.id, action: live.grant.action, resourceScope: scope }, reason, 200, now);
  }
  const policy = evaluatePolicy({
    action: live.grant.action,
    risk: live.risk,
    parentLevel: "full",
    requestedLevel: live.grant.decisionMode,
    confirm: false,
    grant: live.grant,
    resourceScope: scope,
    ownerUserId: account.user.id,
    now,
  }, await handoffTighten());
  if (!policy.allowed) {
    return decideStop(tables, account, agentId, goal, task, live, "refused", "refused",
      { kind: "authorize", reason: policy.reason || NOT_NOW, taskId: task.id, capability: live.capability.id, action: live.grant.action, resourceScope: scope },
      policy.reason || NOT_NOW, 403, now);
  }
  if (goal.status !== "active") return dispatchBlocked(goal);
  if (scheduled && (scheduled.task !== task || policy.approvalMode !== "auto" || !scheduled.valid())) return fail(409, NOT_NOW);
  const correlationId = crypto.randomUUID();
  decideAudit(tables, account, agentId, {
    targetRef: `task:${task.id}`,
    capability: live.capability.id,
    action: live.grant.action,
    resourceScope: scope,
    decision: "allowed",
    correlationId,
  }, now);
  const ran = await runDispatch(account, tables, task, live.capability, live.grant.action, scope, policy.approvalMode, now, correlationId, { executor: live.declared.executor, follow: false, scheduled });
  if (ran?.body && typeof ran.body === "object" && !Array.isArray(ran.body)) {
    ran.body.decided = ran.status === 200 && ran.body.ok === true ? "allowed" : "blocked";
  }
  return ran;
}

/** One follow-up stop per task: what needs the person, in their own goal.
 * `decideable` is true when an unblocked ready task still has a live, available,
 * capability-matched, non-nod grant. */
function followUpAttention(tables, account, goal, tasks, now) {
  const list = registryFor(tables, account.user.id, now);
  const attention = goal.status === "paused" ? [{ kind: "paused", reason: PAUSED_GOAL, at: goal.updatedAt }] : [];
  let decideable = false;
  for (const task of tasks) {
    const step = publicStep(latestDispatch(tables, task)?.next);
    if (task.status === "waiting_approval") {
      attention.push({ taskId: task.id, kind: "confirm", reason: step?.reason || NOT_CONFIRMED, at: task.updatedAt });
      continue;
    }
    if (task.status === "failed") {
      attention.push({ taskId: task.id, kind: "failed", reason: "执行没有完成。", at: task.updatedAt });
      continue;
    }
    if (task.status === "blocked") {
      attention.push({ taskId: task.id, kind: "blocked", reason: step?.reason || NOT_NOW, at: task.updatedAt });
      continue;
    }
    if (task.status === "paused") {
      attention.push({ taskId: task.id, kind: "paused", reason: step?.reason || "已暂停。", at: task.updatedAt });
      continue;
    }
    if (task.status !== "ready" || goal.status === "paused") continue;
    const dep = dependencyStateOf(tables, task);
    if (dep.unknownSideEffect) {
      attention.push({ taskId: task.id, kind: "blocked", reason: "任务存在未知副作用状态，需人工核对后才能继续。", at: task.updatedAt });
      continue;
    }
    if (dep.blocked) {
      const stalled = dep.blockingTaskIds.some((depId) => {
        const depTask = tables.coreTasks?.get(depId);
        return !depTask || depTask.retainUntil || depTask.status === "failed" || depTask.status === "blocked" || depTask.status === "cancelled" || depTask.status === "paused";
      });
      if (stalled) {
        attention.push({ taskId: task.id, kind: "blocked", reason: "前置依赖任务尚未完成。", blockingTaskIds: dep.blockingTaskIds, at: task.updatedAt });
      }
      continue;
    }
    const { live, revoked, liveCount, capabilityMismatch, match } = pickGrantedAction(tables, account.user.id, task, list, now);
    if (live?.risk.nod) attention.push({ taskId: task.id, kind: "confirm", reason: NOT_CONFIRMED, at: task.updatedAt });
    else if (!live && revoked && liveCount === 0) attention.push({ taskId: task.id, kind: "authorize", reason: REVOKED, at: task.updatedAt });
    else if (!live && match && (match.status === "approval_required" || match.status === "multiple_candidates")) {
      attention.push({ taskId: task.id, kind: "authorize", reason: "存在匹配的在线专业 Bot，但该任务尚未授予对应执行授权。", at: task.updatedAt });
    } else if (!live && capabilityMismatch) {
      attention.push({ taskId: task.id, kind: "blocked", reason: "缺少满足任务所需能力的可用授权执行者。", at: task.updatedAt });
    } else if (!live) attention.push({ taskId: task.id, kind: "authorize", reason: "下一步还没有授权。", at: task.updatedAt });
    else if (live.capability.availability !== "available" || live.declared.availability !== "available") {
      const offline = live.capability.availability === "offline" || live.declared.availability === "offline";
      attention.push({ taskId: task.id, kind: "blocked", reason: offline ? "下一步的本地环境离线。" : "下一步需要的能力现在不可用。", at: task.updatedAt });
    } else decideable = true;
  }
  return { attention, decideable };
}

/** The goal and its open tasks, owned by this account, or null when not readable. */
function followUpContext(account, tables, goalId) {
  const id = UUID.test(goalId) ? goalId.toLowerCase() : "";
  const goal = id ? tables.goals?.get(id) : null;
  if (!goal || goal.retainUntil || goal.ownerUserId !== account.user.id) return null;
  const tasks = [];
  for (const row of tables.coreTasks.values()) {
    if (row && !row.retainUntil && row.goalId === goal.id && row.ownerUserId === account.user.id) tasks.push(row);
  }
  tasks.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
  return { goal, tasks };
}

/** The goal keeps being answered for after single tasks end. The follow-up view only
 * derives from stored state: a failed or interrupted step is shown with its reason and
 * an explainable next stop, never as still running or as accepted work. */
function followUpView(account, tables, goal, tasks, now) {
  const { attention, decideable } = mutableGoal(goal) ? followUpAttention(tables, account, goal, tasks, now) : { attention: [], decideable: false };
  const targets = new Set([`goal:${goal.id}`]);
  for (const task of tasks) targets.add(`task:${task.id}`);
  const records = listAccountActivity(tables, account.user.id, targets);
  const next = deriveFollowUpNext(goal, tasks, attention, decideable);
  return {
    status: 200,
    body: {
      ok: true,
      goal: decideGoalBody(tables, account, goal, now),
      followUp: { at: stamp(now), next, decideable, attention, records },
    },
  };
}

/** GET follow-up is strictly read-only: it derives the view from stored state and
 * never touches tasks, dispatches, audit, or memory, and never asks the runtime
 * anything. Polling or refreshing a page must not change business state; runtime
 * reconciliation is the explicit POST follow-up/reconcile operation below. */
function deriveFollowUpNext(goal, tasks, attention, decideable) {
  if (goal.status === "paused") return publicStep({ kind: "blocked", reason: PAUSED_GOAL });
  if (!mutableGoal(goal)) {
    return publicStep({ kind: "done", reason: "这个目标已经关闭。" });
  }
  const needing = attention.find((row) => row.kind === "failed")
    || attention.find((row) => row.kind === "confirm")
    || attention.find((row) => row.kind === "blocked")
    || attention.find((row) => row.kind === "authorize")
    || attention.find((row) => row.kind === "paused");
  if (needing?.kind === "confirm") return publicStep({ kind: "confirm", reason: needing.reason, taskId: needing.taskId });
  if (needing?.kind === "authorize") return publicStep({ kind: "authorize", reason: needing.reason, taskId: needing.taskId });
  if (needing?.kind === "failed") return publicStep({ kind: "blocked", reason: `${needing.reason}恢复方式还没有决定。`, taskId: needing.taskId });
  if (needing) return publicStep({ kind: "blocked", reason: needing.reason, taskId: needing.taskId });
  const running = tasks.find((row) => row.status === "running" || row.status === "verifying");
  if (running) return publicStep({ kind: "await_evidence", reason: "等待执行结果。", taskId: running.id });
  if (!decideable) return publicStep({ kind: "done", reason: "这个目标下没有要继续的步骤。" });
  return null;
}

function followUpUrgency(item) {
  const kinds = new Set((item.attention || []).map((a) => a.kind));
  if (kinds.has("failed")) return 0;
  if (kinds.has("confirm")) return 1;
  if (kinds.has("blocked")) return 2;
  if (kinds.has("authorize")) return 3;
  if (kinds.has("paused")) return 4;
  if (item.decideable) return 5;
  if (item.next?.kind === "await_evidence") return 6;
  return 7;
}

/** Strictly read-only account-level follow-up summary across active/paused goals.
 * Never mutates tasks, dispatches, audit, or memories, and never triggers external actions. */
function accountFollowUp(account, tables, now) {
  const userId = account.user.id;
  const openGoals = [];
  for (const goal of tables.goals?.values?.() ?? []) {
    if (!goal || goal.retainUntil || goal.ownerUserId !== userId) continue;
    if (!mutableGoal(goal)) continue;
    openGoals.push(goal);
  }
  const items = [];
  let needsAttentionCount = 0;
  let decideableCount = 0;
  let awaitingEvidenceCount = 0;
  let doneCount = 0;
  for (const goal of openGoals) {
    const tasks = [];
    for (const row of tables.coreTasks?.values?.() ?? []) {
      if (row && !row.retainUntil && row.goalId === goal.id && row.ownerUserId === userId) tasks.push(row);
    }
    tasks.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
    const { attention, decideable } = followUpAttention(tables, account, goal, tasks, now);
    const next = deriveFollowUpNext(goal, tasks, attention, decideable);
    if (attention.length > 0) needsAttentionCount += 1;
    else if (decideable) decideableCount += 1;
    else if (next?.kind === "await_evidence") awaitingEvidenceCount += 1;
    else doneCount += 1;
    items.push({
      goalId: goal.id,
      title: goal.title || "",
      status: goal.status,
      updatedAt: goal.updatedAt || "",
      decideable,
      next,
      attentionCount: attention.length,
      attention,
    });
  }
  items.sort((a, b) =>
    followUpUrgency(a) - followUpUrgency(b)
    || String(b.updatedAt).localeCompare(String(a.updatedAt))
    || String(a.goalId).localeCompare(String(b.goalId)),
  );
  const goals = items.map(({ updatedAt: _u, ...rest }) => rest);
  return {
    status: 200,
    body: {
      ok: true,
      at: stamp(now),
      summary: {
        totalGoals: goals.length,
        needsAttentionCount,
        decideableCount,
        awaitingEvidenceCount,
        doneCount,
      },
      goals,
    },
  };
}

async function followUpGoal(account, tables, goalId, now) {
  const context = followUpContext(account, tables, goalId);
  if (!context) return fail(404, "没有这个目标。");
  return followUpView(account, tables, context.goal, context.tasks, now);
}

const CHECK_HOUR = 3_600_000;

function botBinding(tables, task, list, now) {
  const { live } = pickGrantedAction(tables, task.ownerUserId, task, list, now);
  if (!live || live.risk.nod || live.risk.risk !== "R1" || live.declared.executor !== "runtime"
      || live.grant.decisionMode !== "auto" || live.grant.action !== "work"
      || live.capability.kind !== "bot" || live.capability.environment !== "local" || !live.capability.desktopId
      || live.capability.availability !== "available" || live.declared.availability !== "available"
      || live.grant.subjectRef !== agentFor(tables, task.ownerUserId)?.id
      || matchingGrant(tables.coreGrants, task.ownerUserId, live.capability.id, "work", ownFile(task), now)?.id !== live.grant.id) return null;
  return computeContentDigest({
    taskId: task.id, title: task.title, brief: task.brief, doneWhen: task.doneWhen, criteria: task.criteria ?? null,
    dependencies: task.dependsOnTaskIds ?? [], requirements: task.requiredCapabilities ?? [],
    grant: live.grant.id, bot: live.capability.id, desktop: live.capability.desktopId,
  });
}

function configureBotWork(account, tables, id, input, now) {
  const context = followUpContext(account, tables, id);
  if (!context) return fail(404, "没有这个目标。");
  if (account.surface !== "web" || modelReply(input)) return fail(403, NOT_NOW);
  const { goal, tasks } = context;
  if (input.enabled === false) {
    delete goal.botWork;
  } else {
    if (input.enabled !== true || input.confirm !== true || !goal.progressCheck || goal.status !== "active") return fail(409, NOT_NOW);
    const quotaLimit = input.quotaLimit;
    if (!Number.isSafeInteger(quotaLimit) || quotaLimit < TASK_HOLD || quotaLimit > 3) return fail(400, "请设置 1 至 3 个额度单位的预算。");
    if (goal.botWork && goal.botWork.quotaLimit !== quotaLimit) return fail(409, "请先关闭当前自动推进，再确认新预算。");
    if (!goal.botWork) {
      if (refreshBalance(account.user, now) < TASK_HOLD) return fail(409, "账户额度不足。");
      const list = registryFor(tables, account.user.id, now);
      const bindings = {};
      for (const task of tasks) {
        if (task.status !== "ready" || latestDispatch(tables, task) || hasUnknownSideEffect(tables, task)) continue;
        const key = botBinding(tables, task, list, now);
        if (key) bindings[task.id] = key;
      }
      const count = Object.keys(bindings).length;
      if (!count) return fail(409, "请先为就绪任务授权在线本地 Bot 自动执行。");
      goal.botWork = { id: crypto.randomUUID(), bindings, quotaLimit, billingIds: [], remaining: Math.min(3, count, Math.floor(quotaLimit / TASK_HOLD)), nextAt: now + CHECK_HOUR, expiresAt: now + 24 * CHECK_HOUR };
    }
  }
  return { status: 200, body: { ok: true, goal: decideGoalBody(tables, account, goal, now) } };
}

function stillBound(tables, goal, task, work, now) {
  if (!withinBudget(work) || refreshBalance(tables.usersById.get(goal.ownerUserId), now) < TASK_HOLD
      || goal.botWork !== work || !(work.expiresAt > now) || !goal.progressCheck || goal.status !== "active" || goal.retainUntil
      || !Number.isInteger(work.remaining) || work.remaining < 1 || work.remaining > 3
      || !task || task.status !== "ready" || task.retainUntil || task.ownerUserId !== goal.ownerUserId
      || !work.bindings?.[task.id] || latestDispatch(tables, task) || hasUnknownSideEffect(tables, task)) return false;
  const dep = dependencyStateOf(tables, task);
  if (dep.blocked || dep.unknownSideEffect) return false;
  return botBinding(tables, task, registryFor(tables, goal.ownerUserId, now), now) === work.bindings[task.id];
}

// A persisted pending claim can outlive Runtime's reply. Never reclaim it on a timeout.
export async function tickBotWork(tables, save, clock = Date.now) {
  const now = clock();
  for (const goal of tables.goals.values()) {
    const work = goal?.botWork;
    if (!work || goal.retainUntil || goal.status !== "active" || !goal.progressCheck
        || !Number.isFinite(work.nextAt) || work.nextAt > now || !work.remaining) continue;
    const user = tables.usersById.get(goal.ownerUserId);
    if (!user || user.id !== goal.ownerUserId || user.retainUntil) continue;
    if (!(work.expiresAt > now)) {
      work.remaining = 0;
      work.reason = "自动推进已到期，请重新确认。";
      await save();
      return;
    }
    if (!withinBudget(work) || refreshBalance(user, now) < TASK_HOLD) {
      work.remaining = 0;
      work.reason = "预算无效、已用完或账户额度不足，已停止自动推进。";
      await save();
      return;
    }
    work.nextAt = now + CHECK_HOUR;
    const account = { user, surface: "web" };
    const { tasks } = followUpContext(account, tables, goal.id);
    const { task } = nextDecideableTask(tables, goal);
    const waiting = () => tasks.some((row) => ["running", "verifying", "waiting_approval"].includes(row.status) || hasUnknownSideEffect(tables, row));
    if (waiting() || !stillBound(tables, goal, task, work, now)) {
      work.reason = "等待任务、依赖或原授权的本地 Bot 就绪。";
      await save();
      return;
    }
    const claim = claimOnce(tables, botClaim(task), now);
    if (!claim.claimed) {
      work.reason = "此任务已有派发记录，请人工核对。";
      work.remaining = 0;
      await save();
      return;
    }
    claim.record.pending = true;
    work.reason = "派发结果待核对，不自动重试。";
    try {
      await save();
    } catch (error) {
      work.remaining = 0;
      work.reason = "无法保存派发记录，未启动任务。";
      tables.coreIdempotency.delete(claim.key);
      throw error;
    }
    const valid = () => tables.usersById.get(user.id) === user && !user.retainUntil
      && tables.goals.get(goal.id) === goal
      && !waiting()
      && tables.coreTasks.get(task.id) === task && nextDecideableTask(tables, goal).task === task
      && stillBound(tables, goal, task, work, clock());
    if (valid()) {
      const result = await decideGoalNext(account, tables, goal.id, {}, clock(), { valid, task, scheduleId: work.id });
      const issued = latestDispatch(tables, task);
      if (issued?.scheduled) {
        work.remaining -= 1;
        if (result.status !== 200 || !issued.runtimeAssignmentId) {
          issued.sideEffectStatus = "unknown";
          work.remaining = 0;
        } else {
          claim.record.pending = false;
          work.reason = "已派发一步，等待核验结果。";
        }
        await save();
        return;
      }
    }
    work.reason = "派发条件已变化，已停止自动推进。";
    work.remaining = 0;
    tables.coreIdempotency.delete(claim.key);
    await save();
    return;
  }
}



function progressNotice(previous, kind, taskId, reason) {
  if (kind === "await_evidence" || kind === "done") return {};
  const subject = taskId || "";
  if (previous.progressId && previous.kind === kind && previous.subject === subject && previous.reason === reason) {
    return { kind, subject, progressId: previous.progressId, unread: previous.unread };
  }
  return { kind, subject, progressId: crypto.randomUUID(), unread: true };
}

// A check may be replayed after a crash. Never dispatch or reconcile from this clock.
export function checkDueGoals(tables, now) {
  let changed = 0;
  for (const goal of tables.goals.values()) {
    const check = goal?.progressCheck;
    if (!check || goal.status !== "active" || goal.retainUntil || !Number.isFinite(check.nextAt) || check.nextAt > now) continue;
    const user = tables.usersById.get(goal.ownerUserId);
    if (!user || user.id !== goal.ownerUserId || user.retainUntil) continue;
    try {
      const account = { user };
      const context = followUpContext(account, tables, goal.id);
      if (!context) continue;
      const { attention, decideable } = followUpAttention(tables, account, goal, context.tasks, now);
      const next = deriveFollowUpNext(goal, context.tasks, attention, decideable);
      const reason = next ? next.reason || "请查看目标跟进。" : "有已授权的步骤可推进。";
      goal.progressCheck = {
        checkedAt: now, nextAt: now + CHECK_HOUR, reason,
        ...progressNotice(check, next?.kind ?? "ready", next?.taskId, reason),
      };
    } catch {
      const failures = (check.failures ?? 0) + 1;
      const reason = failures >= 3 ? "连续检查失败，请关闭后重新开启。" : "检查失败，稍后重试。";
      goal.progressCheck = {
        failures, nextAt: failures >= 3 ? null : now + 60_000 * 2 ** (failures - 1), reason,
        ...(failures >= 3 ? progressNotice(check, "check_failed", "", reason) : {}),
      };
    }
    if (++changed >= 50) break;
  }
  return changed;
}

/** POST follow-up/reconcile is the explicit state-reconciliation operation: it reads
 * the live runtime record for each open task and settles stored state against it.
 * The same ownership check, status transitions, evidence acceptance, and audit rules
 * apply as before — a runtime that merely ended never completes a task without
 * accepted evidence, and a step without any runtime record cannot stay running.
 * After reconciling it returns the same read-only follow-up view. */
async function reconcileFollowUpGoal(account, tables, goalId, now) {
  const context = followUpContext(account, tables, goalId);
  if (!context) return fail(404, "没有这个目标。");
  const { goal, tasks } = context;
  if (mutableGoal(goal)) {
    for (const task of tasks) {
      if (task.status !== "running" && task.status !== "verifying") continue;
      const issued = latestDispatch(tables, task);
      if (!issued?.runtimeAssignmentId) continue;
      const live = await readLive(issued);
      if (live) {
        issued.runtimeStatus = live.status;
        issued.evidence = preserveEvidence(live.evidence, issued.evidence) ?? issued.evidence;
        issued.verified = acceptedEvidence(tables, task, live);
        applyOutcome(tables, task, live);
        task.updatedAt = stamp(now);
        if (task.status === "completed" && issued.verified) rememberVerifiedResult(tables, task, issued.evidence, now);
        continue;
      }
      issued.verified = false;
      task.status = "blocked";
      task.updatedAt = stamp(now);
      issued.next = { kind: "blocked", reason: INTERRUPTED, taskId: task.id };
      audit(tables, account, {
        targetRef: `task:${task.id}`,
        capability: issued.capabilityId,
        action: issued.action || "recover",
        resourceScope: issued.resourceScope,
        decision: "blocked",
        correlationId: issued.correlationId || crypto.randomUUID(),
      }, now);
    }
  }
  return followUpView(account, tables, goal, tasks, now);
}

/** Null when `path` is not a dispatch, grant, or capability route. */
function dependencyStateOf(tables, task) {
  const depIds = Array.isArray(task?.dependsOnTaskIds) ? task.dependsOnTaskIds : [];
  const blockingTaskIds = [];
  for (const depId of depIds) {
    const dep = tables.coreTasks?.get(depId);
    if (!dep || dep.retainUntil || dep.ownerUserId !== task.ownerUserId || dep.status !== "completed") {
      blockingTaskIds.push(depId);
    }
  }
  let unknownSideEffect = false;
  for (const row of tables.coreSideEffects?.values?.() ?? []) {
    if (row?.ownerUserId === task.ownerUserId && row?.taskId === task.id && row?.status === "unknown") {
      unknownSideEffect = true;
      break;
    }
  }
  return { blocked: blockingTaskIds.length > 0, blockingTaskIds, unknownSideEffect };
}

function botMatchesOf(account, tables, taskId, now) {
  const id = UUID.test(taskId) ? taskId.toLowerCase() : "";
  const task = id ? tables.coreTasks?.get(id) : null;
  if (!task || task.retainUntil || task.ownerUserId !== account.user.id) return fail(404, "没有这个任务。");
  const capabilities = registryFor(tables, account.user.id, now);
  const grants = [...(tables.coreGrants?.values?.() ?? [])].filter((g) => g?.ownerUserId === account.user.id);
  const dependencyState = dependencyStateOf(tables, task);
  const match = matchTaskBots({ task, capabilities, grants, dependencyState, now });
  for (const candidate of match.candidates) {
    const grant = matchingGrant(tables.coreGrants, account.user.id, candidate.capabilityId, "work", ownFile(task), now);
    if (grant?.decisionMode === "auto") candidate.autoGrantId = grant.id;
  }
  return { status: 200, body: { ok: true, match } };
}

export async function routeOrchestration(method, path, body, account, tables, now = Date.now(), options = {}) {
  if (typeof path !== "string") return null;
  const handled = path === "/api/core-agent/capabilities" || path === "/api/core-agent/inventory" || path === "/api/core-agent/grants"
    || path === "/api/core-agent/decisions" || path === "/api/core-agent/follow-up"
    || /^\/api\/core-agent\/grants\/[^/]+\/revoke$/.test(path)
    || /^\/api\/core-agent\/goals\/[^/]+\/(decide|follow-up|execution-plan|bot-work)$/.test(path)
    || /^\/api\/core-agent\/goals\/[^/]+\/follow-up\/reconcile$/.test(path)
    || /^\/api\/core-agent\/tasks\/[^/]+\/(dispatch|execution|cancel|approve|evidence|desktop-turn|bot-matches)$/.test(path);
  if (!handled) return null;
  ensureMaps(tables);
  if (!account?.user?.id) return fail(401, NETWORK);
  const input = recordOf(body);
  if (method === "GET" && path === "/api/core-agent/capabilities") {
    return { status: 200, body: { ok: true, capabilities: registryFor(tables, account.user.id, now) } };
  }
  if (method === "POST" && path === "/api/core-agent/inventory") {
    const clean = sanitizeInventory(input);
    const userId = account.user.id;
    const prior = tables.coreInventories.get(userId) ?? {};
    if (account.surface === "desktop") {
      const id = account.desktopId;
      if (tables.desktops?.get(id)?.accountId !== userId) return fail(403, DESKTOP_ONLY);
      if (!Array.isArray(input.bots)) return fail(400, NOT_NOW);
      const desktopBots = Object.fromEntries(Object.entries(prior.desktopBots ?? {})
        .filter(([key]) => tables.desktops?.get(key)?.accountId === userId));
      desktopBots[id] = { bots: clean.bots, seenAt: now };
      tables.coreInventories.set(userId, { ...prior, desktopBots });
      return { status: 200, body: { ok: true, desktopId: id, capabilities: registryFor(tables, userId, now) } };
    }
    if (Object.hasOwn(input, "bots")) return fail(403, DESKTOP_ONLY);
    tables.coreInventories.set(userId, {
      ...prior,
      ...(Array.isArray(input.skills) ? { skills: clean.skills } : {}),
      ...(Array.isArray(input.mcp) ? { mcp: clean.mcp } : {}),
    });
    return { status: 200, body: { ok: true, capabilities: registryFor(tables, userId, now) } };
  }
  if (method === "GET" && path === "/api/core-agent/grants") {
    const grants = [...tables.coreGrants.values()].filter((row) => row?.ownerUserId === account.user.id).map(publicGrant);
    return { status: 200, body: { ok: true, grants } };
  }
  if (method === "POST" && path === "/api/core-agent/grants") return grantBody(account, tables, input, now);
  const revoke = path.match(/^\/api\/core-agent\/grants\/([^/]+)\/revoke$/);
  if (method === "POST" && revoke) return revokeGrant(tables, account.user.id, pathId(revoke[1]), now);
  if (method === "GET" && path === "/api/core-agent/decisions") {
    return { status: 200, body: { ok: true, decisions: decisionSamples(tables, account.user.id) } };
  }
  if (method === "GET" && path === "/api/core-agent/follow-up") {
    return accountFollowUp(account, tables, now);
  }
  const botWork = path.match(/^\/api\/core-agent\/goals\/([^/]+)\/bot-work$/);
  if (method === "POST" && botWork) return configureBotWork(account, tables, pathId(botWork[1]), input, now);
  const decide = path.match(/^\/api\/core-agent\/goals\/([^/]+)\/decide$/);
  if (method === "POST" && decide) return decideGoalNext(account, tables, pathId(decide[1]), input, now);
  const followUpReconcile = path.match(/^\/api\/core-agent\/goals\/([^/]+)\/follow-up\/reconcile$/);
  if (method === "POST" && followUpReconcile) return reconcileFollowUpGoal(account, tables, pathId(followUpReconcile[1]), now);
  const execPlan = path.match(/^\/api\/core-agent\/goals\/([^/]+)\/execution-plan$/);
  if (method === "GET" && execPlan) {
    const goalId = UUID.test(pathId(execPlan[1])) ? pathId(execPlan[1]).toLowerCase() : "";
    const goal = goalId ? tables.goals?.get(goalId) : null;
    if (!goal || goal.retainUntil || goal.ownerUserId !== account.user.id) return fail(404, "没有这个目标。");
    const tasks = [...(tables.coreTasks?.values?.() ?? [])].filter((t) => t && !t.retainUntil && t.goalId === goal.id && t.ownerUserId === account.user.id);
    const unknownIds = new Set();
    for (const row of tables.coreSideEffects?.values?.() ?? []) {
      if (row?.ownerUserId === account.user.id && row?.status === "unknown" && row?.taskId) unknownIds.add(row.taskId);
    }
    return { status: 200, body: { ok: true, goalId: goal.id, plan: buildExecutionPlan(tasks, { unknownSideEffectTaskIds: unknownIds, active: goal.status === "active" }) } };
  }
  const followUp = path.match(/^\/api\/core-agent\/goals\/([^/]+)\/follow-up$/);
  if (method === "GET" && followUp) return followUpGoal(account, tables, pathId(followUp[1]), now);
  const taskRoute = path.match(/^\/api\/core-agent\/tasks\/([^/]+)\/(dispatch|execution|cancel|approve|evidence|desktop-turn|bot-matches)$/);
  if (!taskRoute) return fail(404, NETWORK);
  const taskId = pathId(taskRoute[1]);
  const leaf = taskRoute[2];
  if (method === "GET" && leaf === "bot-matches") return botMatchesOf(account, tables, taskId, now);
  if (method === "GET" && leaf === "execution") return executionOf(account, tables, taskId);
  if (method === "POST" && leaf === "dispatch") return dispatchTask(account, tables, taskId, input, now);
  if (method === "POST" && leaf === "cancel") return cancelTask(account, tables, taskId, now);
  if (method === "POST" && leaf === "approve") return approveTask(account, tables, taskId, input, now, options);
  if (method === "POST" && leaf === "evidence") return reportEvidence(account, tables, taskId, input, now);
  if (method === "POST" && leaf === "desktop-turn") return noteDesktopTurn(account, tables, taskId, input, now);
  return fail(404, NETWORK);
}

export function forgetOrchestration(tables, userId, deletedAt = Date.now()) {
  if (!tables || !userId) return;
  retainAccountAudit(tables, userId, deletedAt);
  retainOwned(tables, userId, deletedAt, ["coreDispatches"]);
  for (const name of ["coreGrants", "coreHolds", "coreEffects"]) {
    const table = tables[name];
    if (!table) continue;
    for (const [key, row] of table.entries()) if (row?.ownerUserId === userId) table.delete(key);
  }
  tables.coreInventories?.delete(userId);
}
