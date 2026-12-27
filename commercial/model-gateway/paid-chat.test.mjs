import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { alipaySignContent } from "../alipay.mjs";
import { handleDomesticChat, handlePay } from "../pay/server.mjs";

test("verified payment unlocks embedded chat in the original session without gateway credentials", async () => {
  const now = Date.now();
  const email = "test@example.invalid";
  const mail = handlePay("POST", "/api/auth/email-code", { email, purpose: "register" }, "", now, { mail: true });
  const code = mail.mail.text.match(/验证码：(\d{6})/)[1];
  const registration = handlePay("POST", "/api/auth/register", {
    email, code, agreed: true, password: "fixture-password",
  }, "", now);
  assert.equal(registration.status, 200);
  const auth = "Bearer " + registration.body.token;
  const balance = () => handlePay("GET", "/api/board", {}, auth, now).body.turns;
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const options = { paymentsOpen: true, alipayPublicKey: publicKey };
  const env = { LQT_DEEPSEEK_API_KEY: "test-server-secret" };
  let calls = 0;
  const fetchImpl = async (url, req) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(req.headers.authorization, "Bearer test-server-secret");
    assert.equal(JSON.stringify(req).includes(registration.body.token), false);
    calls++;
    if (calls === 1) return new Response(null, { status: 503 });
    return Response.json({ choices: [{ message: { content: "ok" } }] });
  };
  const chat = () => handleDomesticChat("POST", "/api/chat", { message: "你好" }, auth, now, { env, fetchImpl });
  const order = handlePay("POST", "/api/orders", { packageId: "p70" }, auth, now, options).body.order;
  const fields = { out_trade_no: order.id, total_amount: order.amount, trade_status: "TRADE_SUCCESS" };
  const sign = createSign("RSA-SHA256").update(alipaySignContent(fields)).sign(privateKey).toString("base64");
  const notify = signature => handlePay("POST", "/api/alipay/notify",
    { ...fields, sign_type: "RSA2", sign: signature }, "", now, options).body;
  assert.equal(notify("invalid"), "failure");
  assert.equal((await chat()).body.ok, false);
  assert.equal(calls, 0);
  assert.equal(balance(), 0);
  assert.equal(notify(sign), "success");
  assert.equal(balance(), 70);
  assert.equal((await chat()).status, 502);
  assert.equal(balance(), 70);
  const reply = await chat();
  assert.equal(reply.body.choices[0].message.content, "ok");
  assert.equal(JSON.stringify(reply).includes(env.LQT_DEEPSEEK_API_KEY), false);
  assert.equal(balance(), 69);
  assert.equal(notify(sign), "success");
  assert.equal(balance(), 69);
  assert.equal(calls, 2);
});
