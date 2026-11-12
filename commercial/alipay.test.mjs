import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { alipayPublicKey, alipaySignContent, notifyFields, recurringNotify, verifyAlipayNotify } from "./alipay.mjs";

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
