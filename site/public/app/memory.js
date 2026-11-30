/** User-level memory on the Shenzhen pay origin.
 * The page reads and writes /api/core-agent/memories for the signed-in account.
 * Project facts stay on a goal. This file does not read a bot workspace. */

import { payOriginOf, publicNote, sessionToken } from "./pay.js";

const DESKTOP_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPES = new Set(["fact", "preference", "decision", "progress"]);
const SOURCES = new Set(["user", "inference", "pending"]);
const SCOPES = new Set(["user", "project"]);
const TYPE_LABELS = { fact: "事实", preference: "偏好", decision: "决定", progress: "进展" };
const SOURCE_LABELS = { user: "我明确说的", inference: "推断", pending: "待确认", verified: "已核对" };
const CONFIDENCE_LABELS = { stated: "已说明", inferred: "推断", unconfirmed: "待确认", verified: "已核对" };
const SCOPE_LABELS = { user: "账号", project: "项目" };
const STATUS_LABELS = { active: "使用中", disabled: "已停用", expired: "已过期", conflict: "有冲突" };
const CONTENT_MAX = 4000;
const ACTIONS = new Set(["edit", "disable", "enable", "delete"]);

export function memoryBearer(value) {
  const session = sessionToken(value);
  if (session) return session;
  return typeof value === "string" && DESKTOP_TOKEN.test(value) ? value : "";
}

function uuidOf(value) {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : "";
}

function fail(message) {
  return { ok: false, message };
}

function readContent(value) {
  if (typeof value !== "string") return fail("先写记忆内容。");
  const trimmed = value.trim();
  if (!trimmed) return fail("先写记忆内容。");
  if ([...trimmed].length > CONTENT_MAX) return fail("写得太长了。");
  return { ok: true, value: trimmed };
}

function modelShaped(body) {
  if (!body || typeof body !== "object") return false;
  if (Array.isArray(body.choices)) return true;
  if (typeof body.assistantText === "string" || typeof body.assistant === "string") return true;
  if (body.role === "assistant") return true;
  return Array.isArray(body.messages) && body.messages.some((row) => row && typeof row === "object" && row.role === "assistant");
}

export function memoryCreateBody(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("先写记忆内容。");
  if (modelShaped(input)) return fail("模型回复不能把目标标成完成。");
  if (input.botId || input.memoryFile || input.aboutMe || input.botMemories) return fail("不能把 Bot 的记忆收成全局事实。");
  const content = readContent(input.content);
  if (!content.ok) return content;
  if (!TYPES.has(input.type)) return fail("类型不对。");
  if (input.sourceType === "verified") return fail("这条不能标成已验证。");
  if (!SOURCES.has(input.sourceType)) return fail("来源不对。");
  if (!SCOPES.has(input.scope)) return fail("作用域不对。");
  const body = { type: input.type, content: content.value, sourceType: input.sourceType, scope: input.scope };
  if (input.validUntil != null && input.validUntil !== "") {
    if (typeof input.validUntil !== "string") return fail("有效期不对。");
    const validUntil = input.validUntil.trim();
    if (validUntil) body.validUntil = validUntil;
  }
  if (input.scope === "project") {
    const scopeRef = uuidOf(input.scopeRef);
    if (!scopeRef) return fail("项目不对。");
    body.scopeRef = scopeRef;
  } else if (input.scopeRef || input.goalId || input.projectId) {
    return fail("项目事实不能写成全局记忆。");
  }
  return { ok: true, body };
}

export function memoryEditBody(fields) {
  const source = fields && typeof fields === "object" ? fields : {};
  const content = readContent(source.content);
  if (!content.ok) return content;
  if (!TYPES.has(source.type)) return fail("类型不对。");
  const body = { action: "edit", content: content.value, type: source.type };
  if (source.sourceType !== undefined && source.sourceType !== "") {
    if (source.sourceType === "verified") return fail("这条不能标成已验证。");
    if (!SOURCES.has(source.sourceType)) return fail("来源不对。");
    body.sourceType = source.sourceType;
  }
  if (Object.hasOwn(source, "validUntil")) {
    if (source.validUntil != null && source.validUntil !== "" && typeof source.validUntil !== "string") return fail("有效期不对。");
    body.validUntil = typeof source.validUntil === "string" ? source.validUntil.trim() : "";
  }
  return { ok: true, body };
}

