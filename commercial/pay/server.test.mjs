import assert from "node:assert/strict";
import { createSign, createVerify, generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alipayCredentials, alipayPublicKey, alipayRequestSignContent, alipaySignContent } from "../alipay.mjs";
import { newKeyPair, privateKey, publicKey, readPass, signAwake, signUsage } from "../pass.mjs";
import { createDomesticMedia, createMockMedia } from "../domestic-video.mjs";
import { LOCAL_SCREENSHOT_NOTICE, UNPAID_LOCAL } from "../local-execution.mjs";
import { NOD_REFUSED } from "../nod.mjs";
import { UNPAID_CHAT, UNPAID_ENGINE, UNPAID_VIDEO } from "../payment-gate.mjs";
import { accountComputerKept, completeAccountDelete, credit, grantPack, handleDesktopModel, handleDomesticChat, handleDomesticVideo, handlePay, loadPayState, payAlipay, payConfigProblems, payMail, savePayState, tickAccountComputers, usDeleteOrigin } from "./server.mjs";
import { alipayPagePayUrl } from "../../site/public/app/pay.js";

const TEST_CODES = { testPhoneCodes: true };
const MAIL = { mail: true };
let clock = Date.now();

/** Each call gets a fresh minute so the resend limit never trips across tests. */
function mailedCode(email, purpose) {
  clock += 2 * 60 * 60 * 1000;
  const asked = handlePay("POST", "/api/auth/email-code", { email, purpose }, "", clock, MAIL);
  assert.equal(asked.status, 200);
  return asked.mail?.text.match(/验证码：(\d{6})/)?.[1];
}

function signUp(email, password = "long-enough") {
  const code = mailedCode(email, "register");
  return handlePay("POST", "/api/auth/register", { email, password, code, agreed: true }, "", clock);
}

const shenzhen = newKeyPair();
const us = newKeyPair();
process.env.LINGQITU_PASS_SIGNING_KEY = shenzhen.privateKey;
process.env.LINGQITU_USAGE_VERIFY_KEY = us.publicKey;
const passKey = publicKey(shenzhen.publicKey);
const usageReport = (uid, tid, ok, tokens, n = 0) => ({ report: signUsage(privateKey(us.privateKey), { uid, tid, n, ok, usage: { prompt_tokens: tokens, completion_tokens: 0 } }) });

test("catalog stays the one-time packages and checkout stays closed", () => {
  const catalog = handlePay("GET", "/api/packages", {}, "");
  assert.deepEqual(catalog.body.packages.map((item) => item.id), ["p70", "p140", "p700", "p1400"]);
  assert.deepEqual(catalog.body.packages.map((item) => [item.title, item.amount, item.currency, item.quota, item.kind]), [
    ["灵启途套餐 70", "70.00", "CNY", 70, "credit"],
    ["灵启途套餐 140", "140.00", "CNY", 140, "credit"],
    ["灵启途套餐 700", "700.00", "CNY", 700, "credit"],
    ["灵启途套餐 1400", "1400.00", "CNY", 1400, "credit"],
  ]);
  assert.equal(catalog.body.payments, false);
  assert.match(readFileSync(new URL("./server.mjs", import.meta.url), "utf8"), /const PAYMENTS_OPEN = false;/);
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
  const created = signUp("buyer@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const placed = handlePay("POST", "/api/orders", { packageId: "p140" }, authorization);
  assert.equal(placed.body.order.accountId, created.body.user.id);
  assert.equal(placed.body.order.status, "pending");
  assert.equal(placed.body.payUrl, undefined);
  assert.equal(handlePay("POST", "/api/orders", { accountId: created.body.user.id, packageId: "p1400" }, authorization).body.ok, true);
  assert.equal(handlePay("POST", "/api/orders", { accountId: "someone-else", packageId: "p70" }, authorization).status, 400);
  assert.equal(handlePay("GET", `/api/orders/${placed.body.order.id}`, {}, authorization).body.order.status, "pending");
  assert.equal(handlePay("GET", `/api/orders/${placed.body.order.id}`, {}, "").status, 404);
  assert.equal(handlePay("GET", "/api/auth/me", {}, authorization).body.user.id, created.body.user.id);
});

test("an Alipay notify that does not verify is failure and does not add turns", () => {
  const created = signUp("notify@b.c");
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
  const created = signUp("a@b.c");
  assert.equal(created.body.ok, true);
  assert.equal(created.body.user.turns, 0);
  assert.equal(created.body.user.total, 0);
  const again = handlePay("POST", "/api/auth/login", { email: "a@b.c", password: "long-enough" }, "");
  assert.equal(again.body.ok, true);
  const phone = handlePay("POST", "/api/auth/code", { phone: "13800138000", code: "123456" }, "", Date.now(), TEST_CODES);
  assert.equal(phone.body.ok, true);
  assert.equal(handlePay("POST", "/api/auth/code", { phone: "12", code: "1" }, "", Date.now(), TEST_CODES).status, 400);
});

test("without the local test switch, any phone code is refused and nobody is signed in", () => {
  const refused = handlePay("POST", "/api/auth/code", { phone: "13800138000", code: "123456" }, "");
  assert.equal(refused.status, 404);
  assert.equal(refused.body.token, undefined);
  assert.deepEqual(handlePay("GET", "/api/health", {}, ""), { status: 200, body: { ok: true, mail: false } });
});

test("registering needs the code mailed to that address, and the code works once", () => {
  assert.equal(handlePay("POST", "/api/auth/email-code", { email: "code@b.c", purpose: "register" }, "").status, 503);
  assert.equal(handlePay("POST", "/api/auth/register", { email: "nocode@b.c", password: "long-enough", agreed: true }, "").body.message, "验证码不对或已过期");
  const code = mailedCode("Code@B.c", "register");
  assert.match(code, /^\d{6}$/);
  const wrong = code === "000000" ? "111111" : "000000";
  assert.equal(handlePay("POST", "/api/auth/register", { email: "code@b.c", password: "long-enough", code: wrong, agreed: true }, "", clock).status, 400);
  assert.equal(handlePay("POST", "/api/auth/register", { email: "code@b.c", password: "short", code, agreed: true }, "", clock).body.message, "密码至少 8 位");
  assert.equal(handlePay("POST", "/api/auth/register", { email: "code@b.c", password: "long-enough", code, agreed: true }, "", clock + 10 * 60 * 1000).status, 400);
  const fresh = mailedCode("code@b.c", "register");
  const unagreed = handlePay("POST", "/api/auth/register", { email: "code@b.c", password: "long-enough", code: fresh }, "", clock);
  assert.equal(unagreed.body.message, "请先同意用户协议和隐私政策");
  const created = handlePay("POST", "/api/auth/register", { email: "code@b.c", password: "long-enough", code: fresh, agreed: true }, "", clock);
  assert.equal(created.body.ok, true);
  assert.equal(created.body.user.email, "code@b.c");
  assert.equal(created.body.user.terms.version, "2026-11-11");
  assert.equal(created.body.user.terms.at, new Date(clock).toISOString());
  assert.equal(handlePay("POST", "/api/auth/register", { email: "code@b.c", password: "long-enough", code: fresh, agreed: true }, "", clock).status, 400);
});

test("five wrong codes void the code, and sending is rate limited per address", () => {
  const code = mailedCode("tries@b.c", "register");
  const wrong = code === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i += 1) handlePay("POST", "/api/auth/register", { email: "tries@b.c", password: "long-enough", code: wrong, agreed: true }, "", clock);
  assert.equal(handlePay("POST", "/api/auth/register", { email: "tries@b.c", password: "long-enough", code, agreed: true }, "", clock).status, 400);

  clock += 2 * 60 * 60 * 1000;
  const ask = (at) => handlePay("POST", "/api/auth/email-code", { email: "flood@b.c", purpose: "register" }, "", at, MAIL);
  assert.equal(ask(clock).status, 200);
  assert.equal(ask(clock + 30_000).status, 429);
  for (let i = 1; i < 5; i += 1) assert.equal(ask(clock + i * 61_000).status, 200);
  assert.equal(ask(clock + 5 * 61_000).status, 429);
  assert.equal(handlePay("POST", "/api/auth/email-code", { email: "not-an-address", purpose: "register" }, "", clock, MAIL).status, 400);
  assert.equal(handlePay("POST", "/api/auth/email-code", { email: "x@b.c", purpose: "login" }, "", clock, MAIL).status, 400);
});

test("the code reply never tells whether an address is registered", () => {
  signUp("taken@b.c");
  clock += 2 * 60 * 60 * 1000;
  const again = handlePay("POST", "/api/auth/email-code", { email: "taken@b.c", purpose: "register" }, "", clock, MAIL);
  assert.deepEqual(again.body, { ok: true });
  assert.equal(again.mail.to, "taken@b.c");
  assert.doesNotMatch(again.mail.text, /\d{6}/);
  const unknown = handlePay("POST", "/api/auth/email-code", { email: "nobody@b.c", purpose: "reset" }, "", clock, MAIL);
  assert.deepEqual(unknown.body, { ok: true });
  assert.equal(unknown.mail, undefined);
});

test("a reset code sets a new password and signs out every old session", () => {
  const created = signUp("reset@b.c");
  const old = `Bearer ${created.body.token}`;
  const code = mailedCode("reset@b.c", "reset");
  assert.equal(handlePay("POST", "/api/auth/reset", { email: "reset@b.c", password: "another-one", code: "12345" }, "", clock).status, 400);
  const reset = handlePay("POST", "/api/auth/reset", { email: "reset@b.c", password: "another-one", code }, "", clock);
  assert.equal(reset.body.ok, true);
  assert.equal(reset.body.user.id, created.body.user.id);
  assert.equal(handlePay("GET", "/api/auth/me", {}, old).status, 401);
  assert.equal(handlePay("GET", "/api/auth/me", {}, `Bearer ${reset.body.token}`).status, 200);
  assert.equal(handlePay("POST", "/api/auth/login", { email: "reset@b.c", password: "long-enough" }, "").body.ok, false);
  assert.equal(handlePay("POST", "/api/auth/login", { email: "reset@b.c", password: "another-one" }, "").body.ok, true);
  assert.equal(handlePay("POST", "/api/auth/reset", { email: "reset@b.c", password: "third-one!", code }, "", clock).status, 400);
});

test("a new account gets no quota and cannot open a task", async () => {
  const created = signUp("quota@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const refused = handlePay("POST", "/api/cloud/tasks", { messages: [{ role: "user", content: "hi" }] }, authorization);
  assert.equal(refused.body.ok, false);
  assert.equal(refused.body.pass, undefined);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 0);
  const order = handlePay("POST", "/api/orders", { packageId: "p70" }, authorization);
  assert.equal(order.body.order.status, "pending");
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.total, 0);
  const chat = await handleDomesticChat("POST", "/api/chat", { message: "你好" }, authorization, clock, { env: {}, fetchImpl: async () => { throw new Error("unpaid chat must not call the network"); } });
  assert.equal(chat.body.ok, false);
  assert.equal(chat.body.message, UNPAID_CHAT);
  assert.equal(chat.body.pass, undefined);
});

test("an unpaid account can register and sign in, and a paid account still cannot connect an engine", () => {
  const created = signUp("gate@b.c");
  assert.equal(created.body.ok, true);
  assert.equal(created.body.user.paid, false);
  assert.equal(created.body.user.turns, 0);
  const authorization = `Bearer ${created.body.token}`;
  const again = handlePay("POST", "/api/auth/login", { email: "gate@b.c", password: "long-enough" }, "");
  assert.equal(again.body.ok, true);
  assert.equal(again.body.user.paid, false);
  const chat = handlePay("POST", "/api/cloud/tasks", {}, authorization);
  assert.equal(chat.body.ok, false);
  assert.equal(chat.body.paid, false);
  assert.equal(chat.body.pass, undefined);
  assert.equal(chat.body.message, UNPAID_CHAT);
  const secret = "sk-live-not-stored";
  const engines = handlePay("POST", "/api/cloud/engines", { token: secret, baseUrl: "https://example.test/v1" }, authorization);
  assert.equal(engines.status, 403);
  assert.equal(engines.body.allowed, false);
  assert.equal(engines.body.message, UNPAID_ENGINE);
  assert.equal(JSON.stringify(engines.body).includes(secret), false);
  assert.equal(handlePay("GET", "/api/cloud/engines", {}, authorization).body.allowed, false);
  assert.equal(credit(created.body.user.id, 70), true);
  const paid = handlePay("GET", "/api/auth/me", {}, authorization);
  assert.equal(paid.body.user.paid, true);
  assert.equal(paid.body.user.total, 70);
  const opened = handlePay("POST", "/api/cloud/tasks", {}, authorization);
  assert.equal(opened.body.ok, true);
  assert.equal(typeof opened.body.pass, "string");
  const allowed = handlePay("POST", "/api/cloud/engines", { token: secret, baseUrl: "https://user:secret@engine.example.test/v1" }, authorization);
  assert.equal(allowed.status, 403);
  assert.equal(allowed.body.paid, true);
  assert.equal(allowed.body.allowed, false);
  assert.equal(allowed.body.message, UNPAID_ENGINE);
  assert.equal(JSON.stringify(allowed.body).includes(secret), false);
  assert.equal(handlePay("GET", "/api/cloud/engines", {}, authorization).body.allowed, false);
  assert.equal(handlePay("GET", "/api/packages", {}, "").body.payments, false);
});

