/** Versioned task criteria, the dispatch snapshot, and desktop observations beside evidence counts.
 * Criteria are optional. A missing, empty, or illegal value is no structured criteria, not a pass.
 * `doneWhen` is not read here. Revision is assigned on write. A client cannot choose it.
 * An observation keeps tool rows `{ itemId, ok, name }` and cleaned relative paths.
 * Client criterion, runtime, turn, and source fields are dropped. Source is the paired desktop. */

const TYPES = new Set(["file_output", "command_execution", "external_state", "human_confirmation"]);
const TURN_KIND = new Set(["dispatched", "turn_opened", "turn_failed"]);
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DESKTOP_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SECRET = /token|secret|password|authorization|bearer|api[-_]?key/i;
const AUTHORIZATION = /\bauthorization\s*:\s*[^\r\n]+/gi;
const SECRET_ASSIGNMENT = /\b(token|secret|password|api[-_]?key|cookie)\b\s*[:=]\s*[^\s,;]+/gi;
const BEARER_VALUE = /\bbearer\s+[a-z0-9._~+/=-]{8,}/gi;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gi;
const TEXT_MAX = 4000;
const FILE_TEXT_MAX = 8000;
const TOTAL_FILE_TEXT_MAX = 32000;
const BOT_ID = /^[A-Za-z0-9._:-]{1,80}$/;
const MAX_CRITERIA = 20;
const CONFIG_CHARS = 4000;
const CONFIG_DEPTH = 4;
const FAIL = { status: 400, body: { ok: false, message: "验收条件不对。" } };
const TOO_MANY = { status: 400, body: { ok: false, message: "验收条件太多了。" } };

function uuid(value) {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : "";
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function contentKey(criteria) {
  return canonical(criteria);
}

function copyValue(value, depth) {
  if (value === null) return { ok: true, value: null };
  if (typeof value === "string") {
    if (value.length > 500) return { ok: false };
    return { ok: true, value };
  }
  if (typeof value === "boolean") return { ok: true, value };
  if (typeof value === "number") return Number.isFinite(value) ? { ok: true, value } : { ok: false };
  if (Array.isArray(value)) {
    if (depth > CONFIG_DEPTH || value.length > 40) return { ok: false };
    const copy = [];
    for (const item of value) {
      const copied = copyValue(item, depth + 1);
      if (!copied.ok) return copied;
      copy.push(copied.value);
    }
    return { ok: true, value: copy };
  }
  if (typeof value === "object") return copyConfig(value, depth);
  return { ok: false };
}

function copyConfig(value, depth) {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > CONFIG_DEPTH) return { ok: false };
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return { ok: false };
  const keys = Object.keys(value).sort();
  if (keys.length > 40) return { ok: false };
  const copy = {};
  for (const key of keys) {
    if (key === "__proto__" || key === "constructor" || key === "prototype" || key.length > 80) return { ok: false };
    const copied = copyValue(value[key], depth + 1);
    if (!copied.ok) return copied;
    copy[key] = copied.value;
  }
  if (JSON.stringify(copy).length > CONFIG_CHARS) return { ok: false };
  return { ok: true, value: copy };
}

function readCriterion(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  if (typeof item.id !== "string" || !ID.test(item.id)) return null;
  if (!TYPES.has(item.type)) return null;
  if (typeof item.description !== "string") return null;
  const description = item.description.trim();
  if (!description || [...description].length > TEXT_MAX) return null;
  if (typeof item.required !== "boolean") return null;
  const config = item.config === undefined ? { ok: true, value: {} } : copyConfig(item.config, 0);
  if (!config.ok) return null;
  return { id: item.id, type: item.type, description, required: item.required, config: config.value };
}

/** `absent` when the field was omitted. `clear` when the client sent null. Otherwise the normalized list. */
export function readCriteriaInput(value) {
  if (value === undefined) return { absent: true };
  if (value === null) return { clear: true };
  if (!value || typeof value !== "object" || Array.isArray(value)) return FAIL;
  if (Object.hasOwn(value, "schemaVersion") && value.schemaVersion !== 1) return FAIL;
  if (!Array.isArray(value.criteria)) return FAIL;
  if (value.criteria.length === 0) return FAIL;
  if (value.criteria.length > MAX_CRITERIA) return TOO_MANY;
  const criteria = [];
  const seen = new Set();
  for (const item of value.criteria) {
    const row = readCriterion(item);
    if (!row) return FAIL;
    const key = row.id.toLowerCase();
    if (seen.has(key)) return FAIL;
    seen.add(key);
    criteria.push(row);
  }
  return { criteria };
}

/** A stored criteria object, or null when the row has none or the stored value is illegal. */
export function storedCriteria(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.schemaVersion !== 1) return null;
  if (!Number.isInteger(value.revision) || value.revision < 1) return null;
  const read = readCriteriaInput({ schemaVersion: 1, criteria: value.criteria });
  if (read.status || !read.criteria) return null;
  return { schemaVersion: 1, revision: value.revision, criteria: structuredClone(read.criteria) };
}

function watermarkOf(value) {
  return Number.isInteger(value) && value > 0 ? value : 0;
}

