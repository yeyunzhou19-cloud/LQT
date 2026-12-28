/** A paired commercial desktop writes runtime observations to the company cloud.
 * The body is counts, the tool rows already observed, and cleaned relative paths.
 * A web session, an empty observation, or a nod (spend, send, delete) is not sent.
 * This module does not invent a tool count, a path, a file body, or a command result.
 * It does not name a criterion. The server decides which dispatch the rows belong to.
 * A turn is written to the task the runtime was bound to. With no binding, it is
 * written only when this desktop is waiting on exactly one task. */

import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { enqueueOutbox, pendingOutbox, settleOutboxEntry } from "./task-outbox.mjs";
import { resolve, sep } from "node:path";

const DESKTOP = /^[A-Za-z0-9_-]{43}$/;
const WEB = /^[a-f0-9]{64}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHELL = /^(?:mcp__[\w-]+?__)?(?:bash|shell|exec|run_command|execute_command|run_shell_command|run_terminal_cmd|terminal)$/i;
const NOD = new Set(["spend", "send", "delete", "pay", "outbound", "publish", "remove"]);
const SKIP = new Set([...NOD, "converse", "read"]);
const SECRET = /token|secret|password|authorization|bearer|api[-_]?key/i;
const SENSITIVE_FILE = /(?:^|\/)(?:\.env(?:\.[^/]+)?|\.npmrc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|[^/]+\.(?:pem|key|p12|pfx))$/i;
const AUTHORIZATION = /\bauthorization\s*:\s*[^\r\n]+/gi;
const SECRET_ASSIGNMENT = /\b(token|secret|password|api[-_]?key|cookie)\b\s*[:=]\s*[^\s,;]+/gi;
const BEARER_VALUE = /\bbearer\s+[a-z0-9._~+/=-]{8,}/gi;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gi;
const BOT_ID = /^[A-Za-z0-9._:-]{1,80}$/;
const FILE_READ_MAX_BYTES = 64 * 1024;
const FILE_STAT_MAX_BYTES = 1024 * 1024;
const FILE_TEXT_MAX = 8000;
const TOTAL_FILE_TEXT_MAX = 32000;
const KNOWN = new Set([
  "只有已配对桌面可以回写执行证据。",
  "这一步现在不能做。",
  "执行证据不足，这一步不能完成。",
  "模型回复不能把目标标成完成。",
  "网络错误，稍后重试",
  "没有这个任务。",
  "这一步要单独点头。",
  "等待已配对桌面回写执行证据。",
  "这一步已经完成。",
]);
const ATTEMPTS = 3;

const FILE_TAIL = /(?:^|_)(?:write|write_file|create_file|edit|multi_edit|notebook_edit|str_replace|replace|apply_patch)$/i;
const PATH_FIELDS = ["file_path", "notebook_path", "path", "filePath", "file"];

const bindings = new Map();
const buffers = new Map();
const ledger = new Map();
const flying = new Map();
const quiet = new Map();

export function resetDesktopEvidence() {
  bindings.clear();
  buffers.clear();
  ledger.clear();
  flying.clear();
  quiet.clear();
}

export function desktopSessionToken(value) {
  if (typeof value !== "string" || WEB.test(value) || !DESKTOP.test(value)) return "";
  return value;
}

function uuidOf(value) {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : "";
}

