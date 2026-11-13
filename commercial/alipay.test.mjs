import assert from "node:assert/strict";
import { createSign, createVerify, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ALIPAY_NOTIFY_URL,
  ALIPAY_RETURN_URL,
  alipayCredentials,
  alipayPrivateKey,
  alipayPublicKey,
  alipayRequestSignContent,
  alipaySignContent,
  alipayTimestamp,
  alipayTradePagePayUrl,
  notifyFields,
  recurringNotify,
  verifyAlipayNotify,
} from "./alipay.mjs";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = publicKey.export({ type: "spki", format: "pem" });
const key = alipayPublicKey(pem);

function signed(params) {
  const sign = createSign("RSA-SHA256").update(alipaySignContent(params)).sign(privateKey).toString("base64");
  return { ...params, sign_type: "RSA2", sign };
}

test("a notify verifies only with the matching RSA2 signature", () => {
  assert.equal(alipayPublicKey(""), null);
  assert.equal(alipayPublicKey("not-a-key"), null);
  const params = signed({ out_trade_no: "o1", total_amount: "70.00", trade_status: "TRADE_SUCCESS" });
  assert.equal(verifyAlipayNotify(params, key), true);
  assert.equal(verifyAlipayNotify({ ...params, total_amount: "71.00" }, key), false);
  assert.equal(verifyAlipayNotify({ ...params, sign_type: "RSA" }, key), false);
  assert.equal(verifyAlipayNotify(params, null), false);
  assert.equal(verifyAlipayNotify({ out_trade_no: "o1", sign: "nope" }, key), false);
});

test("form fields round-trip and a recurring notify is not a one-shot payment", () => {
  const raw = "out_trade_no=o1&trade_status=TRADE_SUCCESS&sign_type=RSA2";
  assert.equal(notifyFields(raw, "application/x-www-form-urlencoded").out_trade_no, "o1");
  assert.deepEqual(notifyFields("{", "application/json"), {});
  assert.equal(recurringNotify({ agreement_no: "a-1" }), true);
  assert.equal(recurringNotify({ product_code: "CYCLE_PAY_AUTH" }), true);
  assert.equal(recurringNotify({ product_code: "FAST_INSTANT_TRADE_PAY" }), false);
});

const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });
const appId = "8".repeat(16);

function pagePayEnv(extra = {}) {
  return {
    LINGQITU_ALIPAY_APP_ID: appId,
    LINGQITU_ALIPAY_PRIVATE_KEY: privatePem,
    LINGQITU_ALIPAY_PUBLIC_KEY: pem,
    ...extra,
  };
}

test("page pay signs a gateway URL and does not call Alipay", () => {
  const source = readFileSync(new URL("./alipay.mjs", import.meta.url), "utf8");
  assert.equal(source.includes("node:http"), false);
  assert.equal(source.includes("node:https"), false);
  assert.equal(/\bfetch\s*\(/.test(source), false);
  assert.equal(source.includes("BEGIN PRIVATE KEY"), false);
  assert.equal(source.includes("BEGIN PUBLIC KEY"), false);
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = (...args) => {
    calls.push(String(args[0]));
    return Promise.reject(new Error("stubbed"));
  };
  try {
    assert.equal(alipayTimestamp(Date.UTC(2026, 10, 13, 10, 0, 0)), "2026-11-13 18:00:00");
    assert.equal(alipayTimestamp(Date.UTC(2026, 10, 13, 20, 0, 0)), "2026-11-14 04:00:00");
    assert.equal(alipayTimestamp(Number.NaN), "");
    assert.equal(alipayPrivateKey(""), null);
    assert.equal(alipayPrivateKey("not-a-key"), null);
    assert.equal(alipayPrivateKey(pem), null);
    const headerless = privatePem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
    assert.ok(alipayPrivateKey(headerless));
    assert.ok(alipayPrivateKey(privatePem.replaceAll("\n", "\\n")));
    assert.ok(alipayPrivateKey(privateKey.export({ type: "pkcs1", format: "pem" })));
    assert.ok(alipayPublicKey(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")));
    assert.equal(alipayCredentials({}), null);
    assert.equal(alipayCredentials(pagePayEnv({ LINGQITU_ALIPAY_APP_ID: "1".repeat(15) })), null);
    assert.equal(alipayCredentials(pagePayEnv({ LINGQITU_ALIPAY_PRIVATE_KEY: "" })), null);
    assert.equal(alipayCredentials(pagePayEnv({ LINGQITU_ALIPAY_PUBLIC_KEY: "" })), null);
    const credentials = alipayCredentials(pagePayEnv());
    assert.equal(credentials.appId, appId);
    assert.equal(JSON.stringify(credentials).includes("BEGIN"), false);
    const now = Date.UTC(2026, 10, 13, 10, 0, 0);
    const order = { id: "o".repeat(32), amount: "70.00", subject: "灵启途套餐 70" };
    assert.equal(alipayTradePagePayUrl(order, null, now), null);
    assert.equal(alipayTradePagePayUrl({ ...order, id: "has-dash" }, credentials, now), null);
    assert.equal(alipayTradePagePayUrl({ ...order, amount: "70" }, credentials, now), null);
    assert.equal(alipayTradePagePayUrl({ ...order, amount: "0.00" }, credentials, now), null);
    const payUrl = alipayTradePagePayUrl(order, credentials, now);
    const parsed = new URL(payUrl);
    assert.equal(parsed.protocol, "https:");
    assert.equal(parsed.hostname, "openapi.alipay.com");
    assert.equal(parsed.pathname, "/gateway.do");
    assert.equal(parsed.username, "");
    assert.equal(parsed.password, "");
    const params = Object.fromEntries(parsed.searchParams);
    assert.equal(params.method, "alipay.trade.page.pay");
    assert.equal(params.sign_type, "RSA2");
    assert.equal(params.charset, "utf-8");
    assert.equal(params.timestamp, "2026-11-13 18:00:00");
    assert.equal(params.notify_url, ALIPAY_NOTIFY_URL);
    assert.equal(params.return_url, ALIPAY_RETURN_URL);
    assert.equal(ALIPAY_NOTIFY_URL, "https://vgyryo.com/api/alipay/notify");
    assert.equal(ALIPAY_RETURN_URL, "https://vgyryo.com/app/");
    const biz = JSON.parse(params.biz_content);
    assert.deepEqual(biz, {
      out_trade_no: order.id,
      product_code: "FAST_INSTANT_TRADE_PAY",
      total_amount: "70.00",
      subject: "灵启途套餐 70",
    });
    const content = alipayRequestSignContent(params);
    assert.equal(content.includes("sign_type=RSA2"), true);
    assert.notEqual(content, alipaySignContent(params));
    assert.equal(createVerify("RSA-SHA256").update(content, "utf8").verify(key, params.sign, "base64"), true);
    const tampered = { ...params, biz_content: params.biz_content.replace("70.00", "71.00") };
    assert.equal(createVerify("RSA-SHA256").update(alipayRequestSignContent(tampered), "utf8").verify(key, params.sign, "base64"), false);
    assert.equal(payUrl.includes("BEGIN"), false);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = original;
  }
});
