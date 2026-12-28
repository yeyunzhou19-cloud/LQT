import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { dailyUsage } from "../model-gateway/report.mjs";
import { handlePay } from "./server.mjs";

const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
const home = readFileSync(new URL("../../site/index.html", import.meta.url), "utf8");
const terms = readFileSync(new URL("../../site/terms/index.html", import.meta.url), "utf8");
const expected = [
  ["p70", "70.00", 70],
  ["p140", "140.00", 140],
  ["p700", "700.00", 700],
  ["p1400", "1400.00", 1400],
];

test("packages, site copy and closed checkout stay on the coded 70/140/700/1400 prices", () => {
  assert.match(server, /const PAYMENTS_OPEN = false;/);
  const catalog = handlePay("GET", "/api/packages", {}, "");
  assert.equal(catalog.body.payments, false);
  assert.deepEqual(catalog.body.packages.map((item) => [item.id, item.amount, item.quota, item.currency, item.kind]),
    expected.map(([id, amount, quota]) => [id, amount, quota, "CNY", "credit"]));
  for (const [, amount, quota] of expected) {
    assert.equal(Number(amount), quota);
    assert.match(home, new RegExp(String(quota) + "<small>元</small>"));
  }
  assert.match(home, /现有额度是 70、140、700、1400 点，购买尚未开放。/);
  assert.match(terms, /现有额度是 70、140、700、1400 元对应的 70、140、700、1400 次对话。购买尚未开放。/);
  assert.doesNotMatch(home + terms + server, /200 元|800 元|1500 元|p200|p800|p1500/);
  assert.equal(handlePay("POST", "/api/pay", {}, "").status, 404);
  assert.equal(handlePay("POST", "/api/alipay", {}, "").status, 404);
});

test("a closed checkout order stays pending and supplier usage does not rewrite quota", () => {
  const email = "consistency@example.invalid";
  const mail = handlePay("POST", "/api/auth/email-code", { email, purpose: "register" }, "", Date.now(), { mail: true });
  const code = mail.mail.text.match(/验证码：(\d{6})/)[1];
  const created = handlePay("POST", "/api/auth/register", { email, code, agreed: true, password: "fixture-only" }, "");
  const auth = "Bearer " + created.body.token;
  const placed = handlePay("POST", "/api/orders", { packageId: "p70" }, auth);
  assert.equal(placed.body.order.status, "pending");
  assert.equal(placed.body.order.amount, "70.00");
  assert.equal(placed.body.order.granted, undefined);
  assert.equal(handlePay("GET", "/api/board", {}, auth).body.turns, 0);
  const snapshot = {
    tasks: [["t1", { userId: created.body.user.id, hold: 0, charged: 1 }]],
    modelUsage: [["u1", { userId: created.body.user.id, startedAt: Date.now(), billingTaskId: "t1",
      provider: "openai", model: "gpt-fixture", status: "completed", estimate: null }]],
    usersById: [[created.body.user.id, { turns: 0, total: 0 }]],
  };
  const before = structuredClone(snapshot.usersById);
  dailyUsage(snapshot);
  assert.deepEqual(snapshot.usersById, before);
  assert.equal(handlePay("GET", "/api/board", {}, auth).body.turns, 0);
});