export function companyPayOrigin(value) {
  if (typeof value !== "string" || !value) return "";
  let url;
  try { url = new URL(value); } catch { return ""; }
  const loopback = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  const live = url.protocol === "https:" && url.hostname === "vgyryo.com" && url.port === "";
  if ((!loopback && !live) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return "";
  return url.origin;
}

function cleanFile(value) {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (!text || text.length > 200 || text.startsWith("/") || text.includes("..") || text.includes("\\") || text.includes("\0")) return "";
  if (SECRET.test(text)) return "";
  return text;
}

function redactSecrets(text) {
  return text
    .replace(PRIVATE_KEY, "[redacted]")
    .replace(AUTHORIZATION, "Authorization: [redacted]")
    .replace(SECRET_ASSIGNMENT, (_match, key) => `${key}=[redacted]`)
    .replace(BEARER_VALUE, "Bearer [redacted]");
}

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

function readTrustedFile(workspaceRoot, relativePath) {
  if (typeof workspaceRoot !== "string" || !workspaceRoot.trim()) return null;
  const clean = cleanFile(relativePath);
  if (!clean || SENSITIVE_FILE.test(clean)) return null;
  let rootReal;
  try {
    rootReal = realpathSync(workspaceRoot);
  } catch {
    return null;
  }
  const segments = clean.split("/");
  if (!segments.length || segments.some((part) => !part || part === "." || part === "..")) return null;
  let current = rootReal;
  for (let i = 0; i < segments.length - 1; i += 1) {
    current = resolve(current, segments[i]);
    if (!current.startsWith(rootReal + sep)) return null;
    let dirStat;
    try {
      dirStat = lstatSync(current);
    } catch {
      return null;
    }
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
  }
  const candidate = resolve(rootReal, clean);
  if (!candidate.startsWith(rootReal + sep)) return null;
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  let fd;
  try {
    fd = openSync(candidate, flags);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > FILE_STAT_MAX_BYTES || stat.size > FILE_READ_MAX_BYTES) return null;
    if (stat.size === 0) return { path: clean, text: "" };
    const limit = FILE_READ_MAX_BYTES + 1;
    const buf = Buffer.allocUnsafe(limit);
    let offset = 0;
    while (offset < limit) {
      const chunk = readSync(fd, buf, offset, limit - offset, offset);
      if (chunk === 0) break;
      offset += chunk;
    }
    if (offset > FILE_READ_MAX_BYTES) return null;
    const slice = buf.subarray(0, offset);
    if (slice.includes(0)) return null;
    const raw = UTF8_DECODER.decode(slice);
    if (raw.length > FILE_TEXT_MAX) return null;
    if (redactSecrets(raw) !== raw) return null;
    return { path: clean, text: raw };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

function freshBuffer() {
  return { names: new Map(), tools: new Map(), files: [] };
}

function bufferOf(threadId) {
  const existing = buffers.get(threadId);
  if (existing) return existing;
  const created = freshBuffer();
  buffers.set(threadId, created);
  return created;
}

/** A desktop turn may carry this action. A nod, converse, or read may not. */
export function companyTaskTurnAllowed(action) {
  if (typeof action !== "string") return false;
  const name = action.trim();
  return Boolean(name) && name.length <= 80 && !SKIP.has(name);
}

export function boundDesktopTask(threadId) {
  const bound = typeof threadId === "string" ? bindings.get(threadId) : undefined;
  if (!bound) return null;
  return {
    taskId: bound.taskId,
    action: bound.action,
    ...(bound.assignmentId ? { assignmentId: bound.assignmentId } : {}),
    ...(bound.botId ? { botId: bound.botId } : {}),
  };
}

/** Remember which company-cloud task this runtime thread is finishing. A nod is not bound. */
export function bindDesktopRuntimeTask(threadId, task) {
  if (typeof threadId !== "string" || !threadId || threadId.length > 200) return false;
  const taskId = uuidOf(task?.taskId);
  const action = typeof task?.action === "string" ? task.action.trim() : "";
  if (action && action.length <= 80 && SKIP.has(action)) {
    quiet.set(threadId, NOD.has(action) ? "这一步要单独点头。" : "这一步现在不能做。");
    return false;
  }
  if (!taskId || !action || action.length > 80) return false;
  quiet.delete(threadId);
  const assignmentId = uuidOf(task.assignmentId);
  const botId = typeof task?.botId === "string" && BOT_ID.test(task.botId) ? task.botId : "";
  const workspaceRoot = typeof task?.workspaceRoot === "string" && task.workspaceRoot.trim() ? task.workspaceRoot.trim() : "";
  bindings.set(threadId, {
    taskId,
    action,
    ...(assignmentId ? { assignmentId } : {}),
    ...(botId ? { botId } : {}),
    ...(workspaceRoot ? { workspaceRoot } : {}),
  });
  return true;
}

function argumentRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value;
}

/** Paths a write or edit tool was given. A command string and a model reply are not paths. */
export function observedToolFiles(name, args) {
  if (typeof name !== "string" || !FILE_TAIL.test(name.trim().replace(/^mcp__[\w-]+?__/, ""))) return [];
  const record = argumentRecord(args);
  if (!record) return [];
  const direct = PATH_FIELDS.some((key) => typeof record[key] === "string") || Array.isArray(record.changes);
  const source = direct ? record : argumentRecord(record.arguments) ?? record;
  const files = [];
  const push = (value) => {
    if (files.length >= 40 || typeof value !== "string") return;
    files.push(value);
  };
  for (const key of PATH_FIELDS) push(source[key]);
  if (Array.isArray(source.changes)) {
    for (const change of source.changes) {
      if (change && typeof change === "object") push(change.path);
    }
  }
  return files;
}

/** One runtime event. Counts come from completed tool rows, not from a number on the event. */
export function noteRuntimeEvent(threadId, event) {
  if (typeof threadId !== "string" || !threadId || !event || typeof event !== "object") return;
  if (event.type === "turn.started") {
    buffers.set(threadId, freshBuffer());
    return;
  }
  if (event.itemType !== "tool") return;
  const itemId = typeof event.itemId === "string" ? event.itemId : "";
  if (!itemId || itemId.length > 200) return;
  const bucket = bufferOf(threadId);
  if (event.type === "item.started") {
    const title = typeof event.title === "string" ? event.title.slice(0, 80) : "";
    if (title && !bucket.names.has(itemId)) bucket.names.set(itemId, title);
    return;
  }
  if (event.type !== "item.completed" || typeof event.ok !== "boolean" || bucket.tools.has(itemId)) return;
  const named = bucket.names.get(itemId) || (typeof event.name === "string" ? event.name.slice(0, 80) : "");
  bucket.tools.set(itemId, { ok: event.ok, name: named });
}

/** Relative paths the runtime already observed. Absolute paths and secrets are dropped later. */
export function noteRuntimeFiles(threadId, files) {
  if (typeof threadId !== "string" || !threadId || !Array.isArray(files)) return;
  const bucket = bufferOf(threadId);
  for (const file of files) {
    if (bucket.files.length >= 40) break;
    if (typeof file === "string") bucket.files.push(file);
  }
}

/** The evidence body, or null when the runtime did not observe a successful tool, a command, or a safe path. */
export function evidenceFromObservation(observation) {
  if (!observation || typeof observation !== "object" || Array.isArray(observation)) return null;
  const tools = [];
  const seen = new Set();
  for (const tool of Array.isArray(observation.tools) ? observation.tools : []) {
    const itemId = typeof tool?.itemId === "string" ? tool.itemId : "";
    if (!itemId || itemId.length > 200 || typeof tool.ok !== "boolean" || seen.has(itemId)) continue;
    seen.add(itemId);
    const name = typeof tool.name === "string" ? tool.name.slice(0, 80) : "";
    tools.push({ itemId, ok: tool.ok, name });
    if (tools.length >= 10000) break;
  }
  const commandIds = new Set();
  for (const tool of tools) {
    if (tool.ok && SHELL.test(tool.name)) commandIds.add(tool.itemId);
  }
  for (const command of Array.isArray(observation.commands) ? observation.commands : []) {
    const itemId = typeof command?.itemId === "string" ? command.itemId : "";
    if (!itemId || itemId.length > 200 || commandIds.has(itemId)) continue;
    commandIds.add(itemId);
    if (commandIds.size >= 10000) break;
  }
  const files = [];
  const seenFiles = new Set();
  for (const file of Array.isArray(observation.files) ? observation.files : []) {
    const clean = cleanFile(file);
    if (!clean || seenFiles.has(clean)) continue;
    seenFiles.add(clean);
    files.push(clean);
    if (files.length >= 20) break;
  }
  const fileContents = [];
  const seenContents = new Set();
  let totalChars = 0;
  for (const entry of Array.isArray(observation.fileContents) ? observation.fileContents : []) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    if (entry.truncated === true || entry.redacted === true) continue;
    const clean = cleanFile(entry.path);
    if (!clean || !seenFiles.has(clean) || seenContents.has(clean) || SENSITIVE_FILE.test(clean)) continue;
    if (typeof entry.text !== "string" || entry.text.includes("\0")) continue;
    if (entry.text.length > FILE_TEXT_MAX) continue;
    if (redactSecrets(entry.text) !== entry.text) continue;
    if (totalChars + entry.text.length > TOTAL_FILE_TEXT_MAX) break;
    seenContents.add(clean);
    totalChars += entry.text.length;
    fileContents.push({ path: clean, text: entry.text });
    if (fileContents.length >= 20) break;
  }
  const okToolCalls = tools.filter((tool) => tool.ok).length;
  const commands = commandIds.size;
  if (!okToolCalls && !commands && !files.length) return null;
  const body = { toolCalls: tools.length, okToolCalls, commands };
  if (tools.length) body.tools = tools.map((tool) => ({ itemId: tool.itemId, ok: tool.ok, name: tool.name }));
  if (files.length) body.filesChanged = files;
  if (fileContents.length) body.fileContents = fileContents;
  return body;
}