function carriedRevision(criteria) {
  if (!criteria || typeof criteria !== "object" || Array.isArray(criteria)) return 0;
  if (criteria.schemaVersion !== 1) return 0;
  return watermarkOf(criteria.revision);
}

/** The highest revision this task has already assigned, including one kept after criteria were cleared. */
export function criteriaWatermark(value, criteria) {
  return Math.max(watermarkOf(value), storedCriteria(criteria)?.revision ?? 0, carriedRevision(criteria));
}

/** Keep the stored revision when the list is unchanged. Otherwise assign the next revision.
 * The watermark is not reset when criteria are cleared, so a later list cannot reuse an old revision. */
export function applyCriteria(existing, read, watermark = 0) {
  if (read.status) return read;
  const prior = storedCriteria(existing);
  const floor = Math.max(prior?.revision ?? 0, watermarkOf(watermark), carriedRevision(existing));
  if (read.absent) return { absent: true, watermark: floor };
  if (read.clear) return { clear: true, watermark: floor };
  if (prior && contentKey(prior.criteria) === contentKey(read.criteria)) {
    return { criteria: structuredClone(prior), watermark: prior.revision };
  }
  const revision = floor + 1;
  return { criteria: { schemaVersion: 1, revision, criteria: structuredClone(read.criteria) }, watermark: revision };
}

/** Copy of the task criteria to store on a dispatch row. Null when the task has none. */
export function criteriaSnapshot(value) {
  return storedCriteria(value);
}

/** Relative paths kept on evidence. Absolute paths, parent segments, and secret-shaped names are dropped. */
export function cleanRelativePaths(list) {
  if (!Array.isArray(list)) return [];
  const files = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const text = item.trim();
    if (!text || text.length > 200 || text.startsWith("/") || text.includes("..") || text.includes("\\") || text.includes("\0")) continue;
    if (SECRET.test(text)) continue;
    files.push(text);
    if (files.length >= 20) break;
  }
  return files;
}

function redactText(text) {
  return text
    .replaceAll("\0", "")
    .replace(PRIVATE_KEY, "[redacted]")
    .replace(AUTHORIZATION, "Authorization: [redacted]")
    .replace(SECRET_ASSIGNMENT, (_match, key) => `${key}=[redacted]`)
    .replace(BEARER_VALUE, "Bearer [redacted]");
}

/** Observed file contents from a paired desktop, bound to allowed relative paths and scrubbed of credentials. */
export function cleanFileContents(list, allowedPaths = null) {
  if (!Array.isArray(list)) return [];
  const allowed = Array.isArray(allowedPaths) ? new Set(cleanRelativePaths(allowedPaths)) : null;
  const rows = [];
  const seen = new Set();
  let total = 0;
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (item.truncated === true || item.redacted === true) continue;
    const path = cleanRelativePaths([item.path])[0] ?? "";
    if (!path || seen.has(path)) continue;
    if (allowed && !allowed.has(path)) continue;
    if (typeof item.text !== "string" || item.text.includes("\0")) continue;
    if (item.text.length > FILE_TEXT_MAX) continue;
    if (redactText(item.text) !== item.text) continue;
    if (total + item.text.length > TOTAL_FILE_TEXT_MAX) break;
    seen.add(path);
    total += item.text.length;
    rows.push({ path, text: item.text });
    if (rows.length >= 20) break;
  }
  return rows;
}

function filterTools(list) {
  if (!Array.isArray(list)) return [];
  const tools = [];
  const seen = new Set();
  for (const tool of list) {
    if (!tool || typeof tool !== "object" || Array.isArray(tool)) continue;
    const itemId = typeof tool.itemId === "string" ? tool.itemId : "";
    if (!itemId || itemId.length > 200 || typeof tool.ok !== "boolean" || seen.has(itemId)) continue;
    seen.add(itemId);
    const name = typeof tool.name === "string" ? tool.name.slice(0, 80) : "";
    tools.push({ itemId, ok: tool.ok, name });
    if (tools.length >= 100) break;
  }
  return tools;
}

/** Runtime-observed command results, never desktop-supplied pass claims. */
export function cleanCommandResults(list) {
  if (!Array.isArray(list)) return [];
  const rows = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const command = typeof item.command === "string" ? item.command.trim() : "";
    if (!command || command.length > 500 || SECRET.test(command) || command.includes("\0")) continue;
    const row = { command };
    if (Number.isInteger(item.exitCode)) row.exitCode = item.exitCode;
    if (typeof item.stdout === "string") {
      row.stdout = item.stdout.replaceAll("\0", "")
        .replace(PRIVATE_KEY, "[redacted]")
        .replace(AUTHORIZATION, "Authorization: [redacted]")
        .replace(SECRET_ASSIGNMENT, (_match, key) => `${key}=[redacted]`)
        .replace(BEARER_VALUE, "Bearer [redacted]")
        .slice(0, TEXT_MAX);
    }
    if (!Object.hasOwn(row, "exitCode") && !Object.hasOwn(row, "stdout")) continue;
    rows.push(row);
    if (rows.length >= 20) break;
  }
  return rows;
}