export function memoryActionBody(action) {
  if (!ACTIONS.has(action)) return null;
  if (action === "edit") return null;
  return { action };
}

function label(map, key) {
  return map[key] || "";
}

export function presentMemory(row, goals) {
  if (!row || typeof row !== "object") return null;
  const titles = new Map((Array.isArray(goals) ? goals : []).map((goal) => [goal.id, goal.title]));
  const scopeRef = uuidOf(row.scopeRef);
  const expired = row.expired === true;
  const blocked = row.blocked === true;
  const status = row.status === "disabled" ? "disabled" : "active";
  let statusLabel = STATUS_LABELS.active;
  if (status === "disabled") statusLabel = STATUS_LABELS.disabled;
  else if (expired) statusLabel = STATUS_LABELS.expired;
  else if (blocked) statusLabel = STATUS_LABELS.conflict;
  const prior = Array.isArray(row.history)
    ? [...row.history].reverse().find((entry) => entry && entry.status === "invalid" && typeof entry.content === "string" && entry.content)
    : null;
  return {
    id: uuidOf(row.id),
    type: TYPES.has(row.type) ? row.type : "",
    typeLabel: label(TYPE_LABELS, row.type),
    content: typeof row.content === "string" ? row.content : "",
    sourceType: typeof row.sourceType === "string" ? row.sourceType : "",
    sourceLabel: label(SOURCE_LABELS, row.sourceType),
    confidence: typeof row.confidence === "string" ? row.confidence : "",
    confidenceLabel: label(CONFIDENCE_LABELS, row.confidence),
    status,
    statusLabel,
    expired,
    blocked,
    notice: typeof row.notice === "string" ? row.notice : "",
    revisedFrom: prior ? `原先记下的是：${prior.content}（已无效）` : "",
    scope: row.scope === "project" ? "project" : "user",
    scopeLabel: row.scope === "project" ? SCOPE_LABELS.project : SCOPE_LABELS.user,
    scopeRef,
    projectTitle: scopeRef ? titles.get(scopeRef) || "" : "",
    validUntil: typeof row.validUntil === "string" ? row.validUntil : "",
    createdAt: typeof row.createdAt === "string" ? row.createdAt : "",
    updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : "",
  };
}

export function presentMemories(payload, goals) {
  const rows = payload && Array.isArray(payload.memories) ? payload.memories : Array.isArray(payload) ? payload : [];
  const memories = rows.map((row) => presentMemory(row, goals)).filter(Boolean);
  const usable = memories.filter((row) => row.status === "active" && !row.expired && !row.blocked).length;
  const expired = memories.filter((row) => row.expired).length;
  const blocked = memories.filter((row) => row.blocked && !row.expired).length;
  let progress = "还没有用户级记忆。写下一句明确的事实，它只存在这个账号的云端。";
  if (memories.length && !expired && !blocked) progress = `${usable} 条在用，${memories.length - usable} 条已停用。`;
  if (memories.length && (expired || blocked)) {
    const parts = [`${usable} 条在用`];
    if (expired) parts.push(`${expired} 条已过期`);
    if (blocked) parts.push(`${blocked} 条有冲突`);
    const other = memories.length - usable - expired - blocked;
    if (other > 0) parts.push(`${other} 条已停用`);
    progress = `${parts.join("，")}。`;
  }
  return { memories, progress };
}

