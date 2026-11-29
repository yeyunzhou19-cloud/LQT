/** Keeps a deleted account's audit, task history, and backup for seven days.
 * Live reads skip a row that has `retainUntil`. A later purge removes it. */

import { AUDIT_RETENTION_MS, retainAccountAudit } from "./authorization.mjs";

const SECRET_KEY = /token|secret|password|authorization|bearer|api[-_]?key|cookie|session/i;
const SECRET_VALUE = /(?:\b(?:bearer|token|secret|password|api[_-]?key)\b\s*[:=]\s*\S{4,}|\bbearer\s+[a-z0-9._~+/-]{12,}|sk-[a-z0-9]{8,})/i;
const OPAQUE = /^[A-Za-z0-9_-]{43,}$/;

const HISTORY = {
  coreAgents: ["id", "ownerUserId", "displayName", "status", "createdAt", "updatedAt"],
  goals: ["id", "coreAgentId", "ownerUserId", "title", "description", "successCriteria", "status", "priority", "dueAt", "createdAt", "updatedAt"],
  milestones: ["id", "goalId", "ownerUserId", "title", "status", "order", "createdAt", "updatedAt"],
  coreTasks: ["id", "goalId", "ownerUserId", "parentTaskId", "title", "brief", "doneWhen", "status", "createdAt", "updatedAt"],
  coreDispatches: ["id", "taskId", "ownerUserId", "capabilityId", "action", "resourceScope", "runtimeAssignmentId", "location", "issuedBy", "verified", "runtimeStatus", "createdAt", "correlationId"],
};

const PURGE_TABLES = [...Object.keys(HISTORY), "coreAudit", "coreBackups"];

export function isRetained(row) {
  return Boolean(row && typeof row.retainUntil === "string" && row.retainUntil);
}

function windowFor(deletedAt) {
  const start = Number(deletedAt);
  const base = Number.isFinite(start) ? start : Date.now();
  return { at: new Date(base).toISOString(), until: new Date(base + AUDIT_RETENTION_MS).toISOString() };
}

function plainValue(value) {
  if (typeof value === "string") {
    if (!value || SECRET_VALUE.test(value) || OPAQUE.test(value.trim())) return undefined;
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  return undefined;
}

function copyRows(table, userId, fields) {
  const out = [];
  if (!table || typeof table.values !== "function") return out;
  for (const row of table.values()) {
    if (!row || row.ownerUserId !== userId) continue;
    const copy = {};
    for (const key of fields) {
      if (SECRET_KEY.test(key) || !Object.hasOwn(row, key)) continue;
      const value = plainValue(row[key]);
      if (value !== undefined) copy[key] = value;
    }
    if (copy.id) out.push(copy);
  }
  return out;
}

function refreshBackup(tables, userId, deletedAt) {
  if (!tables.coreBackups) tables.coreBackups = new Map();
  const { at, until } = windowFor(deletedAt);
  let backup = null;
  for (const row of tables.coreBackups.values()) {
    if (row?.ownerUserId === userId && row.kind === "account-history") {
      backup = row;
      break;
    }
  }
  if (!backup) {
    backup = {
      id: crypto.randomUUID(),
      ownerUserId: userId,
      kind: "account-history",
      createdAt: at,
    };
    tables.coreBackups.set(backup.id, backup);
  }
  backup.retainUntil = until;
  for (const [name, fields] of Object.entries(HISTORY)) backup[name] = copyRows(tables[name], userId, fields);
  return backup;
}

/** Marks this account's history and refreshes the backup copy. Other accounts are left alone. */
export function retainOwned(tables, userId, deletedAt, names) {
  if (!tables || !userId) return;
  const { at, until } = windowFor(deletedAt);
  for (const name of names) {
    const table = tables[name];
    if (!table || typeof table.values !== "function") continue;
    for (const row of table.values()) {
      if (!row || row.ownerUserId !== userId || row.retainUntil) continue;
      row.retainUntil = until;
      row.deletedAt = at;
    }
  }
  refreshBackup(tables, userId, deletedAt);
}

export function retainAccountHistory(tables, userId, deletedAt = Date.now()) {
  retainAccountAudit(tables, userId, deletedAt);
  retainOwned(tables, userId, deletedAt, ["coreAgents", "goals", "milestones", "coreTasks", "coreDispatches"]);
}

export function purgeRetained(tables, now = Date.now()) {
  if (!tables) return;
  const instant = Number(now);
  if (!Number.isFinite(instant)) return;
  for (const name of PURGE_TABLES) {
    const table = tables[name];
    if (!table || typeof table.entries !== "function") continue;
    for (const [key, row] of [...table.entries()]) {
      if (!isRetained(row)) continue;
      const at = Date.parse(row.retainUntil);
      if (Number.isFinite(at) && at <= instant) table.delete(key);
    }
  }
}
