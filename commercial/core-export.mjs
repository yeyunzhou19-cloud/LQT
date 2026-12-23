/** Versioned package of one account's core agent.
 * schemaVersion 2 is the identity, the goals and their milestones, the task
 * history, and that account's memories. It additively carries task criteria,
 * acceptance state, and cleaned execution evidence so older readers can ignore
 * those fields. A credential-shaped dispatch value is omitted. A secret-shaped
 * memory is omitted. Payment credentials, engine keys, and mail settings are not read.
 * `redaction` and `evidencePolicy` say how those values are handled. */

import { memoriesForExport } from "./memory.mjs";
import { isRetained } from "./retention.mjs";
import { cleanCommandResults, cleanRelativePaths, serverObservations, storedCriteria } from "./task-criteria.mjs";

export const CORE_EXPORT_SCHEMA_VERSION = 2;
export const CORE_EXPORT_FORMAT = "core-agent";
export const CORE_EXPORT_FILENAME = "lingqitu-core-agent.json";
export const CORE_EXPORT_REDACTION = "密码、密钥、令牌和凭证不会写入这个文件。记忆内容里出现这类文本时，保存会被拒绝；导出再遇到时会整条去掉。过期、已停用和不再当作事实的记忆会标明状态。";
export const CORE_EXPORT_EVIDENCE_POLICY = "任务条件和派发的条件快照会导出；命令证据只导出已清洗的 command、exitCode、stdout；桌面观察只导出服务器已规范化的工具行和相对路径；模型文本、事件正文和凭证不导出。完整本地备份仍保留服务器中的原始结构化记录。";

const SECRET_KEY = /token|secret|password|authorization|bearer|api[-_]?key|cookie|session/i;
const SECRET_VALUE = /(?:\b(?:bearer|token|secret|password|api[_-]?key)\b\s*[:=]\s*\S{4,}|\bbearer\s+[a-z0-9._~+/-]{12,}|sk-[a-z0-9]{8,})/i;
const OPAQUE = /^[A-Za-z0-9_-]{43,}$/;

const GOAL_FIELDS = ["id", "coreAgentId", "title", "description", "successCriteria", "status", "priority", "dueAt", "sourceConversationId", "createdAt", "updatedAt"];
const MILESTONE_FIELDS = ["id", "goalId", "title", "status", "order", "createdAt", "updatedAt"];
const TASK_FIELDS = ["id", "goalId", "parentTaskId", "title", "brief", "doneWhen", "status", "assigneeRef", "runtimeAssignmentId", "createdAt", "updatedAt"];
const EXECUTION_FIELDS = ["runtimeAssignmentId", "location", "verified", "status"];
const DISPATCH_FIELDS = ["id", "taskId", "capabilityId", "action", "resourceScope", "runtimeAssignmentId", "location", "issuedBy", "verified", "runtimeStatus", "createdAt", "correlationId"];
const MEMORY_FIELDS = ["id", "ownerUserId", "type", "content", "sourceType", "sourceRef", "confidence", "status", "scope", "scopeRef", "validUntil", "notice", "createdAt", "updatedAt"];
const HISTORY_FIELDS = ["content", "sourceType", "sourceRef", "confidence", "status", "at"];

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

/** Structured values are copied only after credential-shaped keys and values are removed. */
function cleanExportValue(value, key = "", depth = 0) {
  if (depth > 8 || SECRET_KEY.test(key)) return undefined;
  if (typeof value === "string") {
    if (!value || value.length > 4000 || SECRET_VALUE.test(value) || OPAQUE.test(value.trim())) return undefined;
    return value;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) {
    if (value.length > 100) return undefined;
    const copy = [];
    for (const item of value) {
      const cleaned = cleanExportValue(item, "", depth + 1);
      if (cleaned !== undefined) copy.push(cleaned);
    }
    return copy;
  }
  if (!value || typeof value !== "object") return undefined;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return undefined;
  const copy = {};
  for (const [name, item] of Object.entries(value)) {
    const cleaned = cleanExportValue(item, name, depth + 1);
    if (cleaned !== undefined) copy[name] = cleaned;
  }
  return copy;
}

function exportCriteria(value) {
  const criteria = storedCriteria(value);
  if (!criteria) return null;
  const copy = cleanExportValue(criteria);
  if (!copy || copy.schemaVersion !== 1 || !Number.isInteger(copy.revision) || !Array.isArray(copy.criteria) || !copy.criteria.length) return null;
  return copy;
}

function exportEvidence(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const copy = {};
  for (const key of ["toolCalls", "okToolCalls", "commands"]) {
    if (Number.isInteger(value[key]) && value[key] >= 0 && value[key] <= 10000) copy[key] = value[key];
  }
  const files = cleanRelativePaths(value.filesChanged);
  if (files.length) copy.filesChanged = files;
  const commandResults = cleanCommandResults(value.commandResults);
  if (commandResults.length) copy.commandResults = commandResults;
  const observations = serverObservations(value.observations)
    .map((item) => cleanExportValue(item))
    .filter((item) => item && Array.isArray(item.tools) && Array.isArray(item.filesChanged));
  if (observations.length) copy.observations = observations;
  return Object.keys(copy).length ? copy : null;
}

