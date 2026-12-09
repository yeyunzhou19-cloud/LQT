/** A confirmed spend debits one already-granted quota unit.
 * A confirmed send mails only this account's address through the supplied mailer.
 * Neither call opens a payment. A repeated call for the same task does not do the work again. */

import { isMailAddress, sendMail } from "./mail.mjs";
import { freezeBalance, refreshBalance, settleBalance } from "./quota.mjs";

const GRANTED_UNIT = 1;
const TITLE_MAX = 80;
const SUBJECT = "灵启途：对外发送";
const inflight = new Map();

function effectsOf(tables) {
  if (!tables.coreEffects) tables.coreEffects = new Map();
  return tables.coreEffects;
}

function effectKey(userId, taskId, action) {
  if (typeof userId !== "string" || !userId || typeof taskId !== "string" || !taskId) return "";
  return `${userId}:${taskId}:${action}`;
}

function scrubTitle(value) {
  if (typeof value !== "string") return "";
  const stripped = value
    .replace(/(?:\b(?:bearer|token|secret|password|api[_-]?key)\b\s*[:=]\s*\S{4,}|\bbearer\s+[a-z0-9._~+/-]{12,}|sk-[a-z0-9]{8,})/gi, "")
    .replace(/[A-Za-z0-9_-]{43,}/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return [...stripped].slice(0, TITLE_MAX).join("");
}

function evidence() {
  return { toolCalls: 1, okToolCalls: 1, commands: 0, filesChanged: [] };
}

function remembered(table, key) {
  const prior = table.get(key);
  if (!prior?.applied) return null;
  return { ok: true, repeated: true, evidence: prior.evidence };
}

/** Debits one granted unit from `user`. No remaining quota leaves the balance unchanged. */
export function debitGrantedQuota(tables, user, taskId, now) {
  const table = effectsOf(tables);
  const key = effectKey(user?.id, taskId, "spend");
  if (!key) return { ok: false, reason: "quota" };
  const prior = remembered(table, key);
  if (prior) return prior;
  if (!user || refreshBalance(user, now) < GRANTED_UNIT) return { ok: false, reason: "quota" };
  const frozen = freezeBalance(user, GRANTED_UNIT, now);
  if (!frozen.ok) return { ok: false, reason: "quota" };
  if (settleBalance(user, frozen.parts, GRANTED_UNIT, now) !== GRANTED_UNIT) return { ok: false, reason: "quota" };
  const row = {
    id: key,
    ownerUserId: user.id,
    taskId,
    action: "spend",
    amount: GRANTED_UNIT,
    applied: true,
    at: new Date(now).toISOString(),
    evidence: evidence(),
  };
  table.set(key, row);
  return { ok: true, repeated: false, evidence: row.evidence };
}

function mailBody(task) {
  const title = scrubTitle(task?.title);
  const sentence = title ? `你的任务「${title}」已对外发送。` : "你有一项任务已对外发送。";
  return `${sentence}\n\n灵启途 https://vgyryo.com/`;
}

async function sendOnce(table, key, user, task, mailer, now, send) {
  const prior = remembered(table, key);
  if (prior) return prior;
  if (!isMailAddress(user?.email) || !mailer?.settings || !isMailAddress(mailer.from)) return { ok: false, reason: "mail" };
  try {
    await send(mailer.settings, {
      from: mailer.from,
      fromName: "灵启途",
      to: user.email,
      subject: SUBJECT,
      text: mailBody(task),
    });
  } catch {
    return { ok: false, reason: "mail" };
  }
  const again = remembered(table, key);
  if (again) return again;
  const row = {
    id: key,
    ownerUserId: user.id,
    taskId: task.id,
    action: "send",
    applied: true,
    at: new Date(now).toISOString(),
    evidence: evidence(),
  };
  table.set(key, row);
  return { ok: true, repeated: false, evidence: row.evidence };
}

/** Mails the approved task title to `user.email`. The mailer must accept it. */
export async function deliverTaskSend(tables, user, task, mailer, now, send = sendMail) {
  const table = effectsOf(tables);
  const key = effectKey(user?.id, task?.id, "send");
  if (!key) return { ok: false, reason: "mail" };
  const prior = remembered(table, key);
  if (prior) return prior;
  const pending = inflight.get(key);
  if (pending) return pending;
  const run = sendOnce(table, key, user, task, mailer, now, send).finally(() => {
    if (inflight.get(key) === run) inflight.delete(key);
  });
  inflight.set(key, run);
  return run;
}