function knownMessage(value, fallback) {
  return typeof value === "string" && KNOWN.has(value) ? value : fallback;
}

function skipped(action) {
  if (typeof action !== "string" || !action || SKIP.has(action)) {
    return { ok: false, sent: false, reason: "nod", message: NOD.has(action) ? "这一步要单独点头。" : "这一步现在不能做。" };
  }
  return null;
}

function remembered(receiptKey, fingerprint) {
  const prior = ledger.get(receiptKey);
  if (!prior) return null;
  if (prior.stop === "done" || prior.stop === "refuse") return { ok: prior.stop === "done", sent: false, status: prior.status || 0, reason: prior.stop, message: prior.message || "" };
  if (prior.fingerprint === fingerprint && (prior.stop === "thin" || prior.stop === "budget")) {
    return { ok: false, sent: false, status: prior.status || 0, reason: prior.stop, message: prior.message || (prior.stop === "budget" ? "网络错误，稍后重试" : "执行证据不足，这一步不能完成。") };
  }
  return null;
}

async function postEvidence(origin, token, taskId, body, fetchImpl) {
  const response = await fetchImpl(`${origin}/api/core-agent/tasks/${taskId}/evidence`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  let payload = {};
  try { payload = await response.json(); } catch { payload = {}; }
  return { status: response.status, payload: payload && typeof payload === "object" ? payload : {} };
}

async function sendEvidence(input, taskId) {
  const action = typeof input.action === "string" ? input.action : "";
  const blocked = skipped(action);
  if (blocked) return blocked;
  const token = desktopSessionToken(input.token);
  if (!token) return { ok: false, sent: false, reason: "desktop", message: "只有已配对桌面可以回写执行证据。" };
  const origin = companyPayOrigin(input.payOrigin);
  if (!origin || typeof input.fetchImpl !== "function") return { ok: false, sent: false, reason: "network", message: "网络错误，稍后重试" };
  const body = evidenceFromObservation(input.observation);
  if (!body) return { ok: false, sent: false, reason: "empty" };
  const assignmentId = uuidOf(input.assignmentId);
  if (assignmentId) body.assignmentId = assignmentId;
  const botId = typeof input.botId === "string" && BOT_ID.test(input.botId) ? input.botId : "";
  if (botId) body.botId = botId;
  const threadId = typeof input.threadId === "string" && input.threadId && input.threadId.length <= 200 ? input.threadId : "";
  if (threadId) body.threadId = threadId;
  const fingerprint = JSON.stringify(body);
  const outboxPath = typeof input.outboxPath === "string" && input.outboxPath.trim() ? input.outboxPath.trim() : "";
  const observationId = typeof input.observationId === "string" && input.observationId.trim()
    ? input.observationId.trim()
    : outboxPath
      ? `obs-${createHash("sha256").update(`${taskId}:${fingerprint}`).digest("hex").slice(0, 32)}`
      : "";
  if (observationId) body.observationId = observationId;
  if (outboxPath) {
    enqueueOutbox(outboxPath, {
      observationId,
      ownerUserId: typeof input.ownerUserId === "string" ? input.ownerUserId : "",
      taskId,
      dispatchId: typeof input.dispatchId === "string" ? input.dispatchId : "",
      runtimeAssignmentId: assignmentId,
      payload: body,
    });
  }
  const receiptKey = assignmentId ? `${taskId}:${assignmentId}` : taskId;
  const prior = remembered(receiptKey, fingerprint);
  if (prior) return prior;
  let last = { ok: false, sent: false, reason: "network", message: "网络错误，稍后重试", observationId };
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    let result;
    try {
      result = await postEvidence(origin, token, taskId, body, input.fetchImpl);
    } catch {
      last = { ok: false, sent: false, reason: "network", message: "网络错误，稍后重试", observationId };
      continue;
    }
    const message = knownMessage(result.payload?.message, result.status === 200 ? "" : "网络错误，稍后重试");
    if (result.status === 503) {
      last = { ok: false, sent: true, status: 503, reason: "network", message: "网络错误，稍后重试", observationId };
      continue;
    }
    if (result.status === 401 || result.status === 403 || result.status === 400 || result.status === 404 || result.status === 409) {
      if (outboxPath) {
        if (result.status === 401 || result.status === 403) {
          settleOutboxEntry(outboxPath, observationId, { conflictKind: "transient_conflict", reason: "auth_required" });
        } else if (result.status === 409) {
          settleOutboxEntry(outboxPath, observationId, {
            conflictKind: result.payload?.conflictKind,
            reason: result.payload?.reason || "terminal_rejected",
          });
        } else {
          settleOutboxEntry(outboxPath, observationId, { conflictKind: "terminal_rejected", reason: `http_${result.status}` });
        }
      }
      const saved = { ok: false, sent: true, status: result.status, reason: "refuse", message, observationId };
      ledger.set(receiptKey, { fingerprint, stop: "refuse", status: result.status, message });
      return saved;
    }
    if (result.status === 200) {
      if (outboxPath) {
        const acked = result.payload?.persisted === true || result.payload?.conflictKind === "duplicate_persisted";
        settleOutboxEntry(outboxPath, observationId, acked
          ? { ok: true, persisted: true, conflictKind: result.payload?.conflictKind }
          : { conflictKind: "transient_conflict", reason: "missing_persisted_ack" });
      }
      const performed = result.payload?.performed === true;
      const stop = performed ? "done" : "thin";
      const saved = { ok: performed, sent: true, status: 200, reason: stop, message: message || (performed ? "这一步已经完成。" : "执行证据不足，这一步不能完成。"), observationId };
      ledger.set(receiptKey, { fingerprint, stop, status: 200, message: saved.message });
      return saved;
    }
    const saved = { ok: false, sent: true, status: result.status, reason: "refuse", message, observationId };
    ledger.set(receiptKey, { fingerprint, stop: "refuse", status: result.status, message });
    return saved;
  }
  if (outboxPath) {
    settleOutboxEntry(outboxPath, observationId, { conflictKind: "transient_conflict", reason: "retry_budget_exhausted" });
  }
  ledger.set(receiptKey, { fingerprint, stop: "budget", status: last.status || 0, message: "网络错误，稍后重试" });
  return last;
}

