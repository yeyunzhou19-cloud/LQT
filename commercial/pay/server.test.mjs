import assert from "node:assert/strict";
import test from "node:test";
import { credit, handlePay } from "./server.mjs";
import { readPass, signUsage } from "../pass.mjs";

process.env.LINGQITU_PASS_SECRET = "test-pass-secret";
const usageReport = (uid, tid, ok, tokens) => ({ report: signUsage("test-pass-secret", { uid, tid, ok, usage: { prompt_tokens: tokens, completion_tokens: 0 } }) });

test("catalog stays the one-time packages and checkout stays closed", () => {
  const catalog = handlePay("GET", "/api/packages", {}, "");
  assert.deepEqual(catalog.body.packages.map((item) => item.id), ["p70", "p99", "p140", "p700"]);
  assert.equal(catalog.body.payments, false);
  assert.equal(handlePay("POST", "/api/alipay", {}, "").status, 404);
  assert.equal(handlePay("POST", "/api/pay", {}, "").status, 404);
  assert.equal(handlePay("GET", "/api/alipay/notify", {}, "").status, 404);
});

test("a local order stays pending and an Alipay notify does not pay it", () => {
  const account = handlePay("POST", "/api/accounts", { clientId: "desk_1" }, "");
  const again = handlePay("POST", "/api/accounts", { clientId: "desk_1" }, "");
  assert.equal(again.body.account.id, account.body.account.id);
  const placed = handlePay("POST", "/api/orders", { accountId: account.body.account.id, packageId: "p70" }, "");
  assert.equal(placed.body.ok, true);
  assert.equal(placed.body.order.status, "pending");
  assert.equal(placed.body.payUrl, undefined);
  const notify = handlePay("POST", "/api/alipay/notify", { out_trade_no: placed.body.order.id, trade_status: "TRADE_SUCCESS", sign: "nope" }, "");
  assert.equal(notify.body, "failure");
  assert.equal(handlePay("GET", `/api/orders/${placed.body.order.id}`, {}, "").status, 404);
});

test("a signed-in order uses the session user and is hidden without that bearer", () => {
  const created = handlePay("POST", "/api/auth/register", { email: "buyer@b.c", password: "long-enough" }, "");
  const authorization = `Bearer ${created.body.token}`;
  const placed = handlePay("POST", "/api/orders", { packageId: "p140" }, authorization);
  assert.equal(placed.body.order.accountId, created.body.user.id);
  assert.equal(placed.body.order.status, "pending");
  assert.equal(placed.body.payUrl, undefined);
  assert.equal(handlePay("POST", "/api/orders", { accountId: created.body.user.id, packageId: "p99" }, authorization).body.ok, true);
  assert.equal(handlePay("POST", "/api/orders", { accountId: "someone-else", packageId: "p70" }, authorization).status, 400);
  assert.equal(handlePay("GET", `/api/orders/${placed.body.order.id}`, {}, authorization).body.order.status, "pending");
  assert.equal(handlePay("GET", `/api/orders/${placed.body.order.id}`, {}, "").status, 404);
  assert.equal(handlePay("GET", "/api/auth/me", {}, authorization).body.user.id, created.body.user.id);
});

test("an Alipay notify that does not verify is failure and does not add turns", () => {
  const created = handlePay("POST", "/api/auth/register", { email: "notify@b.c", password: "long-enough" }, "");
  const authorization = `Bearer ${created.body.token}`;
  const before = handlePay("GET", "/api/board", {}, authorization).body;
  const notify = handlePay("POST", "/api/alipay/notify", {
    out_trade_no: "probe", total_amount: "70.00", trade_status: "TRADE_SUCCESS", sign: "not-a-signature",
  }, "");
  assert.equal(notify.status, 200);
  assert.equal(notify.type, "text");
  assert.equal(notify.body, "failure");
  const after = handlePay("GET", "/api/board", {}, authorization).body;
  assert.equal(after.turns, before.turns);
  assert.equal(after.total, before.total);
  assert.notEqual(notify.body, "success");
});

