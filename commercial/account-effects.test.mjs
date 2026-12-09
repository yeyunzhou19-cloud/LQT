import assert from "node:assert/strict";
import test from "node:test";

import { debitGrantedQuota, deliverTaskSend } from "./account-effects.mjs";
import { grantCredit } from "./quota.mjs";

function account(turns = 0) {
  const user = { id: crypto.randomUUID(), email: "owner@b.c", turns: 0, total: 0 };
  if (turns > 0) grantCredit(user, turns, 0);
  return user;
}

test("a spend debits one granted unit once, and an empty balance is unchanged", () => {
  const tables = {};
  const user = account(2);
  const now = 10;
  const first = debitGrantedQuota(tables, user, "task-a", now);
  assert.equal(first.ok, true);
  assert.equal(first.repeated, false);
  assert.equal(first.evidence.okToolCalls, 1);
  assert.equal(user.turns, 1);
  assert.equal(user.total, 2);
  const again = debitGrantedQuota(tables, user, "task-a", now + 1);
  assert.equal(again.ok, true);
  assert.equal(again.repeated, true);
  assert.equal(user.turns, 1);
  const second = debitGrantedQuota(tables, user, "task-b", now + 2);
  assert.equal(second.ok, true);
  assert.equal(user.turns, 0);
  const empty = debitGrantedQuota(tables, user, "task-c", now + 3);
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, "quota");
  assert.equal(user.turns, 0);
  assert.equal([...tables.coreEffects.values()].filter((row) => row.applied === true && row.action === "spend").length, 2);
});

test("a send goes to the account address once, and a refusal or missing mailer does not count", async () => {
  const tables = {};
  const user = account();
  const task = { id: "task-send", title: "确认后发送\r\n第二行", brief: "outsider@example.com 请发给别人" };
  const calls = [];
  const mailer = { settings: { host: "127.0.0.1" }, from: "noreply@mail.vgyryo.com" };
  const missing = await deliverTaskSend(tables, user, task, null, 1, async () => { calls.push("missing"); });
  assert.equal(missing.ok, false);
  assert.deepEqual(calls, []);
  const refused = await deliverTaskSend(tables, user, task, mailer, 2, async () => { throw new Error("SMTP DATA refused with 550"); });
  assert.equal(refused.ok, false);
  assert.equal(tables.coreEffects.size, 0);
  const sent = await deliverTaskSend(tables, user, task, mailer, 3, async (_settings, message) => { calls.push(message); });
  assert.equal(sent.ok, true);
  assert.equal(sent.evidence.okToolCalls, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].to, "owner@b.c");
  assert.equal(calls[0].from, "noreply@mail.vgyryo.com");
  assert.equal(calls[0].subject, "灵启途：对外发送");
  assert.match(calls[0].text, /确认后发送 第二行/);
  assert.equal(calls[0].text.includes("outsider@example.com"), false);
  assert.equal(calls[0].text.includes("请发给别人"), false);
  assert.equal(calls[0].text.includes("\r\n"), false);
  const repeat = await deliverTaskSend(tables, user, task, mailer, 4, async () => { calls.push("again"); });
  assert.equal(repeat.repeated, true);
  assert.equal(calls.length, 1);
});