function exportAcceptance(value) {
  const copy = cleanExportValue(value);
  if (!copy || typeof copy.outcome !== "string" || !copy.outcome) return null;
  return copy;
}

function exportStateSemantics(value) {
  const copy = cleanExportValue(value);
  if (!copy || typeof copy.task?.status !== "string" || typeof copy.runtime?.status !== "string" || typeof copy.acceptance?.outcome !== "string" || typeof copy.completion?.basis !== "string") return null;
  return copy;
}

function dispatchView(row) {
  const copy = {};
  for (const key of DISPATCH_FIELDS) {
    if (!Object.hasOwn(row, key)) continue;
    const value = dispatchValue(key, row[key]);
    if (value !== undefined) copy[key] = value;
  }
  const criteria = exportCriteria(row.criteriaSnapshot);
  if (criteria) copy.criteriaSnapshot = criteria;
  const evidence = exportEvidence(row.evidence);
  if (evidence) copy.evidence = evidence;
  if (typeof copy.id !== "string" || !copy.id || typeof copy.taskId !== "string" || !copy.taskId) return null;
  return copy;
}

function cleanStringList(values) {
  if (!Array.isArray(values)) return [];
  const out = [];
  for (const item of values) {
    if (typeof item !== "string") continue;
    const text = item.trim();
    if (!text || SECRET_VALUE.test(text) || OPAQUE.test(text)) continue;
    out.push(text);
  }
  return out;
}

function taskView(task) {
  const copy = copyFields(task, TASK_FIELDS);
  if (typeof task?.milestoneId === "string" && task.milestoneId.trim() && !SECRET_VALUE.test(task.milestoneId) && !OPAQUE.test(task.milestoneId.trim())) {
    copy.milestoneId = task.milestoneId.trim();
  }
  const requiredCapabilities = cleanStringList(task?.requiredCapabilities);
  if (requiredCapabilities.length) copy.requiredCapabilities = requiredCapabilities;
  const dependsOnTaskIds = cleanStringList(task?.dependsOnTaskIds);
  if (dependsOnTaskIds.length) copy.dependsOnTaskIds = dependsOnTaskIds;
  if (typeof task?.planningRationale === "string") {
    const rationale = task.planningRationale.trim();
    if (rationale && !SECRET_VALUE.test(rationale) && !OPAQUE.test(rationale)) copy.planningRationale = rationale;
  }
  const criteria = exportCriteria(task?.criteria);
  if (criteria) copy.criteria = criteria;
  if (Number.isInteger(task?.criteriaWatermark) && task.criteriaWatermark > 0) copy.criteriaWatermark = task.criteriaWatermark;
  const acceptance = exportAcceptance(task?.acceptance);
  if (acceptance) copy.acceptance = acceptance;
  const semantics = exportStateSemantics(task?.stateSemantics);
  if (semantics) copy.stateSemantics = semantics;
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

function secretString(value) {
  return typeof value === "string" && (SECRET_VALUE.test(value) || OPAQUE.test(value.trim()));
}

function historyExport(entries) {
  if (!Array.isArray(entries)) return [];
  const rows = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    if (secretString(entry.content) || secretString(entry.sourceRef)) continue;
    const copy = {};
    for (const key of HISTORY_FIELDS) {
      if (typeof entry[key] !== "string" || !entry[key]) continue;
      copy[key] = entry[key];
    }
    if (copy.content) rows.push(copy);
  }
  return rows;
}

function memoryExport(row) {
  if (!row || typeof row.content !== "string" || !row.content || secretString(row.content)) return null;
  const copy = {};
  for (const key of MEMORY_FIELDS) {
    if (!Object.hasOwn(row, key)) continue;
    const value = row[key];
    if (typeof value !== "string" || !value || secretString(value)) continue;
    copy[key] = value;
  }
  if (row.expired === true) copy.expired = true;
  if (row.blocked === true) copy.blocked = true;
  if (row.conflict === true) copy.conflict = true;
  if (Array.isArray(row.conflictWith) && row.conflictWith.every((id) => typeof id === "string" && id && !secretString(id))) {
    copy.conflictWith = row.conflictWith;
  }
  copy.history = historyExport(row.history);
  if (typeof copy.id !== "string" || !copy.id || typeof copy.content !== "string" || !copy.content) return null;
  return copy;
}

function memoryPackage(tables, userId, now) {
  const rows = [];
  for (const row of memoriesForExport(tables, userId, now)) {
    const view = memoryExport(row);
    if (view && view.ownerUserId === userId) rows.push(view);
  }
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
    redaction: CORE_EXPORT_REDACTION,
    evidencePolicy: CORE_EXPORT_EVIDENCE_POLICY,
    identity: identityOf(agent),
    goals,
    taskHistory: {
      tasks,
      dispatches: dispatchHistory(tables, userId, taskIds),
    },
    memories: memoryPackage(tables, userId, now),
  };
}
