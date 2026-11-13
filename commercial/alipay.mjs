/** Alipay one-shot page pay and notify check.
 * RSA2 is SHA-256 over the sorted `key=value` pairs. A notify excludes `sign` and `sign_type`.
 * A page-pay request excludes `sign` and includes `sign_type` (OpenAPI gateway signing).
 * Page pay is a signed https://openapi.alipay.com/gateway.do URL for `alipay.trade.page.pay`.
 * The browser opens that URL. This module does not call Alipay.
 * A missing key verifies as false and signs nothing.
 * `agreement_no` and `CYCLE_PAY_AUTH` are not one-shot payments.
 * `timestamp` is `yyyy-MM-dd HH:mm:ss` in GMT+8, which does not observe daylight saving. */

import { createPrivateKey, createPublicKey, createSign, createVerify } from "node:crypto";

const GATEWAY = "https://openapi.alipay.com/gateway.do";
const PAGE_PAY_PRODUCT = "FAST_INSTANT_TRADE_PAY";
/** Public site. The browser returns to /app/; Alipay notifies the existing route. */
export const ALIPAY_NOTIFY_URL = "https://vgyryo.com/api/alipay/notify";
export const ALIPAY_RETURN_URL = "https://vgyryo.com/app/";

function pemMaterial(value, label) {
  if (typeof value !== "string") return "";
  const text = value.trim().replaceAll("\\n", "\n");
  if (!text) return "";
  if (text.includes("-----BEGIN")) return text;
  const body = text.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=]+$/.test(body) || body.length < 128) return "";
  const lines = body.match(/.{1,64}/g);
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----`;
}

export function alipayPublicKey(pem) {
  const text = pemMaterial(pem, "PUBLIC KEY");
  if (!text) return null;
  try {
    const key = createPublicKey(text);
    return key.asymmetricKeyType === "rsa" ? key : null;
  } catch {
    return null;
  }
}

export function alipayPrivateKey(pem) {
  const text = pemMaterial(pem, "PRIVATE KEY");
  if (!text) return null;
  try {
    const key = createPrivateKey(text);
    const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
    return key.type === "private" && key.asymmetricKeyType === "rsa" && bits >= 2048 ? key : null;
  } catch {
    return null;
  }
}

export function notifyFields(raw, contentType) {
  if (String(contentType ?? "").includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(String(raw ?? "")));
  }
  try {
    const body = JSON.parse(String(raw ?? "") || "{}");
    return body && typeof body === "object" && !Array.isArray(body) ? body : {};
  } catch {
    return {};
  }
}

export function alipaySignContent(params) {
  if (!params || typeof params !== "object") return "";
  return Object.keys(params)
    .filter((key) => key !== "sign" && key !== "sign_type" && params[key] !== undefined && params[key] !== "")
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");
}

/** OpenAPI request signing keeps `sign_type`. Notify verification does not. */
export function alipayRequestSignContent(params) {
  if (!params || typeof params !== "object") return "";
  return Object.keys(params)
    .filter((key) => key !== "sign" && params[key] !== undefined && params[key] !== "")
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");
}

export function verifyAlipayNotify(params, key) {
  if (!key || !params || typeof params.sign !== "string" || params.sign === "") return false;
  if (params.sign_type !== undefined && params.sign_type !== "RSA2") return false;
  const content = alipaySignContent(params);
  if (!content) return false;
  try {
    return createVerify("RSA-SHA256").update(content).verify(key, params.sign, "base64");
  } catch {
    return false;
  }
}

export function recurringNotify(params) {
  if (!params || typeof params !== "object") return false;
  if (typeof params.agreement_no === "string" && params.agreement_no !== "") return true;
  return params.product_code === "CYCLE_PAY_AUTH";
}

export function alipayTimestamp(now) {
  const shifted = new Date(Number(now) + 8 * 60 * 60 * 1000);
  if (Number.isNaN(shifted.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`;
}

function formComponent(value) {
  return encodeURIComponent(value).replaceAll("%20", "+");
}

/** App id plus the application private key and Alipay public key. Any missing or unusable value is null. */
export function alipayCredentials(env = {}) {
  const appId = String(env.LINGQITU_ALIPAY_APP_ID ?? "").trim();
  if (!/^\d{16,32}$/.test(appId)) return null;
  const publicKey = alipayPublicKey(env.LINGQITU_ALIPAY_PUBLIC_KEY);
  if (!publicKey) return null;
  const privateKey = alipayPrivateKey(env.LINGQITU_ALIPAY_PRIVATE_KEY);
  if (!privateKey) return null;
  return { appId, privateKey };
}

export function alipayTradePagePayUrl(order, credentials, now = Date.now()) {
  const appId = credentials?.appId;
  const privateKey = credentials?.privateKey;
  const outTradeNo = typeof order?.id === "string" ? order.id : "";
  const amount = typeof order?.amount === "string" ? order.amount : "";
  const subject = typeof order?.subject === "string" ? order.subject : "";
  const timestamp = alipayTimestamp(now);
  if (!/^\d{16,32}$/.test(String(appId ?? "")) || !privateKey || !timestamp) return null;
  if (!/^[A-Za-z0-9_]{1,64}$/.test(outTradeNo)) return null;
  if (!/^\d+\.\d{2}$/.test(amount)) return null;
  const yuan = Number(amount);
  if (!Number.isFinite(yuan) || yuan < 0.01 || yuan > 100000000) return null;
  if (!subject || subject.length > 256) return null;
  const params = {
    app_id: String(appId),
    method: "alipay.trade.page.pay",
    format: "JSON",
    charset: "utf-8",
    sign_type: "RSA2",
    timestamp,
    version: "1.0",
    notify_url: ALIPAY_NOTIFY_URL,
    return_url: ALIPAY_RETURN_URL,
    biz_content: JSON.stringify({
      out_trade_no: outTradeNo,
      product_code: PAGE_PAY_PRODUCT,
      total_amount: amount,
      subject,
    }),
  };
  const content = alipayRequestSignContent(params);
  let sign = "";
  try {
    sign = createSign("RSA-SHA256").update(content, "utf8").sign(privateKey).toString("base64");
  } catch {
    return null;
  }
  if (!sign) return null;
  const signed = { ...params, sign };
  const query = Object.keys(signed).sort().map((key) => `${formComponent(key)}=${formComponent(signed[key])}`).join("&");
  return `${GATEWAY}?${query}`;
}