test("local execution stays off until a paid account confirms the screenshot notice", async () => {
  const created = signUp("local@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const secret = "sk-local-not-stored";
  const unpaid = handlePay("POST", "/api/cloud/local-computer", { confirm: true, token: secret }, authorization);
  assert.equal(unpaid.status, 402);
  assert.equal(unpaid.body.enabled, false);
  assert.equal(unpaid.body.paid, false);
  assert.equal(unpaid.body.message, UNPAID_LOCAL);
  assert.equal(unpaid.body.notice, LOCAL_SCREENSHOT_NOTICE);
  assert.equal(JSON.stringify(unpaid.body).includes(secret), false);
  assert.equal(credit(created.body.user.id, 70), true);
  const afterPay = handlePay("GET", "/api/cloud/local-computer", {}, authorization);
  assert.equal(afterPay.body.paid, true);
  assert.equal(afterPay.body.enabled, false);
  assert.equal(afterPay.body.notice, LOCAL_SCREENSHOT_NOTICE);
  const declined = handlePay("POST", "/api/cloud/local-computer", { confirm: false, token: secret }, authorization);
  assert.equal(declined.body.enabled, false);
  assert.equal(declined.body.ok, false);
  assert.equal(JSON.stringify(declined.body).includes(secret), false);
  assert.equal(handlePay("GET", "/api/cloud/local-computer", {}, authorization).body.enabled, false);
  const accepted = handlePay("POST", "/api/cloud/local-computer", { confirm: true }, authorization);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.enabled, true);
  assert.equal(accepted.body.confirmed, true);
  assert.equal(accepted.body.notice, LOCAL_SCREENSHOT_NOTICE);
  const file = join(mkdtempSync(join(tmpdir(), "pay-local-")), "state.json");
  savePayState(file);
  const disk = readFileSync(file, "utf8");
  assert.equal(disk.includes(LOCAL_SCREENSHOT_NOTICE), false);
  assert.equal(disk.includes(secret), false);
  loadPayState(file);
  const kept = handlePay("GET", "/api/cloud/local-computer", {}, authorization);
  assert.equal(kept.body.enabled, true);
  assert.equal(kept.body.notice, LOCAL_SCREENSHOT_NOTICE);
  const removed = await completeAccountDelete(
    handlePay("POST", "/api/account/delete", { confirm: true }, authorization),
    { env: {}, fetch: () => Promise.reject(new Error("called")) },
  );
  assert.equal(removed.body.ok, true);
  assert.equal(handlePay("GET", "/api/cloud/local-computer", {}, authorization).status, 401);
  savePayState(file);
  const after = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(after.localExecutions.some(([id]) => id === created.body.user.id), false);
});

test("opening a task freezes quota, and only a signed US report charges or refunds it", () => {
  const created = handlePay("POST", "/api/auth/code", { phone: "13800138000", code: "123456" }, "", Date.now(), TEST_CODES);
  const authorization = `Bearer ${created.body.token}`;
  const uid = created.body.user.id;
  assert.equal(credit(uid, 2), true);
  const open = () => handlePay("POST", "/api/cloud/tasks", { messages: [{ role: "user", content: "hi" }] }, authorization);
  const turns = () => handlePay("GET", "/api/board", {}, authorization).body.turns;

  const answered = open();
  assert.equal(answered.body.task.title, "对话");
  assert.equal(answered.body.turns, 1);
  const pass = readPass(passKey, answered.body.pass);
  assert.equal(pass.uid, uid);
  assert.equal(pass.tid, answered.body.task.id);
  assert.equal(answered.body.pass.includes("13800138000"), false);
  assert.equal(pass.n, 0);
  assert.equal(handlePay("POST", "/api/cloud/usage", { report: "forged.sig" }, "").status, 401);
  const selfSigned = signUsage(privateKey(shenzhen.privateKey), { uid, tid: pass.tid, ok: false, usage: {} });
  assert.equal(handlePay("POST", "/api/cloud/usage", { report: selfSigned }, "").status, 401);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport("someone-else", pass.tid, true, 10), "").status, 404);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(uid, pass.tid, true, 10), "").status, 200);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(uid, pass.tid, false, 0), "").status, 409);
  assert.equal(handlePay("POST", `/api/cloud/tasks/${pass.tid}/settle`, { text: "好" }, authorization).body.task.status, "done");
  assert.equal(turns(), 1);

  const failed = open();
  assert.equal(failed.body.turns, 0);
  assert.equal(open().body.ok, false);
  handlePay("POST", "/api/cloud/usage", usageReport(uid, failed.body.task.id, false, 0), "");
  assert.equal(turns(), 0);
  handlePay("POST", `/api/cloud/tasks/${failed.body.task.id}/settle`, { error: "x" }, authorization);
  assert.equal(turns(), 1);
});

test("one turn's tool rounds each get their own pass, and the turn is charged once", () => {
  const created = signUp("rounds@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const uid = created.body.user.id;
  credit(uid, 3);
  const opened = handlePay("POST", "/api/cloud/tasks", { messages: [{ role: "user", content: "plan" }] }, authorization);
  const tid = opened.body.task.id;
  const next = () => handlePay("POST", `/api/cloud/tasks/${tid}/pass`, {}, authorization);
  const second = readPass(passKey, next().body.pass);
  assert.deepEqual([second.tid, second.n], [tid, 1]);
  assert.equal(handlePay("POST", `/api/cloud/tasks/${tid}/pass`, {}, "").status, 401);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(uid, tid, true, 5, 2), "").status, 404);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(uid, tid, false, 0, 0), "").status, 200);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(uid, tid, true, 7, 1), "").status, 200);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(uid, tid, true, 7, 1), "").status, 409);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 2);
  for (let n = 2; n < 64; n += 1) assert.equal(next().status, 200);
  assert.equal(next().status, 429);
  handlePay("POST", `/api/cloud/tasks/${tid}/settle`, { text: "done" }, authorization);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 2);
  assert.equal(next().status, 409);
});

test("helper calls need a balance, cost nothing, stay off the board, and get one pass each", () => {
  const created = signUp("helper@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const uid = created.body.user.id;
  const helper = (now = Date.now()) => handlePay("POST", "/api/cloud/tasks", { kind: "helper", messages: [{ role: "user", content: "title this" }] }, authorization, now);
  assert.equal(helper().body.ok, false);
  credit(uid, 1);
  const opened = helper();
  assert.equal(opened.body.ok, true);
  assert.equal(opened.body.turns, 1);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(uid, opened.body.task.id, true, 50), "").status, 200);
  assert.equal(handlePay("POST", `/api/cloud/tasks/${opened.body.task.id}/pass`, {}, authorization).status, 429);
  const board = handlePay("GET", "/api/board", {}, authorization).body;
  assert.equal(board.turns, 1);
  assert.equal(board.tasks.length, 0);
  const day = Date.now();
  for (let i = 1; i < 200; i += 1) assert.equal(helper(day).body.ok, true);
  assert.equal(helper(day).status, 429);
  assert.equal(helper(day + 24 * 60 * 60 * 1000 + 1).body.ok, true);
});

test("a stale hold is released, and a late report still charges what the balance allows", () => {
  const created = signUp("stale@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const uid = created.body.user.id;
  credit(uid, 1);
  const opened = handlePay("POST", "/api/cloud/tasks", { messages: [{ role: "user", content: "hi" }] }, authorization, 0);
  assert.equal(opened.body.turns, 0);
  assert.equal(handlePay("GET", "/api/board", {}, authorization, 5 * 60 * 1000).body.turns, 0);
  assert.equal(handlePay("GET", "/api/board", {}, authorization, 16 * 60 * 1000).body.turns, 1);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(uid, opened.body.task.id, true, 10), "").status, 200);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 0);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(uid, opened.body.task.id, true, 10), "").status, 409);

  const broke = handlePay("POST", "/api/cloud/tasks", { messages: [{ role: "user", content: "hi" }] }, authorization, 0);
  assert.equal(broke.body.ok, false);
});

test("accounts, sessions and holds survive a restart, without plain passwords or session tokens on disk", () => {
  const file = join(mkdtempSync(join(tmpdir(), "pay-state-")), "state.json");
  const created = signUp("restart@b.c");
  const authorization = `Bearer ${created.body.token}`;
  credit(created.body.user.id, 2);
  const opened = handlePay("POST", "/api/cloud/tasks", { messages: [{ role: "user", content: "hi" }] }, authorization);
  savePayState(file);
  const disk = readFileSync(file, "utf8");
  assert.equal(disk.includes("long-enough"), false);
  assert.equal(disk.includes(created.body.token), false);

  loadPayState(join(file, "..", "missing.json"));
  assert.equal(handlePay("GET", "/api/board", {}, authorization).status, 401);
  loadPayState(file);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 1);
  assert.equal(handlePay("POST", "/api/auth/login", { email: "restart@b.c", password: "long-enough" }, "").body.ok, true);
  assert.equal(handlePay("POST", "/api/auth/login", { email: "restart@b.c", password: "wrong-one!" }, "").body.ok, false);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(created.body.user.id, opened.body.task.id, true, 5), "").status, 200);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 1);
});

test("feedback keeps a short note, the account only when signed in, and is capped per hour", () => {
  const file = join(mkdtempSync(join(tmpdir(), "pay-feedback-")), "state.json");
  const created = signUp("feedback@b.c");
  const at = clock + 10 * 60 * 60 * 1000;
  const send = (body, authorization = "", now = at) => handlePay("POST", "/api/feedback", body, authorization, now);
  assert.equal(send({ kind: "nope", text: "something broke" }).status, 400);
  assert.equal(send({ kind: "bug", text: "hi" }).status, 400);
  assert.equal(send({ kind: "bug", text: "x".repeat(2001) }).status, 400);
  assert.equal(send({ kind: "bug", text: "something broke", contact: "not-mail" }).status, 400);
  assert.equal(send({ kind: "bug", text: "付了钱额度没变", contact: "Me@B.c" }, `Bearer ${created.body.token}`).body.ok, true);
  assert.equal(send({ kind: "idea", text: "anonymous idea" }).body.ok, true);
  savePayState(file);
  const rows = JSON.parse(readFileSync(file, "utf8")).feedback.map(([, row]) => row);
  const signed = rows.find((row) => row.text === "付了钱额度没变");
  assert.equal(signed.userId, created.body.user.id);
  assert.equal(signed.contact, "me@b.c");
  assert.equal(rows.find((row) => row.text === "anonymous idea").userId, undefined);
  assert.equal(JSON.stringify(rows).includes(created.body.token), false);

  let answered = 0;
  while (send({ kind: "other", text: "flood flood" }).status === 200) answered += 1;
  assert.ok(answered < 60);
  assert.equal(send({ kind: "other", text: "flood flood" }).status, 429);
  assert.equal(send({ kind: "other", text: "an hour later" }, "", at + 60 * 60 * 1000).body.ok, true);
});

test("Shenzhen keeps no words of a conversation, and drops any an older state file held", () => {
  const file = join(mkdtempSync(join(tmpdir(), "pay-words-")), "state.json");
  const created = signUp("words@b.c");
  const authorization = `Bearer ${created.body.token}`;
  credit(created.body.user.id, 2);
  const opened = handlePay("POST", "/api/cloud/tasks", { messages: [{ role: "user", content: "帮我查一下体检报告" }] }, authorization);
  assert.equal(opened.body.task.title, "对话");
  const settled = handlePay("POST", `/api/cloud/tasks/${opened.body.task.id}/settle`, { text: "报告显示一切正常" }, authorization);
  assert.equal(settled.body.task.body, "");
  savePayState(file);
  const disk = readFileSync(file, "utf8");
  assert.equal(disk.includes("体检"), false);
  assert.equal(disk.includes("一切正常"), false);

  const old = JSON.parse(disk);
  for (const [, task] of old.tasks) Object.assign(task, { title: "帮我查一下体检报告", body: "报告显示一切正常" });
  writeFileSync(file, JSON.stringify(old));
  loadPayState(file);
  const board = JSON.stringify(handlePay("GET", "/api/board", {}, authorization).body);
  assert.equal(board.includes("体检") || board.includes("一切正常"), false);
});

test("a domestic turn that reached the model charges once and stores no words", () => {
  const created = signUp("domestic-turn@b.c");
  const authorization = `Bearer ${created.body.token}`;
  credit(created.body.user.id, 2);
  const opened = handlePay("POST", "/api/cloud/tasks", { messages: [] }, authorization);
  assert.equal(opened.body.turns, 1);
  const settled = handlePay("POST", `/api/cloud/tasks/${opened.body.task.id}/settle`, { reached: true, text: "这是对话内容" }, authorization);
  assert.equal(settled.body.ok, true);
  assert.equal(settled.body.task.body, "");
  assert.equal(settled.body.task.status, "done");
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 1);
  assert.equal(JSON.stringify(settled).includes("这是对话内容"), false);

  const missed = handlePay("POST", "/api/cloud/tasks", { messages: [] }, authorization);
  assert.equal(missed.body.turns, 0);
  handlePay("POST", `/api/cloud/tasks/${missed.body.task.id}/settle`, { error: "x" }, authorization);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 1);

  const again = handlePay("POST", "/api/cloud/tasks", { messages: [] }, authorization);
  handlePay("POST", "/api/cloud/usage", usageReport(created.body.user.id, again.body.task.id, true, 4), "");
  const held = handlePay("GET", "/api/board", {}, authorization).body.turns;
  handlePay("POST", `/api/cloud/tasks/${again.body.task.id}/settle`, { reached: true, text: "第二次" }, authorization);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, held);
});

