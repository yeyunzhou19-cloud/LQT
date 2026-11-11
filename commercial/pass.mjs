/** Short-lived proof that Shenzhen opened a quota task.
 * The payload is an opaque user id, a task id, and an expiry. It never carries
 * a phone number, an email, or the conversation. */

import { createHmac, timingSafeEqual } from "node:crypto";

const TTL_MS = 5 * 60 * 1000;

export function passSecret(env = process.env) {
  return typeof env.LINGQITU_PASS_SECRET === "string" ? env.LINGQITU_PASS_SECRET : "";
}

export function signPass(secret, { uid, tid }, now = Date.now()) {
  if (!secret || !uid || !tid) return "";
  const payload = Buffer.from(JSON.stringify({ v: 1, uid, tid, exp: now + TTL_MS })).toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function readPass(secret, token, now = Date.now()) {
  if (!secret || typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac("sha256", secret).update(payload).digest("base64url");
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  let body;
  try { body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { return null; }
  if (!body || body.v !== 1 || typeof body.uid !== "string" || typeof body.tid !== "string" || typeof body.exp !== "number") return null;
  if (body.exp <= now) return null;
  if ("phone" in body || "email" in body || "messages" in body) return null;
  return { uid: body.uid, tid: body.tid, exp: body.exp };
}
