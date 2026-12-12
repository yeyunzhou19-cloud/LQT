/** Policy in front of the existing approval mode, broker, and nod.
 * This module does not allow a tool by itself. Spend, outbound, and delete
 * still go through decideNod, and full access is not an input to that nod.
 * A handoff uses the caller's tighten function, which must call assignmentLevel
 * and approvalModeWidens and must not return a wider level. */

import { decideNod } from "./nod.mjs";

export const AUDIT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

const NOD_ACTIONS = {
  spend: "spend",
  pay: "spend",
  outbound: "outbound",
  send: "outbound",
  publish: "outbound",
  delete: "delete",
  remove: "delete",
};
const BLOCKED = new Set(["account-security", "change-password", "change-email", "revoke-session"]);
const MODES = new Set(["ask", "edits", "auto", "full"]);
const SECRET_KEY = /token|secret|password|authorization|bearer|api[-_]?key|cookie|session/i;

export function actionRisk(action) {
  if (BLOCKED.has(action)) return { risk: "R3", nod: null, executable: false };
  if (NOD_ACTIONS[action]) {
    const nod = NOD_ACTIONS[action];
    return { risk: nod === "outbound" ? "R2" : "R3", nod, executable: true };
  }
  if (action === "read" || action === "consult" || action === "converse" || action === "status") {
    return { risk: "R0", nod: null, executable: true };
  }
  if (action === "work" || action === "draft" || action === "write" || action === "run") {
    return { risk: "R1", nod: null, executable: true };
  }
  return { risk: "R1", nod: null, executable: false };
}

function scopeAllows(input) {
  const scope = typeof input.resourceScope === "string" ? input.resourceScope : "";
  if (!scope || scope.length > 200 || scope.includes("..") || scope.startsWith("/") || scope.includes("\\") || scope.includes("\0")) return false;
  const owner = input.ownerUserId;
  if (typeof owner === "string" && owner && scope.startsWith(`user:${owner}`)) return true;
  return scope.startsWith("tasks/") || scope.startsWith("connections/");
}

function grantLive(grant, now) {
  if (!grant || grant.revokedAt) return false;
  if (grant.expiresAt && Date.parse(grant.expiresAt) <= now) return false;
  return true;
}

function refused(reason, approvalMode) {
  return { allowed: false, path: "refuse", approvalMode, nod: null, executed: false, reason };
}

/** `tighten` returns `{ level }` no wider than the parent. The policy never performs the action. */
export function evaluatePolicy(input, tighten) {
  const given = input.risk;
  const risk = given && (given.executable === true || given.executable === false) ? given : actionRisk(input.action);
  const parent = MODES.has(input.parentLevel) ? input.parentLevel : "full";
  const requested = MODES.has(input.requestedLevel) ? input.requestedLevel : parent;
  const tightened = tighten({ parent, requested, driverKind: input.driverKind });
  const level = MODES.has(tightened?.level) ? tightened.level : "ask";
  if (input.requestedLevel === "custom" || input.parentLevel === "custom" || tightened?.refused === true) {
    return refused("完全自定义的权限不能交给另一个执行者。", "ask");
  }
  if (!risk.executable) return refused("这一步不能由助理执行。", level);
  if (!scopeAllows(input)) return refused("超出了授权范围。", level);
  if (risk.nod) {
    const decision = decideNod(risk.nod, input.confirm);
    if (!decision.granted) {
      return { allowed: false, path: "nod", approvalMode: level, nod: decision, executed: false, reason: decision.message };
    }
    return { allowed: true, path: "nod", approvalMode: level, nod: decision, executed: false, reason: "" };
  }
  if (risk.risk === "R1") {
    if (!grantLive(input.grant, input.now)) {
      return { allowed: false, path: "approval-mode", approvalMode: "ask", nod: null, executed: false, reason: "这一步还没有授权。" };
    }
    const grantedMode = MODES.has(input.grant.decisionMode) ? input.grant.decisionMode : "ask";
    const granted = tighten({ parent: level, requested: grantedMode, driverKind: input.driverKind });
    const next = MODES.has(granted?.level) ? granted.level : "ask";
    return { allowed: true, path: "approval-mode", approvalMode: next, nod: null, executed: false, reason: "" };
  }
  return { allowed: true, path: "scope", approvalMode: level, nod: null, executed: false, reason: "" };
}