test("a desktop harness call uses the session and the pass, and the company key stays on this server", async () => {
  const created = signUp("harness@b.c");
  const authorization = `Bearer ${created.body.token}`;
  credit(created.body.user.id, 2);
  const opened = handlePay("POST", "/api/cloud/tasks", { messages: [] }, authorization);
  const pass = opened.body.pass;
  const urls = [];
  let calls = 0;
  const proxied = await handleDesktopModel("POST", "/api/cloud/harness", {
    messages: [{ role: "user", content: "帮我查一下体检报告" }],
    stream: true,
    key: CHAT_KEY,
  }, authorization, Date.now(), {
    env: CHAT_ENV,
    pass,
    fetchImpl: async (url, init) => {
      urls.push(String(url));
      calls += 1;
      const body = JSON.parse(init.body);
      assert.equal(body.model, calls === 1 ? "op-5-5" : "sn-5-5");
      assert.equal(init.headers.authorization, `Bearer ${CHAT_KEY}`);
      assert.equal(init.headers["x-api-key"], CHAT_KEY);
      assert.equal(JSON.stringify(body).includes(CHAT_KEY), false);
      if (calls === 1) return { ok: false, status: 402, text: async () => JSON.stringify({ error: { message: "Insufficient balance" } }) };
      return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: "text", text: "好" }] }) };
    },
  });
  assert.equal(proxied.status, 200);
  assert.equal(proxied.contentType, "text/event-stream");
  assert.equal(String(proxied.body).includes("op-5-5"), false);
  assert.equal(String(proxied.body).includes("好"), true);
  assert.deepEqual(urls, [
    "https://api.lk888.ai/v1/messages",
    "https://api.lk888.ai/v1/messages",
  ]);
  assert.equal(handlePay("GET", `/api/cloud/tasks/${opened.body.task.id}`, {}, authorization).body.task.body, "");
  assert.equal(JSON.stringify(handlePay("GET", "/api/board", {}, authorization).body).includes("体检"), false);
  let replayed = false;
  const replay = await handleDesktopModel("POST", "/api/cloud/harness", {
    messages: [{ role: "user", content: "再来一次" }],
    stream: true,
  }, authorization, Date.now(), {
    env: CHAT_ENV,
    pass,
    fetchImpl: async () => { replayed = true; return { ok: false, status: 500, text: async () => "" }; },
  });
  assert.equal(replay.status, 409);
  assert.equal(replayed, false);

  const next = handlePay("POST", `/api/cloud/tasks/${opened.body.task.id}/pass`, {}, authorization);
  const manual = await handleDesktopModel("POST", "/api/cloud/harness", {
    model: "op-5-5",
    messages: [{ role: "user", content: "你好" }],
    stream: true,
  }, `Bearer ${next.body.pass}`, Date.now(), {
    env: CHAT_ENV,
    fetchImpl: async (url, init) => {
      assert.equal(new URL(String(url)).pathname, "/v1/messages");
      assert.equal(JSON.parse(init.body).model, "op-5-5");
      assert.equal(init.headers.authorization, `Bearer ${CHAT_KEY}`);
      return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: "text", text: "好" }] }) };
    },
  });
  assert.equal(manual.status, 200);
  assert.equal(String(manual.body).includes("\"model\":\"op-5-5\""), true);

  const helper = handlePay("POST", "/api/cloud/tasks", { kind: "helper", messages: [] }, authorization);
  const screen = await handleDesktopModel("POST", "/api/cloud/screen", {
    instruction: "打开浏览器",
    image: "aaaa",
  }, authorization, Date.now(), {
    env: CHAT_ENV,
    pass: helper.body.pass,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(new URL(String(url)).pathname, "/v1/messages");
      assert.equal(body.tool_choice, undefined);
      assert.equal(body.tools[0].name, "computer_action");
      assert.equal(body.messages[0].content[1].type, "image");
      assert.equal(String(url).includes("computer-use"), false);
      assert.equal(init.headers.authorization, `Bearer ${CHAT_KEY}`);
      return { ok: true, status: 200, text: async () => JSON.stringify({
        content: [{ type: "tool_use", id: "tooluse_1", name: "computer_action", input: { type: "click", x: 3, y: 4, password: false } }],
      }) };
    },
  });
  assert.deepEqual(screen.body.action, { type: "click", x: 3, y: 4, password: false });

  let skipped = false;
  const sessionOnly = await handleDesktopModel("POST", "/api/cloud/harness", {
    messages: [{ role: "user", content: "你好" }],
  }, authorization, Date.now(), {
    env: CHAT_ENV,
    fetchImpl: async () => { skipped = true; return { ok: false, status: 500, text: async () => "" }; },
  });
  assert.equal(sessionOnly.status, 401);
  assert.equal(skipped, false);

  let refused = false;
  const keyAsBearer = await handleDesktopModel("POST", "/api/cloud/harness", {
    messages: [{ role: "user", content: "你好" }],
  }, `Bearer ${CHAT_KEY}`, Date.now(), {
    env: CHAT_ENV,
    fetchImpl: async () => { refused = true; return { ok: false, status: 500, text: async () => "" }; },
  });
  assert.equal(keyAsBearer.status, 401);
  assert.equal(refused, false);
});

test("an unpaid session cannot submit a video, and a paid session polls a mock job without the US host", async () => {
  const created = signUp("video@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const uid = created.body.user.id;
  const prompt = "一段产品视频";
  let submits = 0;
  const blocked = createMockMedia();
  const unpaid = await handleDomesticVideo("POST", "/api/cloud/videos", { job: prompt }, authorization, clock, { media: blocked });
  assert.equal(unpaid.status, 402);
  assert.equal(unpaid.body.ok, false);
  assert.equal(unpaid.body.paid, false);
  assert.equal(unpaid.body.message, UNPAID_VIDEO);
  assert.equal(unpaid.body.pass, undefined);
  assert.equal(blocked.jobs.size, 0);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 0);
  assert.equal(handlePay("POST", "/api/cloud/videos", { job: prompt }, authorization).status, 404);

  credit(uid, 3);
  const media = createMockMedia();
  let frozenDuring = null;
  const watching = {
    configured: true,
    async submit(job) {
      submits += 1;
      frozenDuring = handlePay("GET", "/api/board", {}, authorization).body.turns;
      return media.submit(job);
    },
    fetch: (id) => media.fetch(id),
    cancel: (id) => media.cancel(id),
  };
  const opened = await handleDomesticVideo("POST", "/api/cloud/videos", { job: prompt }, authorization, clock, { media: watching });
  assert.equal(opened.status, 200);
  assert.equal(opened.body.ok, true);
  assert.equal(opened.body.status, "pending");
  assert.equal(opened.body.turns, 2);
  assert.equal(frozenDuring, 2);
  assert.equal(opened.body.pass, undefined);
  assert.equal(opened.body.result, undefined);
  assert.equal(JSON.stringify(opened.body).includes(prompt), false);
  assert.equal(handlePay("POST", `/api/cloud/tasks/${opened.body.id}/pass`, {}, authorization).status, 429);
  assert.equal(handlePay("POST", `/api/cloud/tasks/${opened.body.id}/settle`, {}, authorization).status, 409);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 2);
  const board = handlePay("GET", "/api/board", {}, authorization).body;
  assert.equal(board.tasks[0].title, "视频");
  assert.equal(board.tasks[0].body, "");
  const pending = await handleDomesticVideo("GET", `/api/cloud/videos/${opened.body.id}`, {}, authorization, clock, { media: watching });
  assert.equal(pending.body.status, "pending");
  assert.equal(pending.body.turns, 2);

  const upstream = [...media.jobs.keys()][0];
  assert.equal(media.complete(upstream, "ready-clip"), true);
  const done = await handleDomesticVideo("GET", `/api/cloud/videos/${opened.body.id}`, {}, authorization, clock, { media: watching });
  assert.equal(done.body.status, "done");
  assert.equal(done.body.result, "ready-clip");
  assert.equal(done.body.turns, 2);
  assert.equal(JSON.stringify(done.body).includes(prompt), false);
  const again = await handleDomesticVideo("GET", `/api/cloud/videos/${opened.body.id}`, {}, authorization, clock, { media: watching });
  assert.equal(again.body.turns, 2);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(uid, opened.body.id, true, 0), "").status, 200);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 2);

  const failing = createMockMedia();
  const failedOpen = await handleDomesticVideo("POST", "/api/cloud/videos", { job: prompt }, authorization, clock, { media: failing });
  assert.equal(failedOpen.body.status, "pending");
  assert.equal(failedOpen.body.turns, 1);
  assert.equal(failing.fail([...failing.jobs.keys()][0]), true);
  const failed = await handleDomesticVideo("GET", `/api/cloud/videos/${failedOpen.body.id}`, {}, authorization, clock, { media: failing });
  assert.equal(failed.body.status, "failed");
  assert.equal(failed.body.message, "视频没有生成，额度已退回。");
  assert.equal(failed.body.turns, 2);

  const cancelMedia = createMockMedia();
  const cancelOpen = await handleDomesticVideo("POST", "/api/cloud/videos", { job: prompt }, authorization, clock, { media: cancelMedia });
  assert.equal(cancelOpen.body.turns, 1);
  const cancelled = await handleDomesticVideo("POST", `/api/cloud/videos/${cancelOpen.body.id}/cancel`, {}, authorization, clock, { media: cancelMedia });
  assert.equal(cancelled.body.status, "cancelled");
  assert.equal(cancelled.body.message, "已取消，额度已退回。");
  assert.equal(cancelled.body.turns, 2);
  assert.equal([...cancelMedia.jobs.values()][0].status, "cancelled");
  assert.equal(cancelMedia.complete([...cancelMedia.jobs.keys()][0], "too-late"), false);
  const afterCancel = await handleDomesticVideo("GET", `/api/cloud/videos/${cancelOpen.body.id}`, {}, authorization, clock, { media: cancelMedia });
  assert.equal(afterCancel.body.status, "cancelled");
  assert.equal(afterCancel.body.turns, 2);

  const down = {
    configured: true,
    async submit() {
      submits += 1;
      return null;
    },
  };
  const refused = await handleDomesticVideo("POST", "/api/cloud/videos", { job: prompt }, authorization, clock, { media: down });
  assert.equal(refused.status, 502);
  assert.equal(refused.body.ok, false);
  assert.equal(refused.body.message, "视频暂不可用");
  assert.equal(refused.body.turns, 2);
  assert.equal(submits, 2);

  const calls = [];
  const usMedia = createDomesticMedia({ LINGQITU_MEDIA_URL: "https://us.vgyryo.com/v1/videos" }, async (url) => {
    calls.push(String(url));
    return { ok: true, json: async () => ({ id: "should-not-run", status: "done", result: "nope" }) };
  });
  const openaiMedia = createDomesticMedia({ LINGQITU_MEDIA_URL: "https://api.openai.com/v1/videos" }, async (url) => {
    calls.push(String(url));
    return { ok: true, json: async () => ({ id: "should-not-run", status: "done", result: "nope" }) };
  });
  const blockedUs = await handleDomesticVideo("POST", "/api/cloud/videos", { job: prompt }, authorization, clock, { media: usMedia });
  const blockedOpenAI = await handleDomesticVideo("POST", "/api/cloud/videos", { job: prompt }, authorization, clock, { media: openaiMedia });
  assert.equal(blockedUs.status, 503);
  assert.equal(blockedOpenAI.status, 503);
  assert.equal(blockedUs.body.ok, false);
  assert.deepEqual(calls, []);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 2);

  const other = signUp("video-other@b.c");
  assert.equal((await handleDomesticVideo("GET", `/api/cloud/videos/${opened.body.id}`, {}, `Bearer ${other.body.token}`, clock, { media })).status, 404);
  assert.equal((await handleDomesticVideo("POST", "/api/cloud/videos", { job: prompt }, "", clock, { media })).status, 401);
  const file = join(mkdtempSync(join(tmpdir(), "pay-video-")), "state.json");
  savePayState(file);
  const disk = readFileSync(file, "utf8");
  assert.equal(disk.includes(prompt), false);
  assert.equal(disk.includes("ready-clip"), true);
  assert.equal(disk.includes("us.vgyryo.com"), false);
  assert.equal(disk.includes("api.openai.com"), false);
});

test("the server names every missing or unusable setting", () => {
  assert.deepEqual(payConfigProblems({}), ["LINGQITU_PAY_STATE", "LINGQITU_PASS_SIGNING_KEY", "LINGQITU_USAGE_VERIFY_KEY"]);
  assert.deepEqual(payConfigProblems({
    LINGQITU_PAY_STATE: "/tmp/x.json",
    LINGQITU_PASS_SIGNING_KEY: shenzhen.publicKey,
    LINGQITU_USAGE_VERIFY_KEY: us.publicKey,
  }), ["LINGQITU_PASS_SIGNING_KEY"]);
  const ready = { LINGQITU_PAY_STATE: "/tmp/x.json", LINGQITU_PASS_SIGNING_KEY: shenzhen.privateKey, LINGQITU_USAGE_VERIFY_KEY: us.publicKey };
  assert.deepEqual(payConfigProblems(ready), []);
  assert.deepEqual(payConfigProblems({ ...ready, LINGQITU_PAY_DATABASE_URL: "postgresql://lingqitu@127.0.0.1:5432/lingqitu_pay" }), ["LINGQITU_PAY_STATE", "LINGQITU_PAY_DATABASE_URL"]);
  const databaseOnly = { ...ready, LINGQITU_PAY_STATE: "", LINGQITU_PAY_DATABASE_URL: "postgresql://lingqitu@127.0.0.1:5432/lingqitu_pay" };
  assert.deepEqual(payConfigProblems(databaseOnly), []);
  assert.equal(payMail(ready), null);
  assert.deepEqual(payConfigProblems({ ...ready, LINGQITU_PAY_SMTP_URL: "smtp://u:p@smtpdm.aliyun.com:25" }), ["LINGQITU_PAY_SMTP_URL", "LINGQITU_PAY_MAIL_FROM"]);
  const mail = { ...ready, LINGQITU_PAY_SMTP_URL: "smtps://noreply%40mail.vgyryo.com:p%40ss@smtpdm.aliyun.com:465", LINGQITU_PAY_MAIL_FROM: "noreply@mail.vgyryo.com" };
  assert.deepEqual(payConfigProblems(mail), []);
  assert.deepEqual(payMail(mail), { settings: { host: "smtpdm.aliyun.com", port: 465, secure: true, user: "noreply@mail.vgyryo.com", pass: "p@ss" }, from: "noreply@mail.vgyryo.com" });
});

