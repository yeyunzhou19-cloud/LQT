/** Versioned package of one account's core agent.
 * schemaVersion 1 is the identity, the goals and their milestones, and the task
 * history: the tasks the account sees, plus the dispatch rows that belong to them.
 * A credential-shaped dispatch value is omitted. Memories, payment credentials,
 * engine keys, and mail settings are not read. */

import { isRetained } from "./retention.mjs";

export const CORE_EXPORT_SCHEMA_VERSION = 1;
export const CORE_EXPORT_FORMAT = "core-agent";
export const CORE_EXPORT_FILENAME = "lingqitu-core-agent.json";

const SECRET_KEY = /token|secret|password|authorization|bearer|api[-_]?key|cookie|session/i;
const SECRET_VALUE = /(?:\b(?:bearer|token|secret|password|api[_-]?key)\b\s*[:=]\s*\S{4,}|\bbearer\s+[a-z0-9._~+/-]{12,}|sk-[a-z0-9]{8,})/i;
const OPAQUE = /^[A-Za-z0-9_-]{43,}$/;

const GOAL_FIELDS = ["id", "coreAgentId", "title", "description", "successCriteria", "status", "priority", "dueAt", "sourceConversationId", "createdAt", "updatedAt"];
const MILESTONE_FIELDS = ["id", "goalId", "title", "status", "order", "createdAt", "updatedAt"];
const TASK_FIELDS = ["id", "goalId", "parentTaskId", "title", "brief", "doneWhen", "status", "assigneeRef", "runtimeAssignmentId", "createdAt", "updatedAt"];
const EXECUTION_FIELDS = ["runtimeAssignmentId", "location", "verified", "status"];
const DISPATCH_FIELDS = ["id", "taskId", "capabilityId", "action", "resourceScope", "runtimeAssignmentId", "location", "issuedBy", "verified", "runtimeStatus", "createdAt", "correlationId"];

function stamp(now) {
  const instant = typeof now === "number" ? now : Date.now();
  return new Date(instant).toISOString();
}

function primitive(value) {
  if (typeof value === "string" || typeof value === "boolean" || value === null) return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return undefined;
}

function copyFields(row, fields) {
  const copy = {};
  if (!row || typeof row !== "object") return copy;
  for (const key of fields) {
    if (!Object.hasOwn(row, key)) continue;
    const value = primitive(row[key]);
    if (value !== undefined) copy[key] = value;
  }
  return copy;
}

/** Dispatch identifiers stay. A credential-shaped value does not. */
function dispatchValue(key, value) {
  if (SECRET_KEY.test(key)) return undefined;
  const plain = primitive(value);
  if (typeof plain !== "string") return plain;
  if (!plain || SECRET_VALUE.test(plain) || OPAQUE.test(plain.trim())) return undefined;
  return plain;
}

function dispatchView(row) {
  const copy = {};
  for (const key of DISPATCH_FIELDS) {
    if (!Object.hasOwn(row, key)) continue;
    const value = dispatchValue(key, row[key]);
    if (value !== undefined) copy[key] = value;
  }
  if (typeof copy.id !== "string" || !copy.id || typeof copy.taskId !== "string" || !copy.taskId) return null;
  return copy;
}

function taskView(task) {
  const copy = copyFields(task, TASK_FIELDS);
  const execution = copyFields(task?.execution, EXECUTION_FIELDS);
  if (Object.keys(execution).length > 0) copy.execution = execution;
  return copy;
}

function goalView(goal) {
  const copy = copyFields(goal, GOAL_FIELDS);
  const milestones = Array.isArray(goal?.milestones) ? goal.milestones.map((row) => copyFields(row, MILESTONE_FIELDS)) : [];
  const tasks = Array.isArray(goal?.tasks) ? goal.tasks.map(taskView) : [];
  copy.milestones = milestones;
  copy.tasks = tasks;
  return copy;
}

function identityOf(agent) {
  if (!agent || typeof agent.id !== "string" || !agent.id) return null;
  return {
    id: agent.id,
    ownerUserId: typeof agent.ownerUserId === "string" ? agent.ownerUserId : "",
    displayName: typeof agent.displayName === "string" ? agent.displayName : "",
    status: typeof agent.status === "string" ? agent.status : "",
    createdAt: typeof agent.createdAt === "string" ? agent.createdAt : "",
    updatedAt: typeof agent.updatedAt === "string" ? agent.updatedAt : "",
  };
}

function dispatchHistory(tables, userId, taskIds) {
  const table = tables?.coreDispatches;
  if (!table || typeof table.values !== "function") return [];
  const rows = [];
  for (const row of table.values()) {
    if (!row || isRetained(row) || row.ownerUserId !== userId || !taskIds.has(row.taskId)) continue;
    const view = dispatchView(row);
    if (view) rows.push(view);
  }
  rows.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
  return rows;
}

/** `agent` is the account's visible core-agent tree, or null when it has none. */
export function coreAgentExport(agent, tables, userId, now) {
  const goals = agent && Array.isArray(agent.goals) ? agent.goals.map(goalView) : [];
  const tasks = [];
  for (const goal of goals) {
    for (const task of goal.tasks) if (task.id) tasks.push(task);
  }
  const taskIds = new Set(tasks.map((task) => task.id));
  return {
    schemaVersion: CORE_EXPORT_SCHEMA_VERSION,
    format: CORE_EXPORT_FORMAT,
    exportedAt: stamp(now),
    identity: identityOf(agent),
    goals,
    taskHistory: {
      tasks,
      dispatches: dispatchHistory(tables, userId, taskIds),
    },
  };
}