/** True when a matching grant was revoked and no newer live grant replaced it. */
export function grantRevoked(table, userId, capability, action, resourceScope, now) {
  if (matchingGrant(table, userId, capability, action, resourceScope, now)) return false;
  if (!table || typeof table.values !== "function") return false;
  for (const row of table.values()) {
    if (!row || row.ownerUserId !== userId || row.capability !== capability || row.action !== action) continue;
    if (row.resourceScope !== resourceScope || !row.revokedAt) continue;
    return true;
  }
  return false;
}

export function matchingGrant(table, userId, capability, action, resourceScope, now) {
  if (!table || typeof table.values !== "function") return null;
  let found = null;
  for (const row of table.values()) {
    if (!row || row.ownerUserId !== userId || row.capability !== capability || row.action !== action) continue;
    if (row.resourceScope !== resourceScope) continue;
    if (!grantLive(row, now)) continue;
    if (!found || String(row.createdAt) > String(found.createdAt)) found = row;
  }
  return found;
}

function copyText(value, max) {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (!text || text.length > max || SECRET_KEY.test(text)) return "";
  return text;
}

export function createGrant(tables, userId, input, now) {
  const capability = copyText(input.capability, 96);
  const action = copyText(input.action, 80);
  const resourceScope = copyText(input.resourceScope, 200);
  const subjectRef = copyText(input.subjectRef, 80);
  if (!capability || !action || !resourceScope || !subjectRef) return { status: 400, body: { ok: false, message: "授权范围不对。" } };
  if (!MODES.has(input.decisionMode)) return { status: 400, body: { ok: false, message: "授权方式不对。" } };
  if (input.resourceScope.includes("..") || String(input.resourceScope).startsWith("/")) {
    return { status: 400, body: { ok: false, message: "授权范围不对。" } };
  }
  let expiresAt = null;
  if (input.expiresAt !== undefined && input.expiresAt !== null && input.expiresAt !== "") {
    if (typeof input.expiresAt !== "string" || Number.isNaN(Date.parse(input.expiresAt))) {
      return { status: 400, body: { ok: false, message: "到期时间不对。" } };
    }
    expiresAt = new Date(input.expiresAt).toISOString();
    if (Date.parse(expiresAt) <= now) return { status: 400, body: { ok: false, message: "到期时间不对。" } };
  }
  const row = {
    id: crypto.randomUUID(),
    ownerUserId: userId,
    subjectRef,
    capability,
    action,
    resourceScope,
    decisionMode: input.decisionMode,
    expiresAt,
    revokedAt: null,
    createdAt: new Date(now).toISOString(),
  };
  tables.coreGrants.set(row.id, row);
  return { status: 200, body: { ok: true, grant: publicGrant(row) } };
}

export function revokeGrant(tables, userId, grantId, now) {
  const row = tables.coreGrants?.get(grantId);
  if (!row || row.ownerUserId !== userId) return { status: 404, body: { ok: false, message: "没有这项授权。" } };
  if (!row.revokedAt) row.revokedAt = new Date(now).toISOString();
  return { status: 200, body: { ok: true, grant: publicGrant(row) } };
}

const STEP_KINDS = new Set(["await_evidence", "confirm", "approval", "authorize", "dispatch", "blocked", "done"]);