test("desktops share one computer, a re-pair drops the old desktop, and an empty balance signs nothing", () => {
  const created = signUp("desks@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const first = handlePay("POST", "/api/cloud/desktops", {}, authorization, clock);
  const second = handlePay("POST", "/api/cloud/desktops", {}, authorization, clock);
  assert.equal(first.body.ok, true);
  assert.equal(second.body.computer.id, first.body.computer.id);
  assert.notEqual(second.body.desktop.id, first.body.desktop.id);
  const listed = handlePay("GET", "/api/cloud/computer", {}, authorization, clock);
  assert.equal(listed.body.desktops.length, 2);
  assert.equal(listed.body.computer.id, first.body.computer.id);
  const refused = handlePay("POST", "/api/cloud/computer/screen", { desktopId: first.body.desktop.id }, authorization, clock);
  assert.equal(refused.status, 402);
  assert.equal(refused.body.pass, undefined);
  assert.equal(credit(created.body.user.id, 1), true);
  const opened = handlePay("POST", "/api/cloud/computer/screen", { desktopId: first.body.desktop.id }, authorization, clock);
  assert.equal(opened.status, 200);
  assert.equal(readPass(passKey, opened.body.pass, clock)?.kind, "screen");
  assert.equal(readPass(passKey, opened.body.pass, clock)?.uid, created.body.user.id);
  const repaired = handlePay("POST", `/api/cloud/desktops/${first.body.desktop.id}/repair`, {}, authorization, clock);
  assert.equal(repaired.body.computer.id, first.body.computer.id);
  assert.equal(handlePay("POST", "/api/cloud/computer/screen", { desktopId: first.body.desktop.id }, authorization, clock).status, 404);
  assert.equal(handlePay("POST", "/api/cloud/computer/screen", { desktopId: repaired.body.desktop.id }, authorization, clock).status, 200);
  const after = handlePay("GET", "/api/cloud/computer", {}, authorization, clock);
  assert.equal(after.body.desktops.some((row) => row.id === first.body.desktop.id), false);
  assert.equal(after.body.desktops.some((row) => row.id === second.body.desktop.id), true);
  assert.equal(after.body.computer.id, first.body.computer.id);
  assert.equal(after.body.computer.state, "asleep");
  assert.equal(after.body.computer.os, "linux");
  assert.deepEqual(after.body.computer.apps, ["browser"]);
});

test("the domestic computer is one machine: it sleeps, wakes, runs routines, and is deleted with the account", async () => {
  const created = signUp("cloud-pc@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const other = signUp("cloud-pc-other@b.c");
  const otherAuth = `Bearer ${other.body.token}`;
  const at = clock;
  const first = handlePay("POST", "/api/cloud/desktops", {}, authorization, at);
  const second = handlePay("POST", "/api/cloud/desktops", {}, authorization, at);
  assert.equal(second.body.computer.id, first.body.computer.id);
  assert.equal(first.body.computer.state, "asleep");
  const kept = accountComputerKept(created.body.user.id);
  assert.equal(typeof kept.diskId, "string");
  assert.equal(typeof kept.loginId, "string");
  const refused = handlePay("POST", "/api/cloud/computer/open", { desktopId: first.body.desktop.id }, authorization, at);
  assert.equal(refused.status, 402);
  assert.equal(refused.body.frame, undefined);
  assert.equal(accountComputerKept(created.body.user.id).computer.state, "asleep");
  assert.equal(credit(created.body.user.id, 2), true);
  const opened = handlePay("POST", "/api/cloud/computer/open", { desktopId: second.body.desktop.id }, authorization, at);
  assert.equal(opened.status, 200);
  assert.equal(opened.body.pass, undefined);
  assert.equal(opened.body.computer.id, first.body.computer.id);
  assert.equal(opened.body.computer.state, "awake");
  assert.equal(opened.body.frame.path, "/computer");
  assert.equal(JSON.stringify(opened.body).includes("/v1/computer/desktop"), false);
  assert.equal(JSON.stringify(handlePay("GET", "/api/cloud/computer", {}, otherAuth, at).body).includes(opened.body.frame.token), false);
  const listed = handlePay("GET", "/api/cloud/computer", {}, authorization, at);
  assert.equal(listed.body.computer.id, first.body.computer.id);
  assert.equal(JSON.stringify(listed.body).includes(opened.body.frame.token), false);
  const page = handlePay("GET", "/computer", {}, "", at);
  assert.equal(page.status, 200);
  assert.equal(page.type, "html");
  assert.equal(String(page.body).includes("这是这个账号的云电脑"), false);
  assert.match(page.body, /打不开这台云电脑/);
  assert.match(page.body, /\/api\/cloud\/computer\/frame/);
  assert.equal(String(page.body).includes("innerHTML"), false);
  assert.equal(String(page.body).includes(opened.body.frame.token), false);
  const slash = handlePay("GET", "/computer/", {}, "", at);
  assert.equal(slash.status, 200);
  assert.equal(slash.body, page.body);
  const missingFrame = handlePay("POST", "/api/cloud/computer/frame", {}, "", at);
  assert.equal(missingFrame.status, 404);
  assert.equal(JSON.stringify(missingFrame.body).includes("这是这个账号的云电脑"), false);
  assert.equal(missingFrame.body.message, "打不开这台云电脑。请从账号里重新打开。");
  const wrongFrame = handlePay("POST", "/api/cloud/computer/frame", { token: "not-a-valid-token" }, "", at);
  assert.equal(wrongFrame.status, 404);
  assert.deepEqual(wrongFrame.body, missingFrame.body);
  const framed = handlePay("POST", "/api/cloud/computer/frame", { token: opened.body.frame.token }, "", at);
  assert.equal(framed.status, 200);
  assert.equal(framed.body.computer.state, "awake");
  assert.equal(framed.body.computer.os, "linux");
  assert.deepEqual(framed.body.computer.apps, ["browser"]);
  assert.match(framed.body.text, /这是这个账号的云电脑/);
  assert.match(framed.body.text, /醒着/);
  assert.match(framed.body.text, /Linux/);
  assert.match(framed.body.text, /浏览器/);
  assert.equal(JSON.stringify(framed.body).includes(opened.body.frame.token), false);
  const idle = handlePay("GET", "/api/cloud/computer", {}, authorization, at + 10 * 60 * 1000);
  assert.equal(idle.body.computer.state, "asleep");
  assert.equal(idle.body.computer.id, first.body.computer.id);
  const task = handlePay("POST", "/api/cloud/tasks", {}, authorization, at + 10 * 60 * 1000);
  assert.equal(task.body.ok, true);
  assert.equal(handlePay("GET", "/api/cloud/computer", {}, authorization, at + 10 * 60 * 1000).body.computer.state, "awake");
  assert.equal(handlePay("POST", `/api/cloud/tasks/${task.body.task.id}/settle`, {}, authorization, at + 20 * 60 * 1000).status, 200);
  assert.equal(handlePay("GET", "/api/cloud/computer", {}, authorization, at + 20 * 60 * 1000).body.computer.state, "asleep");
  const asleep = handlePay("POST", "/api/cloud/computer/frame", { token: opened.body.frame.token }, "", at + 20 * 60 * 1000);
  assert.equal(asleep.body.computer.state, "asleep");
  assert.match(asleep.body.text, /休眠/);
  assert.equal(asleep.body.text.includes("醒着"), false);
  const prompt = "看一眼收件箱";
  const stored = handlePay("PUT", "/api/cloud/computer/routines", {
    routines: [{ id: "once", name: "早报", prompt, botId: "bot", schedule: { type: "once", at: at }, nextRunAt: at, conversation: "不要留下" }],
  }, authorization, at + 20 * 60 * 1000);
  assert.equal(stored.body.ok, true);
  assert.equal(stored.body.computer.id, first.body.computer.id);
  assert.equal(JSON.stringify(stored.body).includes(prompt), false);
  const held = JSON.stringify(handlePay("GET", "/api/cloud/computer/routines", {}, authorization, at + 20 * 60 * 1000).body);
  assert.equal(held.includes(prompt), true);
  assert.equal(held.includes("不要留下"), false);
  const seen = [];
  const routineEnv = { LINGQITU_LK666_KEY: "fixture-lk666-key" };
  const fetchImpl = async (url, init) => {
    const href = String(url);
    seen.push(href);
    const host = new URL(href).hostname;
    assert.equal(host === "api.lk888.ai" || host === "api.lk666.ai", true, href);
    const sent = JSON.parse(init.body);
    assert.equal(sent.messages.some((message) => message.content === prompt), true);
    assert.equal(sent.tools, undefined);
    return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: "text", text: "没有新邮件。" }] }) };
  };
  assert.equal(handlePay("GET", "/api/board", {}, authorization, at + 20 * 60 * 1000).body.turns, 2);
  const ran = await tickAccountComputers(at + 20 * 60 * 1000, undefined, { env: routineEnv, fetchImpl });
  assert.equal(ran.some((row) => row.accountId === created.body.user.id && row.computerId === first.body.computer.id && row.routineId === "once"), true);
  assert.equal(accountComputerKept(created.body.user.id).computer.state, "awake");
  assert.equal(accountComputerKept(created.body.user.id).runs.some((row) => row.routineId === "once"), true);
  assert.deepEqual(seen, ["https://api.lk888.ai/v1/messages"]);
  assert.equal(handlePay("GET", "/api/board", {}, authorization, at + 20 * 60 * 1000).body.turns, 1);
  const thread = await handleDomesticChat("GET", "/api/conversations", {}, authorization);
  const threadId = thread.body.conversations[0].id;
  const storedThread = await handleDomesticChat("GET", `/api/conversations/${threadId}`, {}, authorization);
  assert.deepEqual(storedThread.body.conversation.messages.map((turn) => turn.content), [prompt, "没有新邮件。"]);
  assert.equal(JSON.stringify(storedThread.body).includes("op-5-5"), false);
  assert.equal(JSON.stringify(storedThread.body).includes("fixture-lk666-key"), false);
  assert.equal((await handleDomesticChat("GET", "/api/conversations", {}, otherAuth)).body.conversations.length, 0);
  const again = await tickAccountComputers(at + 20 * 60 * 1000 + 1, undefined, { env: routineEnv, fetchImpl });
  assert.equal(again.some((row) => row.accountId === created.body.user.id), false);
  assert.equal(seen.length, 1);
  const otherDesktop = handlePay("POST", "/api/cloud/desktops", {}, otherAuth, at);
  credit(other.body.user.id, 1);
  const otherOpen = handlePay("POST", "/api/cloud/computer/open", { desktopId: otherDesktop.body.desktop.id }, otherAuth, at);
  assert.notEqual(otherOpen.body.computer.id, first.body.computer.id);
  const pending = handlePay("POST", "/api/account/delete", { confirm: true }, authorization, at);
  const deleted = await completeAccountDelete(pending, { env: {} });
  assert.equal(deleted.body.ok, true);
  const gone = accountComputerKept(created.body.user.id);
  assert.equal(gone.computer, null);
  assert.equal(gone.diskId, null);
  assert.equal(gone.loginId, null);
  assert.equal(gone.runs.length, 0);
  assert.equal(accountComputerKept(other.body.user.id).computer.id, otherOpen.body.computer.id);
  assert.equal(accountComputerKept(other.body.user.id).diskId !== null, true);
  const found = handlePay("POST", "/api/support", { tracking: "missing" }, "");
  assert.equal(JSON.stringify(found.body).includes(prompt), false);
});

test("a due routine needs a paid balance, and a failed domestic call refunds the freeze", async () => {
  const routineEnv = { LINGQITU_LK666_KEY: "fixture-lk666-key" };
  const hosts = [];
  const refuse = async (url) => {
    const href = String(url);
    hosts.push(new URL(href).hostname);
    assert.equal(href.includes("api.openai.com") || href.includes("us.vgyryo.com"), false, href);
    return { ok: false, status: 502, text: async () => "" };
  };
  const created = signUp("routine-gate@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const at = clock;
  credit(created.body.user.id, 1);
  const paired = handlePay("POST", "/api/cloud/desktops", {}, authorization, at);
  assert.equal(paired.body.ok, true);
  const file = join(mkdtempSync(join(tmpdir(), "pay-routine-")), "state.json");
  const prompt = "看看未付款会不会跑";
  assert.equal(handlePay("PUT", "/api/cloud/computer/routines", {
    routines: [{ id: "unpaid", name: "未付款", prompt, botId: "bot", schedule: { type: "once", at }, nextRunAt: at }],
  }, authorization, at).body.ok, true);
  savePayState(file);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  const row = saved.usersById.find(([, user]) => user.id === created.body.user.id);
  row[1].turns = 0;
  row[1].total = 0;
  row[1].packs = [{ id: "credit", kind: "credit", remaining: 0, expiresAt: null }];
  writeFileSync(file, JSON.stringify(saved));
  loadPayState(file);
  const unpaidCalls = [];
  const skipped = await tickAccountComputers(at, undefined, {
    env: routineEnv,
    fetchImpl: async (url) => { unpaidCalls.push(String(url)); throw new Error("unpaid"); },
  });
  assert.equal(skipped.length, 0);
  assert.equal(unpaidCalls.length, 0);
  const unpaidBoard = handlePay("GET", "/api/board", {}, authorization, at);
  assert.equal(unpaidBoard.body.turns, 0);
  assert.equal(unpaidBoard.body.tasks.length, 0);
  assert.equal(handlePay("GET", "/api/cloud/computer/routines", {}, authorization, at).body.routines[0].enabled, true);
  assert.equal(accountComputerKept(created.body.user.id).runs.length, 0);
  assert.equal((await handleDomesticChat("GET", "/api/conversations", {}, authorization)).body.conversations.length, 0);

  const spent = signUp("routine-spent@b.c");
  const spentAuth = `Bearer ${spent.body.token}`;
  credit(spent.body.user.id, 1);
  handlePay("POST", "/api/cloud/desktops", {}, spentAuth, at);
  const firstPrompt = "先跑这一条";
  const secondPrompt = "额度用完就不要跑";
  assert.equal(handlePay("PUT", "/api/cloud/computer/routines", {
    routines: [
      { id: "first", name: "先", prompt: firstPrompt, botId: "bot", schedule: { type: "once", at }, nextRunAt: at },
      { id: "second", name: "后", prompt: secondPrompt, botId: "bot", schedule: { type: "once", at }, nextRunAt: at },
    ],
  }, spentAuth, at).body.ok, true);
  const spentCalls = [];
  const ran = await tickAccountComputers(at, undefined, {
    env: routineEnv,
    fetchImpl: async (url, init) => {
      const href = String(url);
      spentCalls.push(href);
      assert.equal(new URL(href).hostname, "api.lk888.ai");
      assert.equal(JSON.parse(init.body).messages[0].content, firstPrompt);
      return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: "text", text: "先做完了。" }] }) };
    },
  });
  assert.deepEqual(ran.map((item) => item.routineId), ["first"]);
  assert.deepEqual(spentCalls, ["https://api.lk888.ai/v1/messages"]);
  assert.equal(handlePay("GET", "/api/board", {}, spentAuth, at).body.turns, 0);
  const spentThread = await handleDomesticChat("GET", "/api/conversations", {}, spentAuth);
  assert.equal(spentThread.body.conversations.length, 1);
  const spentOne = await handleDomesticChat("GET", `/api/conversations/${spentThread.body.conversations[0].id}`, {}, spentAuth);
  assert.deepEqual(spentOne.body.conversation.messages.map((turn) => turn.content), [firstPrompt, "先做完了。"]);
  assert.equal(JSON.stringify(spentOne.body).includes(secondPrompt), false);
  const still = handlePay("GET", "/api/cloud/computer/routines", {}, spentAuth, at).body.routines;
  assert.equal(still.find((item) => item.id === "second").enabled, true);
  const later = await tickAccountComputers(at + 1, undefined, {
    env: routineEnv,
    fetchImpl: async () => { spentCalls.push("again"); throw new Error("spent"); },
  });
  assert.equal(later.length, 0);
  assert.deepEqual(spentCalls, ["https://api.lk888.ai/v1/messages"]);
  assert.equal(handlePay("GET", "/api/board", {}, spentAuth, at + 1).body.turns, 0);

  const failed = signUp("routine-fail@b.c");
  const failedAuth = `Bearer ${failed.body.token}`;
  credit(failed.body.user.id, 1);
  handlePay("POST", "/api/cloud/desktops", {}, failedAuth, at);
  assert.equal(handlePay("PUT", "/api/cloud/computer/routines", {
    routines: [{ id: "fail", name: "失败", prompt: "这一条会失败", botId: "bot", schedule: { type: "once", at }, nextRunAt: at }],
  }, failedAuth, at).body.ok, true);
  hosts.length = 0;
  const failedRun = await tickAccountComputers(at, undefined, { env: routineEnv, fetchImpl: refuse });
  assert.equal(failedRun.some((item) => item.routineId === "fail"), true);
  assert.equal(hosts.length > 0, true);
  assert.equal(hosts.every((host) => host === "api.lk888.ai" || host === "api.lk666.ai"), true);
  assert.equal(handlePay("GET", "/api/board", {}, failedAuth, at).body.turns, 1);
  assert.equal((await handleDomesticChat("GET", "/api/conversations", {}, failedAuth)).body.conversations.length, 0);
  const after = hosts.length;
  const retry = await tickAccountComputers(at + 1, undefined, { env: routineEnv, fetchImpl: refuse });
  assert.equal(retry.some((item) => item.accountId === failed.body.user.id), false);
  assert.equal(hosts.length, after);
  assert.equal(handlePay("GET", "/api/board", {}, failedAuth, at + 1).body.turns, 1);
});