function safeDesktopId(value) {
  if (typeof value !== "string" || !DESKTOP_ID.test(value) || SECRET.test(value)) return "";
  return value;
}

function cleanTurn(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (!TURN_KIND.has(value.kind) || typeof value.at !== "string" || !value.at || value.at.length > 40) return null;
  return { kind: value.kind, at: value.at };
}

function normalizeObservation(item) {
  if (!item || typeof item !== "object" || Array.isArray(item) || item.source !== "desktop") return null;
  const dispatchId = uuid(item.dispatchId);
  const runtimeAssignmentId = uuid(item.runtimeAssignmentId);
  if (!dispatchId || !runtimeAssignmentId) return null;
  const revision = item.criteriaRevision === null ? null : item.criteriaRevision;
  if (revision !== null && (!Number.isInteger(revision) || revision < 1)) return null;
  const tools = filterTools(item.tools);
  const files = cleanRelativePaths(item.filesChanged);
  const fileContents = cleanFileContents(item.fileContents, files);
  if (!tools.length && !files.length) return null;
  const record = { tools, filesChanged: files, dispatchId, runtimeAssignmentId, source: "desktop", criteriaRevision: revision };
  if (fileContents.length) record.fileContents = fileContents;
  if (item.criteriaSchemaVersion === 1 && revision !== null) record.criteriaSchemaVersion = 1;
  const taskId = uuid(item.taskId);
  if (taskId) record.taskId = taskId;
  const botId = typeof item.botId === "string" && BOT_ID.test(item.botId) && !SECRET.test(item.botId) ? item.botId : "";
  if (botId) record.botId = botId;
  const threadId = typeof item.threadId === "string" && item.threadId && item.threadId.length <= 200 && !SECRET.test(item.threadId) ? item.threadId : "";
  if (threadId) record.threadId = threadId;
  const desktopId = safeDesktopId(item.desktopId);
  if (desktopId) record.desktopId = desktopId;
  const turn = cleanTurn(item.turn);
  if (turn) record.turn = turn;
  return record;
}

/** Observations already written by this server. Client-shaped rows are dropped. */
export function serverObservations(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const clean = normalizeObservation(item);
    if (clean) out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

/** One observation from a paired desktop. Body links and self-reported source are ignored. */
export function desktopObservation(body, context) {
  if (!context || context.surface !== "desktop") return null;
  const dispatchId = uuid(context.dispatchId);
  const runtimeAssignmentId = uuid(context.runtimeAssignmentId);
  if (!dispatchId || !runtimeAssignmentId) return null;
  const tools = filterTools(body?.tools);
  const files = cleanRelativePaths(body?.filesChanged);
  const fileContents = cleanFileContents(body?.fileContents, files);
  if (!tools.length && !files.length) return null;
  const snapshot = storedCriteria(context.criteriaSnapshot);
  const record = {
    tools,
    filesChanged: files,
    dispatchId,
    runtimeAssignmentId,
    source: "desktop",
    criteriaRevision: snapshot ? snapshot.revision : null,
  };
  if (fileContents.length) record.fileContents = fileContents;
  if (snapshot) record.criteriaSchemaVersion = snapshot.schemaVersion;
  const taskId = uuid(context.taskId);
  if (taskId) record.taskId = taskId;
  const botId = typeof context.botId === "string" && BOT_ID.test(context.botId) && !SECRET.test(context.botId) ? context.botId : "";
  if (botId) record.botId = botId;
  const threadId = typeof context.threadId === "string" && context.threadId && context.threadId.length <= 200 && !SECRET.test(context.threadId) ? context.threadId : "";
  if (threadId) record.threadId = threadId;
  const desktopId = safeDesktopId(context.desktopId);
  if (desktopId) record.desktopId = desktopId;
  const turn = cleanTurn(context.turn);
  if (turn) record.turn = turn;
  return record;
}

const OBSERVATION_CAP = 20;

function keptObservations(prior, observation) {
  const rows = serverObservations(prior?.observations);
  const added = observation ? serverObservations([observation]) : [];
  const all = rows.concat(added);
  return all.length > OBSERVATION_CAP ? all.slice(all.length - OBSERVATION_CAP) : all;
}

/** Counts stay as `hostEvidence` returned them. Server observations and Runtime command results survive later writes. */
export function combineEvidence(counts, observation, prior) {
  const observations = keptObservations(prior, observation);
  const priorResults = cleanCommandResults(prior?.commandResults);
  const currentResults = cleanCommandResults(counts?.commandResults);
  const commandResults = currentResults.length ? currentResults : priorResults;
  if (!observations.length && !commandResults.length) return counts ?? null;
  const base = counts
    ? { ...counts }
    : { toolCalls: 0, okToolCalls: 0, commands: 0, filesChanged: [] };
  if (!cleanCommandResults(base.commandResults).length && commandResults.length) base.commandResults = commandResults;
  if (observations.length) base.observations = observations;
  return base;
}

/** Count view unchanged when the stored evidence has no server observation. */
export function attachObservations(counts, evidence) {
  if (!counts) return null;
  const observations = serverObservations(evidence?.observations);
  if (!observations.length) return counts;
  return { ...counts, observations };
}
