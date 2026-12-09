/** Read-only activity timeline for the signed-in account.
 * Rows come from GET /api/core-agent/activity: execution evidence, approval
 * decisions, and whether the email notice was delivered. */

import { payOriginOf, publicNote, sessionToken } from "./pay.js";

const DESKTOP_TOKEN = /^[A-Za-z0-9_-]{43}$/;

const DECISIONS = {
  completed: "已完成",
  failed: "未完成",
  needs_approval: "待审批",
  rejected: "已拒绝",
  refused: "未允许",
  cancelled: "已取消",
  blocked: "已阻塞",
  offline: "本地离线",
  running: "执行中",
  verifying: "待验证",
  paused: "已暂停",
};
const ACTIONS = {
  read: "读取",
  delete: "删除",
  converse: "对话",
  send: "对外发送",
  spend: "花钱",
  work: "执行",
  run: "运行",
  cancel: "停止",
  recover: "恢复",
  completed: "完成",
  failed: "未完成",
  needs_approval: "待审批",
};
const EMPTY = "还没有执行或审批记录。";

export function activityBearer(value) {
  const session = sessionToken(value);
  if (session) return session;
  return typeof value === "string" && DESKTOP_TOKEN.test(value) ? value : "";
}

function label(map, key) {
  return map[key] || "";
}

function evidenceLine(evidence) {
  if (!evidence || typeof evidence !== "object") return "";
  const tools = Number(evidence.okToolCalls) || 0;
  const commands = Number(evidence.commands) || 0;
  const files = Array.isArray(evidence.filesChanged) ? evidence.filesChanged.length : 0;
  if (!tools && !commands && !files) return "";
  return `工具成功 ${tools} 次，命令 ${commands} 条，文件 ${files} 个`;
}

function deliveryOf(notify) {
  if (!notify || notify.channel !== "email") return { text: "没有邮件通知", delivered: "" };
  if (notify.delivered === true) return { text: "邮件通知：已送达", delivered: "true" };
  return { text: "邮件通知：未送达", delivered: "false" };
}

export function presentActivity(events) {
  const rows = Array.isArray(events) ? events : [];
  const items = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const delivery = deliveryOf(row.notify);
    items.push({
      id: typeof row.id === "string" ? row.id : "",
      at: typeof row.at === "string" ? row.at : "",
      actor: row.actor === "桌面" || row.actor === "网页" ? row.actor : "账号",
      actionLabel: label(ACTIONS, row.action) || "记录",
      decision: typeof row.decision === "string" ? row.decision : "",
      decisionLabel: label(DECISIONS, row.decision) || "已记录",
      verified: row.verified === true,
      evidence: evidenceLine(row.evidence),
      delivery: delivery.text,
      delivered: delivery.delivered,
    });
  }
  return {
    events: items,
    progress: items.length ? `${items.length} 条记录。` : EMPTY,
  };
}

function element(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function paintActivity(document, list, events) {
  const view = presentActivity(events);
  list.replaceChildren(...view.events.map((row) => {
    const card = element(document, "article", "piece");
    if (row.id) card.dataset.activity = row.id;
    if (row.decision) card.dataset.decision = row.decision;
    if (row.delivered) card.dataset.delivered = row.delivered;
    const when = row.at ? row.at.slice(0, 16).replace("T", " ") : "";
    const meta = [when, row.actor, row.actionLabel, row.decisionLabel, row.delivery].filter(Boolean);
    card.append(element(document, "h3", "", row.decisionLabel), element(document, "p", "meta", meta.join(" · ")));
    if (row.evidence) card.append(element(document, "p", "block", row.evidence));
    if (row.verified) card.append(element(document, "p", "quiet", "执行证据已核对"));
    return card;
  }));
  return view;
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
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

export function loadActivity({ fetchImpl, payOrigin, token }) {
  const origin = payOriginOf(payOrigin);
  const session = activityBearer(token);
  if (!origin || !session || typeof fetchImpl !== "function") {
    return Promise.resolve({ ok: false, message: "网络错误，稍后重试", status: 0, events: [] });
  }
  return fetchJson(fetchImpl, `${origin}/api/core-agent/activity`, {
    method: "GET",
    headers: { accept: "application/json", authorization: `Bearer ${session}` },
  }, origin).then((sent) => {
    const payload = sent?.body;
    if (!sent || !payload || payload.ok !== true || !Array.isArray(payload.events)) {
      return { ok: false, message: publicNote(payload?.message), status: sent?.status ?? 0, events: [] };
    }
    return { ok: true, status: sent.status, events: payload.events, message: "" };
  });
}
