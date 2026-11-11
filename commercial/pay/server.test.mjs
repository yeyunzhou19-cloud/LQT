import assert from "node:assert/strict";
import test from "node:test";
import { handlePay } from "./server.mjs";
import { readPass } from "../pass.mjs";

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
  assert.equal(created.body.user.turns, 3);
  const again = handlePay("POST", "/api/auth/login", { email: "a@b.c", password: "long-enough" }, "");
  assert.equal(again.body.ok, true);
  const phone = handlePay("POST", "/api/auth/code", { phone: "13800138000", code: "123456" }, "");
  assert.equal(phone.body.ok, true);
  assert.equal(handlePay("POST", "/api/auth/code", { phone: "12", code: "1" }, "").status, 400);
});

test("a signed-in user gets three turns, then the quota gate closes", () => {
  const created = handlePay("POST", "/api/auth/register", { email: "quota@b.c", password: "long-enough" }, "");
  const authorization = `Bearer ${created.body.token}`;
  for (let i = 0; i < 3; i += 1) {
    const opened = handlePay("POST", "/api/cloud/tasks", { messages: [{ role: "user", content: "hi" }] }, authorization);
    assert.equal(opened.body.ok, true);
    const settled = handlePay("POST", `/api/cloud/tasks/${opened.body.task.id}/settle`, { text: "ok" }, authorization);
    assert.equal(settled.body.task.status, "done");
  }
  const refused = handlePay("POST", "/api/cloud/tasks", { messages: [] }, authorization);
  assert.equal(refused.body.ok, false);
  assert.equal(refused.body.total, 0);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 0);
  const order = handlePay("POST", "/api/orders", { packageId: "p70" }, authorization);
  assert.equal(order.body.order.status, "pending");
  assert.equal(order.body.order.accountId, created.body.user.id);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.total, 0);
  assert.equal(handlePay("POST", "/api/chat", { messages: [] }, authorization).status, 404);
});

test("an opened task can carry a pass that does not include the phone", () => {
  process.env.LINGQITU_PASS_SECRET = "test-pass-secret";
  const created = handlePay("POST", "/api/auth/code", { phone: "13800138000", code: "123456" }, "");
  const authorization = `Bearer ${created.body.token}`;
  const opened = handlePay("POST", "/api/cloud/tasks", { messages: [{ role: "user", content: "hi" }] }, authorization);
  assert.equal(opened.body.task.title, "hi");
  const pass = readPass("test-pass-secret", opened.body.pass);
  assert.equal(pass.uid, created.body.user.id);
  assert.equal(pass.tid, opened.body.task.id);
  assert.equal(opened.body.pass.includes("13800138000"), false);
});
