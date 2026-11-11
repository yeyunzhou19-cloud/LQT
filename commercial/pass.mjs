/** Signed notes between Shenzhen and the US runtime.
 * A pass (Shenzhen to US) proves Shenzhen froze quota for one task: an opaque user id, a task id, and an expiry.
 * A usage report (US to Shenzhen) carries the same ids and token counts only.
 * Neither ever carries a phone number, an email, or the conversation. */

import { createHmac, timingSafeEqual } from "node:crypto";

export const PASS_TTL_MS = 5 * 60 * 1000;

export function passSecret(env = process.env) {
  return typeof env.LINGQITU_PASS_SECRET === "string" ? env.LINGQITU_PASS_SECRET : "";
}

function seal(secret, body) {
  const payload = Buffer.from(JSON.stringify(body)).toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function unseal(secret, kind, token) {
  if (!secret || typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const left = Buffer.from(token.slice(dot + 1));
  const right = Buffer.from(createHmac("sha256", secret).update(payload).digest("base64url"));
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  let body;
  try { body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { return null; }
  if (!body || body.v !== 1 || body.k !== kind || typeof body.uid !== "string" || typeof body.tid !== "string") return null;
  if ("phone" in body || "email" in body || "messages" in body) return null;
  return body;
}

export function signPass(secret, { uid, tid }, now = Date.now()) {
  if (!secret || !uid || !tid) return "";
  return seal(secret, { v: 1, k: "pass", uid, tid, exp: now + PASS_TTL_MS });
}

export function readPass(secret, token, now = Date.now()) {
  const body = unseal(secret, "pass", token);
  if (!body || typeof body.exp !== "number" || body.exp <= now) return null;
  return { uid: body.uid, tid: body.tid, exp: body.exp };
}

function count(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function signUsage(secret, { uid, tid, ok, usage }) {
  if (!secret || !uid || !tid) return "";
  return seal(secret, {
    v: 1,
    k: "usage",
    uid,
    tid,
    ok: ok === true,
    usage: { prompt_tokens: count(usage?.prompt_tokens), completion_tokens: count(usage?.completion_tokens) },
  });
}

export function readUsage(secret, token) {
  const body = unseal(secret, "usage", token);
  if (!body || typeof body.ok !== "boolean") return null;
  return {
    uid: body.uid,
    tid: body.tid,
    ok: body.ok,
    usage: { prompt_tokens: count(body.usage?.prompt_tokens), completion_tokens: count(body.usage?.completion_tokens) },
  };
}