/** POST `/api/core-agent/tasks/:id/evidence` with the desktop session after a real observation. */
export async function reportRuntimeEvidence(input) {
  const taskId = uuidOf(input?.taskId);
  if (!taskId) return { ok: false, sent: false, reason: "task", message: "没有这个任务。" };
  const previous = flying.get(taskId) || Promise.resolve();
  const run = previous.catch(() => undefined).then(() => sendEvidence(input, taskId));
  flying.set(taskId, run);
  try {
    return await run;
  } finally {
    if (flying.get(taskId) === run) flying.delete(taskId);
  }
}

function waitingTasks(payload) {
  const goals = Array.isArray(payload?.coreAgent?.goals) ? payload.coreAgent.goals : [];
  const waiting = [];
  for (const goal of goals) {
    for (const task of Array.isArray(goal?.tasks) ? goal.tasks : []) {
      const taskId = uuidOf(task?.id);
      const next = task?.execution?.next;
      if (!taskId || task.status !== "verifying" || !next || next.kind !== "await_evidence") continue;
      if (next.taskId && uuidOf(next.taskId) !== taskId) continue;
      const named = typeof next.action === "string" ? next.action.trim() : "";
      waiting.push({ taskId, action: named || "work" });
      if (waiting.length > 1) return waiting;
    }
  }
  return waiting;
}