/** The next step a client can show. Counts and secrets are not part of it. */
export function publicStep(step) {
  if (!step || typeof step !== "object") return null;
  if (!STEP_KINDS.has(step.kind)) return null;
  const view = { kind: step.kind };
  if (typeof step.reason === "string") {
    const reason = step.reason.trim();
    if (reason && reason.length <= 200 && !SECRET_KEY.test(reason)) view.reason = reason;
  }
  if (typeof step.taskId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(step.taskId)) {
    view.taskId = step.taskId.toLowerCase();
  }
  if (typeof step.capability === "string") {
    const capability = step.capability.trim();
    if (capability && capability.length <= 96 && !SECRET_KEY.test(capability)) view.capability = capability;
  }
  if (typeof step.action === "string") {
    const action = step.action.trim();
    if (action && action.length <= 80 && !SECRET_KEY.test(action)) view.action = action;
  }
  if (typeof step.resourceScope === "string" && step.resourceScope.startsWith("tasks/") && !step.resourceScope.includes("..") && step.resourceScope.length <= 200) {
    view.resourceScope = step.resourceScope;
  }
  return view;
}

export function publicGrant(row) {
  if (!row) return null;
  return {
    id: row.id,
    subjectRef: row.subjectRef,
    capability: row.capability,
    action: row.action,
    resourceScope: row.resourceScope,
    decisionMode: row.decisionMode,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

export function writeAudit(tables, event) {
  const row = {
    id: event.id,
    ownerUserId: event.ownerUserId,
    actorRef: event.actorRef,
    targetRef: event.targetRef,
    capability: event.capability,
    action: event.action,
    resourceScope: event.resourceScope,
    decision: event.decision,
    timestamp: event.timestamp,
    correlationId: event.correlationId,
  };
  if (event.notifyKind) row.notify = { channel: "email", delivered: false, kind: event.notifyKind };
  for (const key of Object.keys(row)) {
    if (SECRET_KEY.test(key)) delete row[key];
  }
  tables.coreAudit.set(row.id, row);
  return row;
}

const TURN_RECORD = new Set(["dispatched", "turn_opened", "turn_failed"]);

/** Dispatch, a desktop turn opening, and a desktop turn failing. Acceptance is not one of these. */
export function taskTurnRecords(tables, taskId) {
  const target = `task:${taskId}`;
  const rows = [];
  for (const row of tables?.coreAudit?.values?.() ?? []) {
    if (!row || row.retainUntil || row.targetRef !== target || !TURN_RECORD.has(row.decision)) continue;
    rows.push({ kind: row.decision, at: row.timestamp });
  }
  rows.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return rows;
}

function clipText(value, max) {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (!text || text.length > max) return "";
  return text;
}

function activityFiles(value) {
  if (!Array.isArray(value)) return [];
  const files = [];
  for (const item of value) {
    const text = clipText(item, 200);
    if (!text || text.startsWith("/") || text.includes("..") || text.includes("\\") || text.includes("\0")) continue;
    if (SECRET_KEY.test(text)) continue;
    files.push(text);
    if (files.length >= 20) break;
  }
  return files;
}

function activityEvidence(value) {
  if (!value || typeof value !== "object") return null;
  const summary = value.summary === "read" || value.summary === "delete" ? value.summary : "";
  const evidence = {
    okToolCalls: Number(value.okToolCalls) || 0,
    commands: Number(value.commands) || 0,
    filesChanged: activityFiles(value.filesChanged),
  };
  if (!evidence.okToolCalls && !evidence.commands && !evidence.filesChanged.length && !summary) return null;
  if (summary) evidence.summary = summary;
  return evidence;
}

function activityActor(ref) {
  if (typeof ref === "string" && ref.startsWith("desktop:")) return "桌面";
  if (typeof ref === "string" && ref.startsWith("user:")) return "网页";
  return "账号";
}

function activityNotify(row) {
  const notify = row?.notify;
  if (!notify || notify.channel !== "email") return null;
  const kind = notify.kind === "completed" || notify.kind === "failed" || notify.kind === "needs_approval" ? notify.kind : "";
  if (!kind) return null;
  return { channel: "email", delivered: notify.delivered === true, kind };
}

/** Read-only execution, approval, and mail-delivery rows for one account.
 * `only` limits the timeline to a set of target refs, such as one goal and its tasks. */
export function listAccountActivity(tables, userId, only = null) {
  if (!userId || !tables) return [];
  const dispatches = [];
  for (const row of tables.coreDispatches?.values?.() ?? []) {
    if (row && row.ownerUserId === userId && !row.retainUntil) dispatches.push(row);
  }
  const byCorrelation = new Map();
  for (const row of dispatches) if (row.correlationId) byCorrelation.set(row.correlationId, row);
  const seen = new Set();
  const events = [];
  for (const row of tables.coreAudit?.values?.() ?? []) {
    if (!row || row.ownerUserId !== userId || row.retainUntil) continue;
    const targetRef = clipText(row.targetRef, 80);
    if (only && !only.has(targetRef)) continue;
    const dispatch = row.correlationId ? byCorrelation.get(row.correlationId) : null;
    if (dispatch) seen.add(dispatch.id);
    events.push({
      id: row.id,
      at: row.timestamp,
      actor: activityActor(row.actorRef),
      targetRef,
      capability: clipText(row.capability, 80),
      action: clipText(row.action, 40),
      decision: clipText(row.decision, 40),
      verified: dispatch ? dispatch.verified === true : null,
      evidence: dispatch ? activityEvidence(dispatch.evidence) : null,
      notify: activityNotify(row),
    });
  }
  for (const row of dispatches) {
    if (seen.has(row.id)) continue;
    const targetRef = clipText(`task:${row.taskId}`, 80);
    if (only && !only.has(targetRef)) continue;
    events.push({
      id: row.id,
      at: row.createdAt,
      actor: "账号",
      targetRef,
      capability: clipText(row.capabilityId, 80),
      action: clipText(row.action, 40),
      decision: clipText(row.runtimeStatus, 40),
      verified: row.verified === true,
      evidence: activityEvidence(row.evidence),
      notify: null,
    });
  }
  events.sort((a, b) => String(b.at).localeCompare(String(a.at)) || String(a.id).localeCompare(String(b.id)));
  return events.slice(0, 100);
}

const DECIDE_CATEGORY = {
  allowed: "allowed",
  refused: "refused",
  revoked: "revoked",
  needs_approval: "stopped",
  blocked: "stopped",
};

/** Autonomous-decision audit samples for one account. No secrets and no conversation text. */
export function decisionSamples(tables, userId) {
  if (!userId || !tables) return [];
  const rows = [];
  for (const row of tables.coreAudit?.values?.() ?? []) {
    if (!row || row.ownerUserId !== userId || row.retainUntil) continue;
    if (typeof row.actorRef !== "string" || !row.actorRef.startsWith("core-agent:")) continue;
    const category = DECIDE_CATEGORY[row.decision];
    if (!category) continue;
    rows.push({
      id: row.id,
      at: clipText(row.timestamp, 40),
      category,
      decision: clipText(row.decision, 40),
      targetRef: clipText(row.targetRef, 80),
      capability: clipText(row.capability, 80),
      action: clipText(row.action, 40),
      resourceScope: clipText(row.resourceScope, 200),
    });
  }
  rows.sort((a, b) => String(b.at).localeCompare(String(a.at)) || String(a.id).localeCompare(String(b.id)));
  return rows.slice(0, 100);
}

export function retainAccountAudit(tables, userId, deletedAt) {
  const table = tables?.coreAudit;
  if (!table || typeof table.values !== "function") return;
  const until = new Date(Number(deletedAt) + AUDIT_RETENTION_MS).toISOString();
  for (const row of table.values()) {
    if (row?.ownerUserId === userId) row.retainUntil = until;
  }
}