test("email register then login, and a China phone code, mint a session", () => {
  const created = handlePay("POST", "/api/auth/register", { email: "a@b.c", password: "long-enough" }, "");
  assert.equal(created.body.ok, true);
  assert.equal(created.body.user.turns, 0);
  assert.equal(created.body.user.total, 0);
  const again = handlePay("POST", "/api/auth/login", { email: "a@b.c", password: "long-enough" }, "");
  assert.equal(again.body.ok, true);
  const phone = handlePay("POST", "/api/auth/code", { phone: "13800138000", code: "123456" }, "");
  assert.equal(phone.body.ok, true);
  assert.equal(handlePay("POST", "/api/auth/code", { phone: "12", code: "1" }, "").status, 400);
});

test("a new account gets no quota and cannot open a task", () => {
  const created = handlePay("POST", "/api/auth/register", { email: "quota@b.c", password: "long-enough" }, "");
  const authorization = `Bearer ${created.body.token}`;
  const refused = handlePay("POST", "/api/cloud/tasks", { messages: [{ role: "user", content: "hi" }] }, authorization);
  assert.equal(refused.body.ok, false);
  assert.equal(refused.body.pass, undefined);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 0);
  const order = handlePay("POST", "/api/orders", { packageId: "p70" }, authorization);
  assert.equal(order.body.order.status, "pending");
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.total, 0);
  assert.equal(handlePay("POST", "/api/chat", { messages: [] }, authorization).status, 404);
});

test("opening a task freezes quota, and only a signed US report charges or refunds it", () => {
  const created = handlePay("POST", "/api/auth/code", { phone: "13800138000", code: "123456" }, "");
  const authorization = `Bearer ${created.body.token}`;
  const uid = created.body.user.id;
  assert.equal(credit(uid, 2), true);
  const open = () => handlePay("POST", "/api/cloud/tasks", { messages: [{ role: "user", content: "hi" }] }, authorization);
  const turns = () => handlePay("GET", "/api/board", {}, authorization).body.turns;

  const answered = open();
  assert.equal(answered.body.task.title, "hi");
  assert.equal(answered.body.turns, 1);
  const pass = readPass("test-pass-secret", answered.body.pass);
  assert.equal(pass.uid, uid);
  assert.equal(pass.tid, answered.body.task.id);
  assert.equal(answered.body.pass.includes("13800138000"), false);
  assert.equal(handlePay("POST", `/api/cloud/tasks/${pass.tid}/settle`, { text: "好" }, authorization).body.task.status, "done");
  assert.equal(turns(), 1);
  assert.equal(handlePay("POST", "/api/cloud/usage", { report: "forged.sig" }, "").status, 401);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport("someone-else", pass.tid, true, 10), "").status, 404);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(uid, pass.tid, true, 10), "").status, 200);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(uid, pass.tid, false, 0), "").status, 409);
  assert.equal(turns(), 1);

  const failed = open();
  assert.equal(failed.body.turns, 0);
  assert.equal(open().body.ok, false);
  handlePay("POST", "/api/cloud/usage", usageReport(uid, failed.body.task.id, false, 0), "");
  assert.equal(turns(), 1);
});

test("a hold that the US never reports is released after the pass and its grace run out", () => {
  const created = handlePay("POST", "/api/auth/register", { email: "stale@b.c", password: "long-enough" }, "");
  const authorization = `Bearer ${created.body.token}`;
  credit(created.body.user.id, 1);
  const opened = handlePay("POST", "/api/cloud/tasks", { messages: [{ role: "user", content: "hi" }] }, authorization, 0);
  assert.equal(opened.body.turns, 0);
  assert.equal(handlePay("GET", "/api/board", {}, authorization, 5 * 60 * 1000).body.turns, 0);
  assert.equal(handlePay("GET", "/api/board", {}, authorization, 16 * 60 * 1000).body.turns, 1);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(created.body.user.id, opened.body.task.id, true, 10), "").status, 409);
});