test("account deletion clears the mock disk, and calls deleteComputer only when Aliyun is configured", async () => {
  const quiet = signUp("delete-quiet@b.c");
  const quietAuth = `Bearer ${quiet.body.token}`;
  credit(quiet.body.user.id, 1);
  assert.equal(handlePay("POST", "/api/cloud/desktops", {}, quietAuth, clock).body.ok, true);
  const quietKept = accountComputerKept(quiet.body.user.id);
  assert.equal(typeof quietKept.diskId, "string");
  assert.equal(typeof quietKept.loginId, "string");
  let quietCalls = 0;
  const removed = await completeAccountDelete(handlePay("POST", "/api/account/delete", { confirm: true }, quietAuth, clock), {
    env: {},
    fetch: () => { quietCalls += 1; return Promise.reject(new Error("called")); },
  });
  assert.equal(quietCalls, 0);
  assert.equal(removed.body.ok, true);
  assert.equal(accountComputerKept(quiet.body.user.id).diskId, null);
  assert.equal(accountComputerKept(quiet.body.user.id).loginId, null);
  assert.equal(accountComputerKept(quiet.body.user.id).computer, null);

  const ali = {
    LINGQITU_ALIYUN_ACCESS_KEY_ID: "LTAI-test",
    LINGQITU_ALIYUN_ACCESS_KEY_SECRET: "test-secret",
    LINGQITU_ALIYUN_IMAGE_ID: "m-desktop",
    LINGQITU_ALIYUN_INSTANCE_TYPE: "ecs.e-c1m2.large",
    LINGQITU_ALIYUN_VSWITCH_ID: "vsw-1",
    LINGQITU_ALIYUN_SECURITY_GROUP_ID: "sg-1",
  };
  const created = signUp("delete-aliyun@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const other = signUp("delete-aliyun-other@b.c");
  const otherAuth = `Bearer ${other.body.token}`;
  credit(created.body.user.id, 1);
  credit(other.body.user.id, 1);
  assert.equal(handlePay("POST", "/api/cloud/desktops", {}, authorization, clock).body.ok, true);
  assert.equal(handlePay("POST", "/api/cloud/desktops", {}, otherAuth, clock).body.ok, true);
  const kept = accountComputerKept(created.body.user.id);
  const otherKept = accountComputerKept(other.body.user.id);
  const failed = await completeAccountDelete(handlePay("POST", "/api/account/delete", { confirm: true }, authorization, clock), {
    env: ali,
    fetch: async () => { throw new Error("down"); },
  });
  assert.equal(failed.status, 502);
  assert.equal(handlePay("GET", "/api/auth/me", {}, authorization).status, 200);
  assert.equal(accountComputerKept(created.body.user.id).diskId, kept.diskId);
  assert.equal(accountComputerKept(created.body.user.id).loginId, kept.loginId);
  const calls = [];
  const deleted = await completeAccountDelete(handlePay("POST", "/api/account/delete", { confirm: true }, authorization, clock), {
    env: ali,
    fetch: async (url, init) => {
      const parsed = new URL(url);
      const params = Object.fromEntries(parsed.searchParams);
      calls.push({ host: parsed.host, action: params.Action, region: params.RegionId, method: init?.method });
      if (params.Action === "DescribeInstances") {
        return { ok: true, status: 200, json: async () => ({ Instances: { Instance: [{ InstanceId: "i-hz-1", InstanceName: params.InstanceName, Status: "Stopped" }] } }) };
      }
      if (params.Action === "DeleteInstance") return { ok: true, status: 200, json: async () => ({}) };
      return { ok: false, status: 500, json: async () => ({ Code: "Unknown" }) };
    },
  });
  assert.equal(deleted.body.ok, true);
  assert.deepEqual(calls.map((item) => item.action), ["DescribeInstances", "DeleteInstance"]);
  assert.equal(calls.every((item) => item.host === "ecs.cn-hangzhou.aliyuncs.com" && item.region === "cn-hangzhou"), true);
  assert.equal(calls.some((item) => item.region === "us-west-1" || item.host.includes("us-west-1")), false);
  assert.equal(accountComputerKept(created.body.user.id).diskId, null);
  assert.equal(accountComputerKept(created.body.user.id).loginId, null);
  assert.equal(accountComputerKept(created.body.user.id).computer, null);
  assert.equal(accountComputerKept(other.body.user.id).diskId, otherKept.diskId);
  assert.equal(accountComputerKept(other.body.user.id).loginId, otherKept.loginId);
  assert.equal(handlePay("GET", "/api/auth/me", {}, otherAuth).status, 200);
});

test("spend, outbound, and delete wait for an exact nod, including under full access", async () => {
  const created = signUp("nod@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const other = signUp("nod-other@b.c");
  const otherAuth = `Bearer ${other.body.token}`;
  const at = clock;
  const chat = "把整段对话发给模型：收件箱里有合同";
  const screen = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
  const payload = { note: chat, conversation: chat, screenshot: screen, screen, command: "rm -rf /home", access: "full", fullAccess: true, approvalMode: "full" };
  for (const category of ["spend", "outbound", "delete"]) {
    for (const confirm of [undefined, false, "true"]) {
      const refused = handlePay("POST", "/api/approvals", { ...payload, category, ...(confirm === undefined ? {} : { confirm }) }, authorization, at);
      assert.equal(refused.status, 400);
      assert.equal(refused.body.ok, false);
      assert.equal(refused.body.performed, false);
      assert.equal(refused.body.message, NOD_REFUSED[category]);
      assert.equal(JSON.stringify(refused.body).includes(chat), false);
      assert.equal(JSON.stringify(refused.body).includes(screen), false);
    }
  }
  assert.deepEqual(handlePay("GET", "/api/approvals", {}, authorization, at).body.approvals, []);
  assert.equal(handlePay("POST", "/api/approvals", { category: "chat", confirm: true, ...payload }, authorization, at).status, 400);
  assert.deepEqual(handlePay("GET", "/api/approvals", {}, authorization, at).body.approvals, []);
  const granted = [];
  for (const category of ["spend", "outbound", "delete"]) {
    const posted = handlePay("POST", "/api/approvals", { ...payload, category, confirm: true }, authorization, at);
    assert.equal(posted.status, 200);
    assert.equal(posted.body.performed, true);
    assert.deepEqual(posted.body.approval, { at, category, outcome: "granted" });
    assert.equal(JSON.stringify(posted.body).includes(chat), false);
    assert.equal(JSON.stringify(posted.body).includes(screen), false);
    granted.push({ at, category, outcome: "granted" });
  }
  assert.deepEqual(handlePay("GET", "/api/approvals", {}, authorization, at).body.approvals, granted);
  const declined = handlePay("POST", "/api/approvals", { ...payload, category: "spend", confirm: false }, authorization, at);
  assert.equal(declined.body.performed, false);
  assert.deepEqual(handlePay("GET", "/api/approvals", {}, authorization, at).body.approvals, granted);
  const file = join(mkdtempSync(join(tmpdir(), "pay-approvals-")), "state.json");
  savePayState(file);
  const disk = readFileSync(file, "utf8");
  assert.equal(disk.includes(chat), false);
  assert.equal(disk.includes(screen), false);
  assert.equal(disk.includes("rm -rf"), false);
  assert.equal(disk.includes("\"spend\""), true);
  assert.equal(disk.includes("\"granted\""), true);
  const kept = handlePay("POST", "/api/approvals", { category: "delete", confirm: true }, otherAuth, at);
  assert.equal(kept.body.performed, true);
  const removed = await completeAccountDelete(handlePay("POST", "/api/account/delete", { confirm: true }, authorization, at), { env: {} });
  assert.equal(removed.body.ok, true);
  assert.equal(handlePay("GET", "/api/approvals", {}, authorization, at).status, 401);
  savePayState(file);
  const after = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(after.approvals.some(([, row]) => row.userId === created.body.user.id), false);
  assert.equal(after.approvals.some(([, row]) => row.userId === other.body.user.id && row.category === "delete" && row.outcome === "granted"), true);
  assert.equal(JSON.stringify(after.approvals).includes(chat), false);
});

test("a video hold past two hours is refunded when the board is read", async () => {
  const created = signUp("stale-video@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const uid = created.body.user.id;
  credit(uid, 1);
  const media = createMockMedia();
  const opened = await handleDomesticVideo("POST", "/api/cloud/videos", { job: "稍后才好" }, authorization, clock, { media });
  assert.equal(opened.body.ok, true);
  assert.equal(handlePay("GET", "/api/board", {}, authorization, clock).body.turns, 0);
  const later = handlePay("GET", "/api/board", {}, authorization, clock + 2 * 60 * 60 * 1000 + 1);
  assert.equal(later.body.turns, 1);
  assert.equal(media.complete([...media.jobs.keys()][0], "late"), true);
  const polled = await handleDomesticVideo("GET", `/api/cloud/videos/${opened.body.id}`, {}, authorization, clock + 2 * 60 * 60 * 1000 + 2, { media });
  assert.equal(polled.body.status, "cancelled");
  assert.equal(polled.body.turns, 1);
  assert.equal(polled.body.result, undefined);
});

const { publicKey: alipayPem, privateKey: alipaySecret } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const alipayKey = alipayPublicKey(alipayPem.export({ type: "spki", format: "pem" }));

function signedNotify(fields) {
  const params = { trade_no: BigInt("0x" + fields.out_trade_no.slice(1)).toString(), app_id: pagePayAppId, seller_id: "2088000000000001", ...fields };
  const sign = createSign("RSA-SHA256").update(alipaySignContent(params)).sign(alipaySecret).toString("base64");
  return { ...params, sign_type: "RSA2", sign };
}

test("a verified notify does not pay the order or grant quota while payments are closed", () => {
  const created = signUp("alipay@b.c");
  const authorization = `Bearer ${created.body.token}`;
  credit(created.body.user.id, 3);
  const placed = handlePay("POST", "/api/orders", { packageId: "p70" }, authorization);
  const order = placed.body.order;
  assert.equal(order.status, "pending");
  assert.equal(order.payUrl, undefined);
  assert.equal(handlePay("GET", "/api/packages", {}, "").body.payments, false);
  const opts = { alipayPublicKey: alipayKey };
  const paid = signedNotify({ out_trade_no: order.id, total_amount: order.amount, trade_status: "TRADE_SUCCESS" });
  const first = handlePay("POST", "/api/alipay/notify", paid, "", clock, opts);
  assert.equal(first.body, "failure");
  const after = handlePay("GET", `/api/orders/${order.id}`, {}, authorization).body.order;
  assert.equal(after.status, "pending");
  assert.equal(after.paidAt, undefined);
  assert.equal(after.granted, undefined);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 3);
  const again = handlePay("POST", "/api/alipay/notify", paid, "", clock, opts);
  assert.equal(again.body, "failure");
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 3);
  const forged = handlePay("POST", "/api/alipay/notify", { ...paid, total_amount: "71.00" }, "", clock, opts);
  assert.equal(forged.body, "failure");
  const recurring = signedNotify({ out_trade_no: order.id, total_amount: order.amount, trade_status: "TRADE_SUCCESS", agreement_no: "a-1" });
  assert.equal(handlePay("POST", "/api/alipay/notify", recurring, "", clock, opts).body, "failure");
  const other = handlePay("POST", "/api/orders", { packageId: "p1400" }, authorization);
  const mismatch = signedNotify({ out_trade_no: other.body.order.id, total_amount: "1.00", trade_status: "TRADE_SUCCESS" });
  assert.equal(handlePay("POST", "/api/alipay/notify", mismatch, "", clock, opts).body, "failure");
  assert.equal(handlePay("GET", `/api/orders/${other.body.order.id}`, {}, authorization).body.order.status, "pending");
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 3);
});

const pagePayAppId = "8".repeat(16);
const pagePayPrivatePem = alipaySecret.export({ type: "pkcs8", format: "pem" });
const pagePayPublicPem = alipayPem.export({ type: "spki", format: "pem" });

function pagePayEnv(extra = {}) {
  return {
    LINGQITU_ALIPAY_APP_ID: pagePayAppId,
    LINGQITU_ALIPAY_SELLER_ID: "2088000000000001",
    LINGQITU_ALIPAY_PRIVATE_KEY: pagePayPrivatePem,
    LINGQITU_ALIPAY_PUBLIC_KEY: pagePayPublicPem,
    ...extra,
  };
}