function element(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(document, id, action, label) {
  const node = element(document, "button", "ghost", label);
  node.type = "button";
  node.dataset.id = id;
  node.dataset.action = action;
  return node;
}

export function paintMemories(document, list, payload, goals) {
  const view = presentMemories(payload, goals);
  const cards = view.memories.map((row) => {
    const card = element(document, "article", "goal");
    card.dataset.memory = row.id;
    const meta = [row.typeLabel, row.sourceLabel, row.confidenceLabel, row.statusLabel, row.scopeLabel];
    if (row.projectTitle) meta.push(row.projectTitle);
    const when = (row.updatedAt || row.createdAt || "").slice(0, 10);
    if (when) meta.push(when);
    if (row.validUntil) meta.push(`有效期 ${row.validUntil.slice(0, 10)}`);
    card.append(
      element(document, "h3", "", row.content),
      element(document, "p", "meta", meta.filter(Boolean).join(" · ")),
    );
    if (row.notice) card.append(element(document, "p", "note", row.notice));
    if (row.revisedFrom) card.append(element(document, "p", "note", row.revisedFrom));
    if (row.id) {
      const actions = element(document, "div", "row");
      actions.append(
        button(document, row.id, "edit", "编辑"),
        button(document, row.id, "delete", "删除"),
        button(document, row.id, row.status === "disabled" ? "enable" : "disable", row.status === "disabled" ? "恢复使用" : "禁止使用"),
      );
      const note = element(document, "p", "note", "");
      note.dataset.note = row.id;
      card.append(actions, note);
    }
    return card;
  });
  list.replaceChildren(...cards);
  return view;
}

export function fillMemoryGoals(document, select, goals) {
  select.replaceChildren();
  const empty = element(document, "option", "", "选择目标");
  empty.value = "";
  select.append(empty);
  for (const goal of Array.isArray(goals) ? goals : []) {
    const id = uuidOf(goal && goal.id);
    if (!id) continue;
    const option = element(document, "option", "", typeof goal.title === "string" ? goal.title : "");
    option.value = id;
    select.append(option);
  }
}

function stayedOn(origin, response) {
  if (!response || !response.url) return true;
  try {
    return new URL(response.url).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

async function fetchJson(fetchImpl, url, init, origin) {
  let response;
  try {
    response = await fetchImpl(url, init);
  } catch {
    return null;
  }
  if (!stayedOn(origin, response)) return null;
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  return { status: response.status, body };
}

function interpret(sent) {
  const payload = sent?.body;
  if (!sent || !payload || payload.ok !== true) {
    return { ok: false, message: publicNote(payload?.message), status: sent?.status ?? 0 };
  }
  return {
    ok: true,
    status: sent.status,
    message: typeof payload.message === "string" ? publicNote(payload.message) : "",
    memories: Array.isArray(payload.memories) ? payload.memories : null,
    memory: payload.memory ?? null,
    deleted: payload.deleted === true,
  };
}

async function callMemory(fetchImpl, payOrigin, token, method, path, body) {
  const origin = payOriginOf(payOrigin);
  const session = memoryBearer(token);
  if (!origin || !session || typeof fetchImpl !== "function" || typeof path !== "string" || !path.startsWith("/api/core-agent/memories")) {
    return { ok: false, message: "网络错误，稍后重试", status: 0 };
  }
  if (body !== undefined && modelShaped(body)) return { ok: false, message: "模型回复不能把目标标成完成。", status: 0 };
  const headers = { accept: "application/json", authorization: `Bearer ${session}` };
  const init = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return interpret(await fetchJson(fetchImpl, `${origin}${path}`, init, origin));
}

export function loadMemories({ fetchImpl, payOrigin, token }) {
  return callMemory(fetchImpl, payOrigin, token, "GET", "/api/core-agent/memories");
}

export function createMemory({ fetchImpl, payOrigin, token, fields }) {
  const built = memoryCreateBody(fields);
  if (!built.ok) return Promise.resolve({ ...built, status: 0 });
  return callMemory(fetchImpl, payOrigin, token, "POST", "/api/core-agent/memories", built.body);
}

export function postMemoryAction({ fetchImpl, payOrigin, token, id, action, fields }) {
  const key = uuidOf(id);
  if (!key) return Promise.resolve({ ok: false, message: "没有这条记忆。", status: 0 });
  if (action === "edit") {
    const built = memoryEditBody(fields);
    if (!built.ok) return Promise.resolve({ ...built, status: 0 });
    return callMemory(fetchImpl, payOrigin, token, "POST", `/api/core-agent/memories/${key}`, built.body);
  }
  const body = memoryActionBody(action);
  if (!body) return Promise.resolve({ ok: false, message: "没有这项操作。", status: 0 });
  return callMemory(fetchImpl, payOrigin, token, "POST", `/api/core-agent/memories/${key}`, body);
}
