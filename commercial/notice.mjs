/** Email notices for one account when a goal or task is completed, failed, or waiting for approval.
 * The record is the audit row's `notify` object. `delivered` becomes true only after `sendMail` accepts it.
 * The text is the item's title. Secrets, desktop tokens, model ids, and user-level memory are left out. */

import { COMPANY_CATALOG } from "./company-catalog.mjs";
import { writeAudit } from "./authorization.mjs";
import { isMailAddress, sendMail } from "./mail.mjs";
import { isRetained } from "./retention.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = new Set(["completed", "failed", "needs_approval"]);
const STATUS_KIND = {
  goal: { completed: "completed" },
  task: { completed: "completed", failed: "failed", waiting_approval: "needs_approval" },
};
const SUBJECTS = {
  completed: "灵启途：已经完成",
  failed: "灵启途：没有完成",
  needs_approval: "灵启途：待审批",
};
const MODEL_WORDS = [
  ...COMPANY_CATALOG.flatMap((row) => [row.id, row.label]),
  "lingqitu-us",
  "claude",
  "codex",
  "gemini",
  "grok",
  "openai",
];
const SENDING = new Set();

function stamp(now) {
  return new Date(typeof now === "number" ? now : Date.now()).toISOString();
}

function targetOf(ref) {
  const match = /^(goal|task):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(String(ref ?? ""));
  if (!match) return null;
  return { subject: match[1].toLowerCase(), id: match[2].toLowerCase() };
}

function ownedTitle(tables, ownerUserId, subject, id) {
  const table = subject === "goal" ? tables.goals : tables.coreTasks;
  const row = table?.get(id);
  if (!row || row.ownerUserId !== ownerUserId || isRetained(row) || typeof row.title !== "string") return "";
  return row.title;
}

function memorySecrets(tables, userId) {
  const found = [];
  const secret = /(?:\b(?:bearer|token|secret|password|api[_-]?key)\b\s*[:=]\s*\S{4,}|\bbearer\s+[a-z0-9._~+/-]{12,}|sk-[a-z0-9]{8,})/i;
  for (const row of tables.coreMemories?.values?.() ?? []) {
    if (!row || row.ownerUserId !== userId || typeof row.content !== "string" || !row.content) continue;
    if (secret.test(row.content) || /^[A-Za-z0-9_-]{43,}$/.test(row.content.trim()) || /^[0-9a-f]{32,}$/i.test(row.content.trim())) {
      found.push(row.content);
    }
  }
  return found;
}

function stripLiteral(text, word) {
  if (!word) return text;
  return text.replace(new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "");
}

function scrubTitle(title, secrets) {
  let text = typeof title === "string" ? title : "";
  for (const secret of secrets) if (secret) text = text.split(secret).join("");
  text = text.replace(/(?:\b(?:bearer|token|secret|password|api[_-]?key)\b\s*[:=]\s*\S{4,}|\bbearer\s+[a-z0-9._~+/-]{12,}|sk-[a-z0-9]{8,})/gi, "");
  text = text.replace(/[A-Za-z0-9_-]{43,}/g, "");
  text = text.replace(/\b[0-9a-f]{32,}\b/gi, "");
  for (const word of MODEL_WORDS) text = stripLiteral(text, word);
  return text.replace(/\s+/g, " ").trim();
}

function sentence(subject, kind, title) {
  const name = subject === "goal" ? "目标" : "任务";
  const outcome = kind === "completed" ? "已经完成" : kind === "failed" ? "没有完成" : "正在等待审批";
  if (!title) return `你有一${name === "目标" ? "个" : "项"}${name}${outcome}。`;
  return `你的${name}「${title}」${outcome}。`;
}

function noticeText(tables, row) {
  const kind = row.notify?.kind;
  if (!KINDS.has(kind)) return null;
  const target = targetOf(row.targetRef);
  const subjectName = target?.subject ?? "task";
  const title = target ? scrubTitle(ownedTitle(tables, row.ownerUserId, target.subject, target.id), memorySecrets(tables, row.ownerUserId)) : "";
  return {
    subjectName,
    title,
    subject: SUBJECTS[kind],
    text: `${sentence(subjectName, kind, title)}\n\n灵启途 https://vgyryo.com/`,
  };
}

export function recordSubjectOutcome(tables, userId, subject, id, status, now) {
  const decision = STATUS_KIND[subject]?.[status];
  if (!decision || typeof userId !== "string" || !userId || typeof id !== "string" || !UUID.test(id)) return null;
  if (!tables.coreAudit) tables.coreAudit = new Map();
  return writeAudit(tables, {
    id: crypto.randomUUID(),
    ownerUserId: userId,
    actorRef: `user:${userId}`,
    targetRef: `${subject}:${id.toLowerCase()}`,
    capability: "",
    action: decision,
    resourceScope: "",
    decision,
    timestamp: stamp(now),
    correlationId: crypto.randomUUID(),
    notifyKind: decision,
  });
}

export function listNotices(tables, userId) {
  const notices = [];
  if (!userId || !tables?.coreAudit || typeof tables.coreAudit.values !== "function") return notices;
  for (const row of tables.coreAudit.values()) {
    if (!row || row.ownerUserId !== userId || isRetained(row) || row.notify?.channel !== "email" || !KINDS.has(row.notify.kind)) continue;
    const viewed = noticeText(tables, row);
    notices.push({
      id: row.id,
      channel: "email",
      delivered: row.notify.delivered === true,
      kind: row.notify.kind,
      at: row.timestamp,
      subject: viewed?.subjectName ?? "task",
      title: viewed?.title ?? "",
    });
  }
  notices.sort((a, b) => String(b.at).localeCompare(String(a.at)) || String(a.id).localeCompare(String(b.id)));
  return notices;
}

/** Sends each undelivered notice for this account. A refusal or a missing mailer leaves `delivered` false. */
export async function deliverAccountNotices(tables, user, mailer, send = sendMail) {
  if (!user || typeof user.id !== "string" || !user.id) return;
  if (!mailer?.settings || !isMailAddress(mailer.from) || !isMailAddress(user.email)) return;
  const table = tables?.coreAudit;
  if (!table || typeof table.values !== "function") return;
  for (const row of table.values()) {
    if (!row || row.ownerUserId !== user.id || isRetained(row)) continue;
    const notify = row.notify;
    if (!notify || notify.channel !== "email" || notify.delivered === true || !KINDS.has(notify.kind)) continue;
    if (SENDING.has(row.id)) continue;
    const message = noticeText(tables, row);
    if (!message) continue;
    SENDING.add(row.id);
    try {
      await send(mailer.settings, {
        from: mailer.from,
        fromName: "灵启途",
        to: user.email,
        subject: message.subject,
        text: message.text,
      });
      notify.delivered = true;
    } catch {
      notify.delivered = false;
    } finally {
      SENDING.delete(row.id);
    }
  }
}