test("a closed checkout does not read Alipay key material or return a pay URL", () => {
  const example = readFileSync(new URL("./.env.example", import.meta.url), "utf8");
  assert.match(example, /^LINGQITU_ALIPAY_APP_ID=$/m);
  assert.match(example, /^LINGQITU_ALIPAY_PRIVATE_KEY=$/m);
  assert.match(example, /^LINGQITU_ALIPAY_PUBLIC_KEY=$/m);
  assert.equal(example.includes("BEGIN"), false);
  const seen = [];
  const env = new Proxy({}, { get(_target, prop) { seen.push(String(prop)); return undefined; } });
  assert.equal(payAlipay(env), null);
  assert.deepEqual(seen, []);
  assert.equal(payAlipay(pagePayEnv(), true).appId, pagePayAppId);
  assert.equal(payAlipay(pagePayEnv({ LINGQITU_ALIPAY_PRIVATE_KEY: "" }), true), null);
  assert.equal(alipayCredentials(pagePayEnv({ LINGQITU_ALIPAY_PUBLIC_KEY: "" })), null);
  const created = signUp("closed-pay@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = (...args) => {
    calls.push(String(args[0]));
    return Promise.reject(new Error("stubbed"));
  };
  try {
    const placed = handlePay("POST", "/api/orders", { packageId: "p140" }, authorization, clock, { alipay: payAlipay(pagePayEnv(), true) });
    assert.equal(placed.body.order.status, "pending");
    assert.equal(placed.body.payUrl, undefined);
    assert.equal(handlePay("GET", "/api/packages", {}, "").body.payments, false);
    assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 0);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test("an opened test checkout returns a signed page-pay URL and does not grant quota or call Alipay", () => {
  const created = signUp("page-pay@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const open = { paymentsOpen: true, alipay: payAlipay(pagePayEnv(), true), alipayPublicKey: alipayKey };
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = (...args) => {
    calls.push(String(args[0]));
    return Promise.reject(new Error("stubbed"));
  };
  try {
    assert.equal(handlePay("GET", "/api/packages", {}, "").body.payments, false);
    assert.equal(handlePay("GET", "/api/packages", {}, "", clock, { paymentsOpen: true }).body.payments, true);
    const missing = handlePay("POST", "/api/orders", { packageId: "p70" }, authorization, clock, { paymentsOpen: true });
    assert.equal(missing.body.order.status, "pending");
    assert.equal(missing.body.payUrl, undefined);
    assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 0);
    const placed = handlePay("POST", "/api/orders", { packageId: "p70" }, authorization, clock, open);
    const order = placed.body.order;
    assert.equal(order.status, "pending");
    assert.equal(order.payUrl, undefined);
    assert.equal(order.granted, undefined);
    const payUrl = placed.body.payUrl;
    const accepted = alipayPagePayUrl(payUrl);
    assert.equal(accepted.startsWith("https://openapi.alipay.com/gateway.do?"), true);
    assert.equal(new URL(accepted).hostname, "openapi.alipay.com");
    assert.equal(new URL(accepted).pathname, "/gateway.do");
    const params = Object.fromEntries(new URL(accepted).searchParams);
    assert.equal(params.method, "alipay.trade.page.pay");
    assert.equal(params.app_id, pagePayAppId);
    assert.equal(params.notify_url, "https://vgyryo.com/api/alipay/notify");
    assert.equal(params.return_url, "https://vgyryo.com/app/");
    const biz = JSON.parse(params.biz_content);
    assert.equal(biz.out_trade_no, order.id);
    assert.equal(biz.total_amount, order.amount);
    assert.equal(biz.total_amount, "70.00");
    assert.equal(biz.product_code, "FAST_INSTANT_TRADE_PAY");
    assert.equal(biz.subject, "灵启途套餐 70");
    assert.equal(createVerify("RSA-SHA256").update(alipayRequestSignContent(params), "utf8").verify(alipayKey, params.sign, "base64"), true);
    assert.equal(JSON.stringify(placed.body).includes("BEGIN"), false);
    assert.equal(JSON.stringify(placed.body).includes(pagePayPrivatePem), false);
    assert.equal(handlePay("GET", `/api/orders/${order.id}`, {}, authorization).body.order.status, "pending");
    assert.equal(handlePay("GET", `/api/orders/${order.id}`, {}, authorization).body.payUrl, undefined);
    assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 0);
    const file = join(mkdtempSync(join(tmpdir(), "pay-url-")), "state.json");
    savePayState(file);
    const disk = readFileSync(file, "utf8");
    assert.equal(disk.includes("gateway.do"), false);
    assert.equal(disk.includes(pagePayAppId), false);
    assert.equal(disk.includes("BEGIN"), false);
    const paid = signedNotify({ out_trade_no: order.id, total_amount: order.amount, trade_status: "TRADE_SUCCESS" });
    assert.equal(handlePay("POST", "/api/alipay/notify", paid, "", clock, { alipayPublicKey: alipayKey }).body, "failure");
    assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 0);
    const mismatch = signedNotify({ out_trade_no: order.id, total_amount: "70.01", trade_status: "TRADE_SUCCESS" });
    assert.equal(handlePay("POST", "/api/alipay/notify", mismatch, "", clock, open).body, "failure");
    assert.equal(handlePay("GET", `/api/orders/${order.id}`, {}, authorization).body.order.status, "pending");
    assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 0);
    for (const mismatch of [{ app_id: "9".repeat(16) }, { seller_id: "9".repeat(16) }, { seller_id: "" }]) {
      const wrong = signedNotify({ out_trade_no: order.id, total_amount: order.amount, trade_status: "TRADE_SUCCESS", ...mismatch });
      assert.equal(handlePay("POST", "/api/alipay/notify", wrong, "", clock, open).body, "failure");
      assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 0);
    }
    const first = handlePay("POST", "/api/alipay/notify", paid, "", clock, open);
    assert.equal(first.body, "success");
    const after = handlePay("GET", `/api/orders/${order.id}`, {}, authorization).body.order;
    assert.equal(after.status, "paid");
    assert.equal(after.granted, 70);
    assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 70);
    assert.equal(handlePay("POST", "/api/alipay/notify", paid, "", clock, open).body, "success");
    assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 70);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test("awake time moves only from a signed note, and a login cannot start or stop it", () => {
  const created = signUp("awake@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const uid = created.body.user.id;
  credit(uid, 5);
  const rate = { awakeMsPerUnit: 1000, idleMs: 1000 };
  const at = clock;
  const note = (n, phase) => ({ report: signAwake(privateKey(us.privateKey), { uid, n, phase }) });
  const session = handlePay("POST", "/api/cloud/computer/awake", { phase: "start", elapsed: 999999 }, authorization, at, rate);
  assert.equal(session.status, 404);
  assert.equal(handlePay("GET", "/api/board", {}, authorization, at).body.turns, 5);
  const start = handlePay("POST", "/api/cloud/awake", note(1, "start"), "", at, rate);
  assert.equal(start.body.ok, true);
  assert.equal(start.body.turns, 4);
  const again = handlePay("POST", "/api/cloud/awake", note(2, "start"), "", at + 100, rate);
  assert.equal(again.body.started, false);
  assert.equal(again.body.turns, 4);
  const steered = handlePay("POST", "/api/cloud/computer/awake", { phase: "stop" }, authorization, at + 100, rate);
  assert.equal(steered.status, 404);
  assert.equal(handlePay("GET", "/api/board", {}, authorization, at + 100).body.turns, 4);
  const stop = handlePay("POST", "/api/cloud/awake", note(1, "stop"), "", at + 2500, rate);
  assert.equal(stop.body.asleep, false);
  assert.equal(stop.body.charged, 3);
  assert.equal(stop.body.turns, 2);
  const asleep = handlePay("POST", "/api/cloud/awake", note(3, "stop"), "", at + 9_000, rate);
  assert.equal(asleep.body.asleep, true);
  assert.equal(asleep.body.charged, 0);
  assert.equal(handlePay("GET", "/api/board", {}, authorization, at + 9_000).body.turns, 2);
  const quiet = handlePay("POST", "/api/cloud/awake", note(4, "start"), "", at + 9_000, {});
  assert.equal(quiet.body.turns, 2);
  const still = handlePay("POST", "/api/cloud/awake", note(4, "stop"), "", at + 99_000, {});
  assert.equal(still.body.turns, 2);
});

test("a signed awake note is applied once, and a monthly pack is spent before credit", () => {
  const created = signUp("packs@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const uid = created.body.user.id;
  const at = clock;
  assert.equal(grantPack(uid, { kind: "monthly", amount: 2, expiresAt: at + 1_000 }, at), true);
  assert.equal(credit(uid, 1, at), true);
  assert.equal(handlePay("GET", "/api/board", {}, authorization, at).body.turns, 3);
  const note = signAwake(privateKey(us.privateKey), { uid, n: 1, phase: "start" });
  const rate = { awakeMsPerUnit: 1000, idleMs: 1000 };
  const start = handlePay("POST", "/api/cloud/awake", { report: note }, "", at, rate);
  assert.equal(start.body.turns, 2);
  const duplicate = handlePay("POST", "/api/cloud/awake", { report: note }, "", at + 10, rate);
  assert.equal(duplicate.body.duplicate, true);
  assert.equal(duplicate.body.turns, 2);
  const stop = signAwake(privateKey(us.privateKey), { uid, n: 1, phase: "stop" });
  assert.equal(handlePay("POST", "/api/cloud/awake", { report: stop }, "", at + 100, rate).body.turns, 2);
  assert.equal(handlePay("POST", "/api/cloud/awake", { report: stop }, "", at + 100, rate).body.duplicate, true);
  assert.equal(handlePay("GET", "/api/board", {}, authorization, at + 1_000).body.turns, 1);
  const opened = handlePay("POST", "/api/cloud/tasks", {}, authorization, at + 1_000);
  assert.equal(opened.body.turns, 0);
  handlePay("POST", `/api/cloud/tasks/${opened.body.task.id}/settle`, {}, authorization, at + 1_000);
  assert.equal(handlePay("GET", "/api/board", {}, authorization, at + 1_000).body.turns, 1);
});

test("support answers with the order and the balance for a tracking number, and nothing else", () => {
  const created = signUp("support@b.c");
  const authorization = `Bearer ${created.body.token}`;
  credit(created.body.user.id, 3);
  const placed = handlePay("POST", "/api/orders", { packageId: "p140" }, authorization);
  const tracking = placed.body.order.id;
  const found = handlePay("POST", "/api/support", { tracking: `  ${tracking}  ` }, "");
  assert.equal(found.body.ok, true);
  assert.equal(found.body.tracking, tracking);
  assert.equal(found.body.order.status, "pending");
  assert.equal(found.body.order.packageId, "p140");
  assert.equal(found.body.order.package, "灵启途套餐 140");
  assert.equal(found.body.order.amount, "140.00");
  assert.equal(found.body.order.currency, "CNY");
  assert.equal(found.body.order.paidAt, null);
  assert.equal(found.body.order.createdAt, placed.body.order.createdAt);
  assert.equal(found.body.usage.turns, 3);
  assert.equal(found.body.usage.total, 3);
  assert.equal(found.body.usage.granted, 3);
  assert.equal(found.body.usage.remaining, 3);
  assert.equal(found.body.usage.used, 0);
  assert.equal(found.body.usage.held, 0);
  assert.deepEqual(Object.keys(found.body).sort(), ["ok", "order", "tracking", "usage"]);
  assert.deepEqual(Object.keys(found.body.order).sort(), ["amount", "createdAt", "currency", "package", "packageId", "paidAt", "status"]);
  assert.deepEqual(Object.keys(found.body.usage).sort(), ["granted", "held", "remaining", "total", "turns", "used"]);
  const text = JSON.stringify(found.body);
  assert.equal(text.includes("support@b.c"), false);
  assert.equal(text.includes("long-enough"), false);
  assert.equal(text.includes("messages"), false);
  assert.equal(text.includes("screen"), false);
  assert.equal(text.includes(created.body.user.id), false);
  assert.equal(text.includes(created.body.token), false);
  const miss = { ok: false, message: "没有这张订单" };
  assert.deepEqual(handlePay("POST", "/api/support", { tracking: "missing" }, "").body, miss);
  assert.equal(handlePay("POST", "/api/support", { tracking: "missing" }, "").status, 404);
});

test("support lookup reads one paid order and refuses every other identifier", async () => {
  const created = signUp("paid-support@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const other = signUp("other-support@b.c");
  const otherAuth = `Bearer ${other.body.token}`;
  credit(other.body.user.id, 2);
  const otherOrder = handlePay("POST", "/api/orders", { packageId: "p140" }, otherAuth);
  const placed = handlePay("POST", "/api/orders", { packageId: "p700" }, authorization, clock);
  const tracking = placed.body.order.id;
  const open = { paymentsOpen: true, alipay: payAlipay(pagePayEnv(), true), alipayPublicKey: alipayKey };
  const paid = signedNotify({ out_trade_no: tracking, total_amount: placed.body.order.amount, trade_status: "TRADE_SUCCESS" });
  assert.equal(handlePay("POST", "/api/alipay/notify", paid, "", clock, open).body, "success");
  assert.equal(handlePay("GET", "/api/packages", {}, "").body.payments, false);
  assert.equal(handlePay("GET", "/api/board", {}, authorization, clock).body.turns, 700);
  const talk = "对话正文甲乙丙";
  const reply = "回复正文丁戊己";
  const videoJob = "视频提示庚辛壬";
  const videoResult = "成片地址癸子丑";
  const operation = "操作记录寅卯辰";
  const shot = "data:image/png;base64,SCREENSHOT-SECRET-LOOKUP";
  const recording = "recording-secret-blob-lookup";
  const engineKey = "sk-own-engine-secret-lookup";
  const chatted = await handleDomesticChat("POST", "/api/chat", {
    message: talk, screen: shot, screenshot: shot, recording, operations: [{ log: operation }],
  }, authorization, clock, { env: CHAT_ENV, fetchImpl: async () => anthropicReply(reply) });
  assert.equal(chatted.body.ok, true);
  const media = createMockMedia();
  const video = await handleDomesticVideo("POST", "/api/cloud/videos", { job: videoJob }, authorization, clock, { media });
  assert.equal(video.body.status, "pending");
  assert.equal(media.complete([...media.jobs.keys()][0], videoResult), true);
  const polled = await handleDomesticVideo("GET", `/api/cloud/videos/${video.body.id}`, {}, authorization, clock, { media });
  assert.equal(polled.body.status, "done");
  assert.equal(polled.body.result, videoResult);
  const paired = handlePay("POST", "/api/cloud/desktops", {}, authorization, clock);
  const opened = handlePay("POST", "/api/cloud/computer/open", { desktopId: paired.body.desktop.id }, authorization, clock);
  assert.equal(opened.body.ok, true);
  const kept = accountComputerKept(created.body.user.id);
  const stored = handlePay("PUT", "/api/cloud/computer/routines", {
    routines: [{ id: "once", name: "早报", prompt: operation, botId: "bot", schedule: { type: "once", at: clock + 86_400_000 }, nextRunAt: clock + 86_400_000 }],
  }, authorization, clock);
  assert.equal(stored.body.ok, true);
  const found = handlePay("POST", "/api/support", {
    tracking,
    conversationId: chatted.body.conversationId,
    accountId: other.body.user.id,
    message: talk,
    messages: [{ role: "user", content: talk }],
    screenshot: shot,
    screen: shot,
    recording,
    operations: [{ log: operation }],
    key: engineKey,
    frame: opened.body.frame.token,
  }, otherAuth, clock);
  assert.equal(found.status, 200);
  assert.equal(found.body.tracking, tracking);
  assert.equal(found.body.order.status, "paid");
  assert.equal(found.body.order.packageId, "p700");
  assert.equal(found.body.order.package, "灵启途套餐 700");
  assert.equal(found.body.order.amount, "700.00");
  assert.equal(found.body.order.currency, "CNY");
  assert.equal(typeof found.body.order.paidAt, "string");
  assert.equal(found.body.usage.granted, 700);
  assert.equal(found.body.usage.remaining, 698);
  assert.equal(found.body.usage.used, 2);
  assert.equal(found.body.usage.held, 0);
  assert.equal(found.body.usage.turns, 698);
  const text = JSON.stringify(found.body);
  for (const secret of [
    talk, reply, videoJob, videoResult, operation, shot, recording, engineKey,
    created.body.user.email, created.body.token, other.body.token, other.body.user.email,
    otherOrder.body.order.id, chatted.body.conversationId, video.body.id,
    opened.body.frame.token, paired.body.token, kept.diskId, kept.loginId, CHAT_KEY,
  ]) assert.equal(text.includes(secret), false, secret);
  const otherFound = handlePay("POST", "/api/support", { tracking: otherOrder.body.order.id }, "");
  assert.equal(otherFound.body.order.status, "pending");
  assert.equal(otherFound.body.order.amount, "140.00");
  assert.equal(otherFound.body.usage.granted, 2);
  assert.equal(otherFound.body.usage.remaining, 2);
  assert.equal(JSON.stringify(otherFound.body).includes(talk), false);
  assert.equal(JSON.stringify(otherFound.body).includes(tracking), false);
  const miss = { ok: false, message: "没有这张订单" };
  const unknown = `o${"ab".repeat(16)}`;
  for (const trackingValue of [
    undefined, "", "   ", unknown, created.body.user.id, created.body.user.email, created.body.token,
    chatted.body.conversationId, opened.body.frame.token, paired.body.token, kept.diskId, kept.loginId,
    video.body.id, other.body.user.id,
  ]) {
    const refused = handlePay("POST", "/api/support", {
      tracking: trackingValue, conversationId: chatted.body.conversationId, screenshot: shot, recording, message: talk,
    }, authorization);
    assert.equal(refused.status, 404);
    assert.deepEqual(refused.body, miss);
  }
  assert.deepEqual(handlePay("POST", "/api/support", {}, "").body, miss);
  assert.deepEqual(handlePay("POST", "/api/support", null, "").body, miss);
  assert.deepEqual(handlePay("POST", "/api/support", { conversationId: chatted.body.conversationId }, "").body, miss);
  assert.equal(handlePay("GET", "/api/support", { tracking }, "").status, 404);
  assert.equal(JSON.stringify(handlePay("GET", "/api/support", { tracking }, "").body).includes(tracking), false);
  assert.equal(handlePay("GET", "/api/orders", {}, authorization).status, 404);
  assert.equal(JSON.stringify(handlePay("GET", "/api/orders", {}, authorization).body).includes(talk), false);
  assert.equal(handlePay("POST", `/api/support?tracking=${tracking}`, {}, "").status, 404);
  assert.equal(JSON.stringify(handlePay("POST", `/api/support?tracking=${tracking}`, {}, "").body).includes(tracking), false);
  const page = handlePay("GET", "/support", {}, "");
  assert.equal(page.type, "html");
  const html = String(page.body);
  assert.match(html, /只凭订单追踪号查询这一张订单和额度/);
  assert.match(html, /这里没有对话，也没有屏幕/);
  assert.equal(html.includes("innerHTML"), false);
  assert.equal(html.includes("result.message"), false);
  assert.equal(html.includes("api.openai.com"), false);
  assert.equal(html.includes("us.vgyryo.com"), false);
  for (const word of ["messages", "screenshot", "recording", "frame", "token", "conversation", "diskId", "loginId"]) {
    assert.equal(html.includes(word), false, word);
  }
  for (const secret of [talk, reply, videoJob, videoResult, operation, shot, opened.body.frame.token, kept.diskId]) {
    assert.equal(html.includes(secret), false, secret);
  }
  const help = readFileSync(new URL("../../site/help/index.html", import.meta.url), "utf8");
  const lookup = help.slice(help.indexOf('id="support"'));
  assert.match(lookup, /payOrigin \+ "\/api\/support"/);
  assert.equal(lookup.includes("innerHTML"), false);
  assert.equal(lookup.includes("screenshot"), false);
  assert.equal(lookup.includes("recording"), false);
  assert.equal(lookup.includes(".messages"), false);
});

test("deleting the account removes the Shenzhen login and keeps the order lookup", async () => {
  const created = signUp("gone@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const other = handlePay("POST", "/api/auth/login", { email: "gone@b.c", password: "long-enough" }, "");
  const placed = handlePay("POST", "/api/orders", { packageId: "p70" }, authorization);
  const paired = handlePay("POST", "/api/cloud/desktops", {}, authorization, clock);
  assert.equal(handlePay("POST", "/api/account/delete", {}, authorization).status, 400);
  assert.equal(handlePay("GET", "/api/auth/me", {}, authorization).status, 200);
  const pending = handlePay("POST", "/api/account/delete", { confirm: true }, authorization, clock);
  assert.equal(pending.body.ok, true);
  assert.equal(pending.body.pass, undefined);
  assert.equal(usDeleteOrigin({}), null);
  let called = 0;
  const deleted = await completeAccountDelete(pending, { env: {}, fetch: () => { called += 1; return Promise.reject(new Error("called")); } });
  assert.equal(called, 0);
  assert.equal(deleted.body.ok, true);
  assert.equal(deleted.body.pass, undefined);
  assert.equal(handlePay("GET", "/api/auth/me", {}, authorization).status, 401);
  assert.equal(handlePay("GET", "/api/auth/me", {}, `Bearer ${other.body.token}`).status, 401);
  assert.equal(handlePay("GET", "/api/cloud/computer", {}, authorization).status, 401);
  assert.equal(handlePay("POST", "/api/auth/login", { email: "gone@b.c", password: "long-enough" }, "").body.ok, false);
  const found = handlePay("POST", "/api/support", { tracking: placed.body.order.id }, "");
  assert.equal(found.body.order.status, "pending");
  assert.equal(found.body.usage.turns, null);
  assert.equal(found.body.usage.granted, null);
  assert.equal(found.body.usage.remaining, null);
  assert.equal(found.body.usage.used, null);
  assert.equal(JSON.stringify(found.body).includes("gone@b.c"), false);
  assert.equal(JSON.stringify(found.body).includes(paired.body.token), false);
  assert.equal(JSON.stringify(deleted.body).includes(paired.body.token), false);
});

test("a set US origin receives the delete pass before the Shenzhen account is removed", async () => {
  const created = signUp("relay@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const seen = [];
  const server = createServer((request, response) => {
    seen.push({ method: request.method, path: request.url, authorization: request.headers.authorization });
    response.writeHead(request.url === "/api/account/delete" ? 200 : 404);
    response.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const origin = usDeleteOrigin({ LINGQITU_US_ORIGIN: `http://127.0.0.1:${server.address().port}` });
    const pending = handlePay("POST", "/api/account/delete", { confirm: true }, authorization, clock);
    const refused = await completeAccountDelete(pending, {
      origin,
      env: {},
      fetch: async () => ({ ok: false }),
    });
    assert.equal(refused.status, 502);
    assert.equal(handlePay("GET", "/api/auth/me", {}, authorization).status, 200);
    const deleted = await completeAccountDelete(pending, { origin, env: {} });
    assert.equal(deleted.body.ok, true);
    assert.equal(deleted.body.pass, undefined);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].method, "POST");
    assert.equal(seen[0].path, "/api/account/delete");
    assert.equal(readPass(passKey, seen[0].authorization.replace(/^Bearer /, ""), clock)?.kind, "delete");
    assert.equal(readPass(passKey, seen[0].authorization.replace(/^Bearer /, ""), clock)?.uid, created.body.user.id);
    assert.equal(handlePay("GET", "/api/auth/me", {}, authorization).status, 401);
    assert.equal(usDeleteOrigin({ LINGQITU_US_ORIGIN: "http://192.0.2.1" }), null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

const CHAT_KEY = "fixture-lk666-key";
const CHAT_ENV = { LINGQITU_LK666_KEY: CHAT_KEY };

function anthropicReply(text) {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ content: [{ type: "text", text }] }),
  };
}

test("hosted chat stays on Shenzhen, keeps the thread, and leaves the model name and the key out of the reply", async () => {
  const source = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(source, /await handleDomesticChat/);
  assert.match(source, /const PAYMENTS_OPEN = false;/);
  const created = signUp("archive@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const other = signUp("archive-other@b.c");
  const otherAuth = `Bearer ${other.body.token}`;
  credit(created.body.user.id, 2);
  const seen = [];
  const fetchImpl = async (url, init) => {
    const href = String(url);
    seen.push(href);
    const host = new URL(href).hostname;
    assert.equal(host === "api.openai.com" || host === "us.vgyryo.com", false, href);
    assert.equal(JSON.parse(init.body).messages.some((row) => typeof row.content !== "string" || row.content.includes("frame")), false);
    return anthropicReply(seen.length === 1 ? "先做这一件。" : "然后做第二件。");
  };
  const named = await handleDomesticChat("POST", "/api/chat", { message: "你好", model: "not-listed" }, authorization, clock, { env: CHAT_ENV, fetchImpl });
  assert.equal(named.status, 400);
  assert.equal(JSON.stringify(named.body).includes("not-listed"), false);
  assert.equal(JSON.stringify(named.body).includes("op-5-5"), false);
  assert.equal(seen.length, 0);
  const screen = await handleDomesticChat("POST", "/api/chat", {
    message: "帮我排一下", screen: "frame", operations: [{ click: 1 }],
  }, authorization, clock, { env: CHAT_ENV, fetchImpl });
  assert.equal(screen.body.ok, true);
  assert.equal(screen.body.choices[0].message.content, "先做这一件。");
  assert.equal(Object.hasOwn(screen.body, "model"), false);
  assert.equal(JSON.stringify(screen.body).includes(CHAT_KEY), false);
  assert.equal(JSON.stringify(screen.body).includes("op-5-5"), false);
  assert.equal(screen.body.turns, 1);
  const board = JSON.stringify(handlePay("GET", "/api/board", {}, authorization).body);
  assert.equal(board.includes("帮我排一下"), false);
  assert.equal(board.includes("先做这一件"), false);
  const id = screen.body.conversationId;
  const again = await handleDomesticChat("POST", "/api/chat", { conversationId: id, message: "然后呢" }, authorization, clock + 1, { env: CHAT_ENV, fetchImpl });
  assert.equal(again.body.conversationId, id);
  assert.equal(again.body.turns, 0);
  const mine = await handleDomesticChat("GET", `/api/conversations/${id}`, {}, authorization);
  assert.deepEqual(mine.body.conversation.messages.map((turn) => turn.content), ["帮我排一下", "先做这一件。", "然后呢", "然后做第二件。"]);
  assert.equal((await handleDomesticChat("GET", `/api/conversations/${id}`, {}, otherAuth)).status, 404);
  assert.equal((await handleDomesticChat("GET", "/api/conversations", {}, otherAuth)).body.conversations.length, 0);
  const list = await handleDomesticChat("GET", "/api/conversations", {}, authorization);
  assert.equal(list.body.conversations[0].id, id);
  const file = join(mkdtempSync(join(tmpdir(), "pay-archive-")), "state.json");
  savePayState(file);
  const disk = readFileSync(file, "utf8");
  assert.equal(disk.includes("帮我排一下"), true);
  assert.equal(disk.includes(CHAT_KEY), false);
  assert.equal(disk.includes("op-5-5"), false);
  loadPayState(join(file, "..", "missing.json"));
  assert.equal((await handleDomesticChat("GET", `/api/conversations/${id}`, {}, authorization)).status, 401);
  loadPayState(file);
  assert.equal((await handleDomesticChat("GET", `/api/conversations/${id}`, {}, authorization)).body.conversation.messages.length, 4);
  const spent = await handleDomesticChat("POST", "/api/chat", { conversationId: id, message: "还有吗" }, authorization, clock + 2, { env: CHAT_ENV, fetchImpl });
  assert.equal(spent.body.ok, false);
  assert.equal(spent.body.message, "额度已用完。");
  assert.equal(seen.length, 2);
  const unpaid = signUp("archive-unpaid@b.c");
  const blocked = await handleDomesticChat("POST", "/api/chat", { message: "你好" }, `Bearer ${unpaid.body.token}`, clock, {
    env: CHAT_ENV,
    fetchImpl: async () => { throw new Error("unpaid"); },
  });
  assert.equal(blocked.body.message, UNPAID_CHAT);
  credit(created.body.user.id, 1);
  const missingKey = await handleDomesticChat("POST", "/api/chat", { message: "你好" }, authorization, clock, {
    env: {},
    fetchImpl: async () => { throw new Error("no key"); },
  });
  assert.equal(missingKey.body.message, "云端对话暂不可用");
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 1);
  const pending = handlePay("POST", "/api/account/delete", { confirm: true }, authorization, clock);
  await completeAccountDelete(pending, { env: {} });
  assert.equal(readFileSync(file, "utf8").includes("帮我排一下"), true);
  savePayState(file);
  assert.equal(readFileSync(file, "utf8").includes("帮我排一下"), false);
});

test("a paid catalog pick is named, and a model field cannot skip the payment gate", async () => {
  const created = signUp("manual-route@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const seen = [];
  const fetchImpl = async (url, init) => {
    const href = String(url);
    const host = new URL(href).hostname;
    const body = JSON.parse(init.body);
    seen.push({ host, model: body.model });
    assert.equal(host === "api.openai.com" || host === "us.vgyryo.com" || host === "api.lk666.ai", false, href);
    if (body.model === "op-5-5" && seen.filter((row) => row.model === "op-5-5").length === 1) {
      return { ok: false, status: 500, text: async () => "" };
    }
    return anthropicReply("好");
  };
  const unpaid = await handleDomesticChat("POST", "/api/chat", { message: "你好", model: "op-5-5" }, authorization, clock, { env: CHAT_ENV, fetchImpl });
  assert.equal(unpaid.body.ok, false);
  assert.equal(unpaid.body.message, UNPAID_CHAT);
  assert.equal(JSON.stringify(unpaid.body).includes("op-5-5"), false);
  const bogusUnpaid = await handleDomesticChat("POST", "/api/chat", { message: "你好", model: "gpt-5" }, authorization, clock, { env: CHAT_ENV, fetchImpl });
  assert.equal(bogusUnpaid.body.message, UNPAID_CHAT);
  assert.equal(seen.length, 0);

  credit(created.body.user.id, 6);
  const paidBogus = await handleDomesticChat("POST", "/api/chat", { message: "乱写", model: "gpt-5" }, authorization, clock, { env: CHAT_ENV, fetchImpl });
  assert.equal(paidBogus.status, 400);
  assert.equal(paidBogus.body.ok, false);
  assert.equal(JSON.stringify(paidBogus.body).includes("gpt-5"), false);
  assert.equal(seen.length, 0);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 6);
  const labels = [
    ["op-5-5", "OP-5.5"],
    ["sn-5-5", "sn-5-5"],
    ["fb-5-2", "fb-5-2"],
    ["hk-5-5", "hk-5-5"],
  ];
  let manualId = "";
  for (const [id, label] of labels) {
    const before = seen.length;
    const result = await handleDomesticChat("POST", "/api/chat", { message: "问一句", model: ` ${id} ` }, authorization, clock, { env: CHAT_ENV, fetchImpl });
    if (!manualId) manualId = result.body.conversationId;
    assert.equal(result.status, 200);
    assert.equal(result.body.ok, true);
    assert.equal(result.body.model, label);
    assert.equal(result.body.choices[0].message.content, "好");
    assert.equal(seen.at(-1).host, "api.lk888.ai");
    assert.equal(JSON.stringify(result.body).includes(CHAT_KEY), false);
    if (id === "op-5-5") {
      assert.deepEqual(seen.slice(before).map((row) => row.model), ["op-5-5", "sn-5-5"]);
      assert.equal(JSON.stringify(result.body).includes("sn-5-5"), false);
      assert.equal(JSON.stringify(result.body).includes("op-5-5"), false);
    } else {
      assert.equal(seen.length, before + 1);
      assert.equal(seen.at(-1).model, id);
    }
  }
  const auto = await handleDomesticChat("POST", "/api/chat", { message: "自动" }, authorization, clock, { env: CHAT_ENV, fetchImpl });
  assert.equal(auto.body.ok, true);
  assert.equal(Object.hasOwn(auto.body, "model"), false);
  assert.equal(/op-5-5|sn-5-5|fb-5-2|hk-5-5|OP-5\.5/.test(JSON.stringify(auto.body)), false);
  assert.equal(seen.at(-1).model, "op-5-5");
  const blank = await handleDomesticChat("POST", "/api/chat", { message: "空模型", model: "  " }, authorization, clock, { env: CHAT_ENV, fetchImpl });
  assert.equal(blank.body.ok, true);
  assert.equal(Object.hasOwn(blank.body, "model"), false);
  const callsBeforeBogus = seen.length;
  const bogus = await handleDomesticChat("POST", "/api/chat", { message: "乱写", model: "gpt-5" }, authorization, clock, { env: CHAT_ENV, fetchImpl });
  assert.equal(bogus.body.ok, false);
  assert.equal(bogus.body.message, "额度已用完。");
  assert.equal(JSON.stringify(bogus.body).includes("gpt-5"), false);
  assert.equal(seen.length, callsBeforeBogus);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 0);
  const spent = await handleDomesticChat("POST", "/api/chat", { message: "还有", model: "hk-5-5" }, authorization, clock, { env: CHAT_ENV, fetchImpl });
  assert.equal(spent.body.ok, false);
  assert.equal(spent.body.message, "额度已用完。");
  assert.equal(JSON.stringify(spent.body).includes("hk-5-5"), false);
  assert.equal(seen.length, callsBeforeBogus);
  const stored = JSON.stringify((await handleDomesticChat("GET", `/api/conversations/${manualId}`, {}, authorization)).body)
    + JSON.stringify((await handleDomesticChat("GET", `/api/conversations/${auto.body.conversationId}`, {}, authorization)).body);
  assert.equal(/op-5-5|sn-5-5|fb-5-2|hk-5-5|OP-5\.5/.test(stored), false);
});

test("a paid account cannot open an own-engine turn, and the key is not stored", () => {
  const source = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const own = source.slice(source.indexOf('path === "/api/cloud/engines/turns"'), source.indexOf('path === "/api/cloud/tasks"'));
  assert.equal(own.includes("fetch"), false);
  assert.equal(own.includes("routeLk666Chat"), false);
  assert.match(source, /await routeLk666Chat\(\{ messages, \.\.\.\(manual\.id \? \{ model: manual\.id \} : \{\}\), \.\.\.\(typeof onDelta === "function" \? \{ stream: true \} : \{\}\) \}, env, fetchImpl, signal, onDelta\)/);
  const secret = "fixture-user-key";
  const created = signUp("own-engine@b.c");
  const authorization = `Bearer ${created.body.token}`;
  const unpaid = handlePay("POST", "/api/cloud/engines/turns", { key: secret, token: secret, baseUrl: "https://engine.example.test/v1", message: "你好" }, authorization);
  assert.equal(unpaid.status, 403);
  assert.equal(unpaid.body.ok, false);
  assert.equal(unpaid.body.allowed, false);
  assert.equal(unpaid.body.message, UNPAID_ENGINE);
  assert.equal(unpaid.body.turnId, undefined);
  assert.equal(JSON.stringify(unpaid.body).includes(secret), false);
  assert.equal(JSON.stringify(unpaid.body).includes("你好"), false);
  assert.equal(handlePay("POST", "/api/cloud/engines", { token: secret, baseUrl: "https://engine.example.test/v1" }, authorization).body.allowed, false);
  assert.equal(handlePay("GET", "/api/board", {}, authorization).body.turns, 0);
  credit(created.body.user.id, 1);
  const allowed = handlePay("POST", "/api/cloud/engines", { token: secret, baseUrl: "https://user:secret@engine.example.test/v1" }, authorization);
  assert.equal(allowed.body.allowed, false);
  assert.equal(JSON.stringify(allowed.body).includes(secret), false);
  const opened = handlePay("POST", "/api/cloud/engines/turns", { key: secret, token: secret, baseUrl: "https://engine.example.test/v1", message: "你好" }, authorization);
  assert.equal(opened.status, 403);
  assert.equal(opened.body.ok, false);
  assert.equal(opened.body.allowed, false);
  assert.equal(opened.body.turns, 1);
  assert.equal(opened.body.turnId, undefined);
  assert.equal(JSON.stringify(opened.body).includes(secret), false);
  assert.equal(JSON.stringify(opened.body).includes("你好"), false);
  assert.equal(handlePay("POST", "/api/cloud/engines/turns/not-a-turn/settle", { reached: true, key: secret }, authorization).status, 404);
  const other = signUp("own-engine-other@b.c");
  credit(other.body.user.id, 1);
  const foreign = handlePay("POST", "/api/cloud/engines/turns", { key: secret, message: "你好" }, `Bearer ${other.body.token}`);
  assert.equal(foreign.status, 403);
  assert.equal(foreign.body.allowed, false);
  assert.equal(handlePay("GET", "/api/board", {}, `Bearer ${other.body.token}`).body.turns, 1);
  const file = join(mkdtempSync(join(tmpdir(), "pay-own-engine-")), "state.json");
  savePayState(file);
  const disk = readFileSync(file, "utf8");
  assert.equal(disk.includes(secret), false);
  assert.equal(disk.includes("engine.example.test"), false);
  assert.equal(disk.includes("你好"), false);
  assert.equal(handlePay("GET", "/api/packages", {}, "").body.payments, false);
});

test("one hosted request reserves before sending and replays only its own receipt after restart", async () => {
  const users = ["alice", "bob"].map((name) => {
    const created = signUp(name + "-duplicate@b.c");
    credit(created.body.user.id, 1);
    return "Bearer " + created.body.token;
  });
  const file = join(mkdtempSync(join(tmpdir(), "lqt-duplicate-")), "pay.json");
  const env = { LQT_DEEPSEEK_API_KEY: "fixture-private" };
  let calls = 0;
  const chat = (user, message = "Hello", persist = () => savePayState(file)) =>
    handleDomesticChat("POST", "/api/chat", { requestId: "same-id", message }, user, clock, {
      env, persist, fetchImpl: async () => {
        assert.ok(readFileSync(file, "utf8").includes("same-id"));
        return Response.json({ choices: [{ message: { content: "reply" + ++calls } }] });
      },
    });
  const first = chat(users[0]);
  assert.equal((await chat(users[0])).status, 409);
  assert.equal((await chat(users[0], "changed")).body.reason, "identity_mismatch");
  const initial = await first;
  assert.equal(initial.body.turns, 0);
  assert.equal((await chat(users[1])).body.choices[0].message.content, "reply2");
  savePayState(file);
  loadPayState(file);
  const duplicate = await chat(users[0]);
  assert.equal(duplicate.body.duplicate, true);
  assert.equal(duplicate.body.conversationId, initial.body.conversationId);
  assert.equal(duplicate.body.choices[0].message.content, "reply1");
  assert.equal(calls, 2);
  const failed = signUp("failed-persist@b.c");
  credit(failed.body.user.id, 1);
  const auth = "Bearer " + failed.body.token;
  assert.equal((await chat(auth, "Hello", () => { throw new Error("disk"); })).status, 503);
  assert.equal(handlePay("GET", "/api/board", {}, auth, clock).body.turns, 1);
  assert.equal(calls, 2);
});

function paymentFixture(email) {
  const { token, user } = signUp(email).body;
  const auth = "Bearer " + token;
  const open = { paymentsOpen: true, alipay: payAlipay(pagePayEnv(), true), alipayPublicKey: alipayKey };
  const order = () => handlePay("POST", "/api/orders", { packageId: "p70" }, auth, clock, open).body.order;
  const notify = (o, changes = {}, alter = {}) => handlePay("POST", "/api/alipay/notify", {
    ...signedNotify({ out_trade_no: o.id, total_amount: o.amount, trade_status: "TRADE_SUCCESS", ...changes }), ...alter,
  }, "", clock, open).body;
  const refund = o => notify(o, { trade_status: "TRADE_CLOSED", refund_fee: o.amount });
  const board = () => handlePay("GET", "/api/board", {}, auth, clock).body;
  const view = o => handlePay("GET", "/api/orders/" + o.id, {}, auth, clock).body.order;
  return { auth, user, order, notify, refund, board, view };
}

test("full reversal revokes only the funded order, including unspent passes and late releases", async () => {
  const f = paymentFixture("refund-hold@example.invalid");
  const a = f.order(), b = f.order();
  assert.equal(f.notify(a), "success");
  assert.equal(f.notify(b), "success");
  const task = () => handlePay("POST", "/api/cloud/tasks", {}, f.auth, clock).body;
  const used = task(), held = task();
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(f.user.id, used.task.id, true, 1), "", clock).status, 200);
  assert.equal(f.board().turns, 138);
  assert.equal(f.notify(a, {}, { trade_status: "TRADE_CLOSED", refund_fee: a.amount }), "failure");
  assert.equal(f.notify(a, { trade_status: "TRADE_CLOSED", refund_fee: a.amount, trade_no: "123" }), "failure");
  assert.equal(f.board().turns, 138);
  assert.equal(f.refund(a), "success");
  assert.equal(f.view(a).revoked, 68);
  assert.equal(f.view(a).tradeKey, undefined);
  assert.equal(f.board().turns, 70);
  assert.equal(f.board().total, 70);
  let sent = 0;
  const denied = await handleDesktopModel("POST", "/api/cloud/harness", {}, f.auth, clock, {
    pass: held.pass, env: { LQT_DEEPSEEK_API_KEY: "fixture-only" }, fetchImpl: async () => { sent++; },
  });
  assert.equal(denied.status, 403);
  assert.equal(sent, 0);
  assert.equal(handlePay("POST", "/api/cloud/usage", usageReport(f.user.id, held.task.id, false, 0), "", clock).status, 200);
  assert.equal(f.board().turns, 70);
  const file = join(mkdtempSync(join(tmpdir(), "refund-")), "pay.json");
  savePayState(file);
  loadPayState(file);
  assert.equal(f.refund(a), "success");
  assert.equal(f.notify(a), "success");
  assert.equal(f.view(a).status, "refunded");
  assert.equal(f.board().turns, 70);
  assert.equal(f.refund(b), "success");
  assert.equal(f.board().paid, false);
  assert.equal(f.board().turns, 0);
});

test("verified refund before payment blocks late grants and prevents trade reuse across accounts", () => {
  const a = paymentFixture("refund-first@example.invalid");
  const b = paymentFixture("refund-other@example.invalid");
  const first = a.order(), other = b.order();
  assert.equal(a.refund(first), "success");
  assert.equal(a.notify(first), "success");
  assert.equal(a.board().turns, 0);
  assert.equal(a.view(first).status, "refunded");
  assert.equal(b.notify(other, { trade_no: BigInt("0x" + first.id.slice(1)).toString() }), "failure");
  assert.equal(b.notify(other, { trade_no: "" }), "failure");
  assert.equal(b.board().turns, 0);
  assert.equal(b.notify(other), "success");
  assert.equal(b.board().turns, 70);
  assert.equal(a.view(other), undefined);
});

test("partial and unconfirmed refunds never guess the quota adjustment", () => {
  const f = paymentFixture("refund-partial@example.invalid");
  const o = f.order();
  assert.equal(f.notify(o), "success");
  assert.equal(f.notify(o, { refund_fee: "10.00" }), "failure");
  assert.equal(f.notify(o, { trade_status: "TRADE_CLOSED" }), "failure");
  assert.equal(f.board().turns, 70);
  assert.equal(f.view(o).review, undefined);
  assert.equal(f.refund(o), "success");
  assert.equal(f.board().turns, 0);
});
