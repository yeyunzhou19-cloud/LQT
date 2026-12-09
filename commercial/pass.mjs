/** Signed notes between Shenzhen and the US runtime.
 * A pass (Shenzhen to US) proves Shenzhen froze quota for one task: an opaque user id, a task id, the number of
 * the model call within that task, the task's kind, and an expiry. One pass buys one model call.
 * A pass without a kind was signed before kinds existed and reads as a turn.
 * A usage report (US to Shenzhen) carries the same ids and call number and token counts only.
 * Neither ever carries a phone number, an email, or the conversation.
 * Each side signs with its own Ed25519 private key and holds only the other side's public key,
 * so the US cannot mint a pass and Shenzhen cannot forge usage. */

import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";

export const PASS_TTL_MS = 5 * 60 * 1000;

export function privateKey(text) {
  if (typeof text !== "string" || !text) return null;
  try {
    const key = createPrivateKey({ key: Buffer.from(text, "base64url"), format: "der", type: "pkcs8" });
    return key.asymmetricKeyType === "ed25519" ? key : null;
  } catch {
    return null;
  }
}

export function publicKey(text) {
  if (typeof text !== "string" || !text) return null;
  try {
    const key = createPublicKey({ key: Buffer.from(text, "base64url"), format: "der", type: "spki" });
    return key.asymmetricKeyType === "ed25519" ? key : null;
  } catch {
    return null;
  }
}

export function newKeyPair() {
  const { privateKey: secret, publicKey: open } = generateKeyPairSync("ed25519");
  return {
    privateKey: secret.export({ format: "der", type: "pkcs8" }).toString("base64url"),
    publicKey: open.export({ format: "der", type: "spki" }).toString("base64url"),
  };
}

function seal(key, body) {
  if (!key) return "";
  const payload = Buffer.from(JSON.stringify(body)).toString("base64url");
  return `${payload}.${sign(null, Buffer.from(payload), key).toString("base64url")}`;
}

function unseal(key, kind, token) {
  if (!key || typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  let valid = false;
  try { valid = verify(null, Buffer.from(payload), key, Buffer.from(token.slice(dot + 1), "base64url")); } catch { valid = false; }
  if (!valid) return null;
  let body;
  try { body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { return null; }
  if (!body || body.v !== 1 || body.k !== kind || typeof body.uid !== "string" || typeof body.tid !== "string") return null;
  if ("phone" in body || "email" in body || "messages" in body) return null;
  return body;
}

const callNumber = (value) => Number.isInteger(value) && value >= 0;
/** `turn`: a person's turn, charged once. `helper`: free background text (titles, upkeep), never given hosted tools.
 * `video`: one lk666 video job. Quota is frozen when the pass is issued and settled or refunded from the job's outcome. */
/** `screen`: a short credential that opens the account's computer. It is not a model call.
 * `delete`: Shenzhen telling the US host to drop that account's computer, disk, and sessions. */
export const PASS_KINDS = new Set(["turn", "helper", "video", "screen", "delete"]);

export function signPass(key, { uid, tid, n = 0, kind = "turn" }, now = Date.now()) {
  if (!uid || !tid || !callNumber(n) || !PASS_KINDS.has(kind)) return "";
  return seal(key, { v: 1, k: "pass", uid, tid, n, kind, exp: now + PASS_TTL_MS });
}

export function readPass(key, token, now = Date.now()) {
  const body = unseal(key, "pass", token);
  if (!body || !callNumber(body.n) || typeof body.exp !== "number" || body.exp <= now) return null;
  const kind = body.kind === undefined ? "turn" : body.kind;
  if (!PASS_KINDS.has(kind)) return null;
  return { uid: body.uid, tid: body.tid, n: body.n, kind, exp: body.exp };
}

function count(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function signUsage(key, { uid, tid, n = 0, ok, usage }) {
  if (!uid || !tid || !callNumber(n)) return "";
  return seal(key, {
    v: 1,
    k: "usage",
    uid,
    tid,
    n,
    ok: ok === true,
    usage: { prompt_tokens: count(usage?.prompt_tokens), completion_tokens: count(usage?.completion_tokens) },
  });
}

export function readUsage(key, token) {
  const body = unseal(key, "usage", token);
  if (!body || typeof body.ok !== "boolean" || !callNumber(body.n)) return null;
  return {
    uid: body.uid,
    tid: body.tid,
    n: body.n,
    ok: body.ok,
    usage: { prompt_tokens: count(body.usage?.prompt_tokens), completion_tokens: count(body.usage?.completion_tokens) },
  };
}

/** US to Shenzhen: the computer woke (`start`) or went to sleep (`stop`). The clock stays in Shenzhen. */
export function signAwake(key, { uid, n = 0, phase }) {
  if (!uid || !callNumber(n) || (phase !== "start" && phase !== "stop")) return "";
  return seal(key, { v: 1, k: "awake", uid, tid: uid, n, phase });
}

export function readAwake(key, token) {
  const body = unseal(key, "awake", token);
  if (!body || !callNumber(body.n) || (body.phase !== "start" && body.phase !== "stop")) return null;
  return { uid: body.uid, n: body.n, phase: body.phase };
}
