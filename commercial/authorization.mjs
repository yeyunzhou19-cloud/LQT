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
  const risk = actionRisk(input.action);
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
  const capability = copyText(input.capability, 80);
  const action = copyText(input.action, 40);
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

export function retainAccountAudit(tables, userId, deletedAt) {
  const table = tables?.coreAudit;
  if (!table || typeof table.values !== "function") return;
  const until = new Date(Number(deletedAt) + AUDIT_RETENTION_MS).toISOString();
  for (const row of table.values()) {
    if (row?.ownerUserId === userId) row.retainUntil = until;
  }
}
