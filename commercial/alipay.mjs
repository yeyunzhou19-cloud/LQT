/** Alipay one-shot notify check.
 * RSA2 is SHA-256 over the sorted `key=value` pairs, excluding `sign` and `sign_type`.
 * Nothing in this module places an order or contacts Alipay. A missing key verifies as false.
 * `agreement_no` and `CYCLE_PAY_AUTH` are not one-shot payments. */

import { createPublicKey, createVerify } from "node:crypto";

export function alipayPublicKey(pem) {
  if (typeof pem !== "string" || !pem.trim()) return null;
  try {
    const key = createPublicKey(pem);
    return key.asymmetricKeyType === "rsa" ? key : null;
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