async function readCoreAgent(transport) {
  const token = desktopSessionToken(transport?.token);
  const origin = companyPayOrigin(transport?.payOrigin);
  if (!token || !origin || typeof transport.fetchImpl !== "function") return null;
  let response;
  try {
    response = await transport.fetchImpl(`${origin}/api/core-agent`, {
      method: "GET",
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return { network: true };
  }
  if (!response || response.status === 503) return { network: true };
  if (!response.ok) return null;
  let payload = null;
  try { payload = await response.json(); } catch { payload = null; }
  return { payload };
}

function taskAwaiting(payload, taskId) {
  const goals = Array.isArray(payload?.coreAgent?.goals) ? payload.coreAgent.goals : [];
  for (const goal of goals) {
    for (const task of Array.isArray(goal?.tasks) ? goal.tasks : []) {
      if (uuidOf(task?.id) !== taskId) continue;
      const next = task?.execution?.next;
      return task.status === "verifying" && next?.kind === "await_evidence";
    }
  }
  return null;
}

/** The one task this desktop is waiting to report, or null when there is not exactly one. */
async function onlyAwaitingTask(transport) {
  const listed = await readCoreAgent(transport);
  if (!listed || listed.network) return listed;
  const waiting = waitingTasks(listed.payload);
  return waiting.length === 1 ? waiting[0] : null;
}

/** After the runtime turn finishes, send what that turn actually observed. */
export async function flushDesktopTurn(threadId, transport) {
  const silenced = typeof threadId === "string" ? quiet.get(threadId) : undefined;
  if (silenced) {
    quiet.delete(threadId);
    buffers.delete(threadId);
    return { ok: false, sent: false, reason: "nod", message: silenced };
  }
  const bound = typeof threadId === "string" ? bindings.get(threadId) : undefined;
  const bucket = typeof threadId === "string" ? buffers.get(threadId) : undefined;
  if (typeof threadId === "string") buffers.delete(threadId);
  if (!bucket || (!bucket.tools.size && !bucket.files.length)) return { ok: false, sent: false, reason: "empty" };
  const observation = {
    tools: [...bucket.tools.entries()].map(([itemId, row]) => ({ itemId, ok: row.ok, name: row.name })),
    files: bucket.files,
  };
  const checked = evidenceFromObservation(observation);
  if (!checked) return { ok: false, sent: false, reason: "empty" };
  if (bound?.taskId && bound.workspaceRoot && checked.filesChanged?.length) {
    const fileContents = [];
    let totalChars = 0;
    for (const relPath of checked.filesChanged) {
      const read = readTrustedFile(bound.workspaceRoot, relPath);
      if (!read) continue;
      if (totalChars + read.text.length > TOTAL_FILE_TEXT_MAX) break;
      totalChars += read.text.length;
      fileContents.push(read);
    }
    if (fileContents.length) observation.fileContents = fileContents;
  }
  if (!desktopSessionToken(transport?.token)) return { ok: false, sent: false, reason: "desktop", message: "只有已配对桌面可以回写执行证据。" };
  const held = bound?.taskId ? bound : await onlyAwaitingTask(transport);
  if (!held?.taskId) {
    return held?.network
      ? { ok: false, sent: false, reason: "network", message: "网络错误，稍后重试" }
      : { ok: false, sent: false, reason: "task" };
  }
  if (bound?.taskId) {
    const listed = await readCoreAgent(transport);
    if (listed?.payload && taskAwaiting(listed.payload, bound.taskId) === false) {
      return { ok: false, sent: false, reason: "cancelled" };
    }
  }
  const includeThread = Boolean(held.botId || observation.fileContents?.length);
  return reportRuntimeEvidence({
    ...transport,
    taskId: held.taskId,
    action: held.action,
    assignmentId: held.assignmentId,
    ...(held.botId ? { botId: held.botId } : {}),
    ...(includeThread && typeof threadId === "string" && threadId ? { threadId } : {}),
    observation,
  });
}

/** Replay persisted desktop Outbox records without re-reading changed workspace files. */
export async function replayDesktopOutbox(outboxPath, transport) {
  const token = desktopSessionToken(transport?.token);
  const origin = companyPayOrigin(transport?.payOrigin);
  if (!outboxPath || !token || !origin || typeof transport?.fetchImpl !== "function") {
    return { ok: false, replayed: 0, remaining: 0, reason: "unavailable" };
  }
  const active = pendingOutbox(outboxPath);
  const ownerFilter = typeof transport.ownerUserId === "string" ? transport.ownerUserId.trim().toLowerCase() : "";
  if (!ownerFilter) {
    return { ok: false, replayed: 0, remaining: active.length, reason: "owner_required" };
  }
  let replayed = 0;
  for (const entry of active) {
    if (!entry.ownerUserId || entry.ownerUserId !== ownerFilter) continue;
    const body = entry.payload && typeof entry.payload === "object" ? entry.payload : null;
    if (!body || !entry.taskId) continue;
    let result;
    try {
      result = await postEvidence(origin, token, entry.taskId, { ...body, observationId: entry.observationId }, transport.fetchImpl);
    } catch {
      settleOutboxEntry(outboxPath, entry.observationId, { conflictKind: "transient_conflict", reason: "network" });
      continue;
    }
    if (result.status === 200) {
      const acked = result.payload?.persisted === true || result.payload?.conflictKind === "duplicate_persisted";
      settleOutboxEntry(outboxPath, entry.observationId, acked
        ? { ok: true, persisted: true, conflictKind: result.payload?.conflictKind }
        : { conflictKind: "transient_conflict", reason: "missing_persisted_ack" });
      if (acked) replayed += 1;
    } else if (result.status === 503 || result.status === 401 || result.status === 403) {
      settleOutboxEntry(outboxPath, entry.observationId, { conflictKind: "transient_conflict", reason: `http_${result.status}` });
    } else if (result.status === 409) {
      settleOutboxEntry(outboxPath, entry.observationId, {
        conflictKind: result.payload?.conflictKind,
        reason: result.payload?.reason || "terminal_rejected",
      });
    } else {
      settleOutboxEntry(outboxPath, entry.observationId, { conflictKind: "terminal_rejected", reason: `http_${result.status}` });
    }
  }
  return { ok: true, replayed, remaining: pendingOutbox(outboxPath).length };
}
