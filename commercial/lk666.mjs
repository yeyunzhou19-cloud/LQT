/** Company lk666 credential, shared by video jobs and cloud chat.
 *
 * The key is `LINGQITU_LK666_KEY`, or `LK666_API_KEY` when that is empty
 * (the process entrypoint renames the older one). It is never read from a
 * request body, a query string, or a file.
 *
 * Chat posts only to the public model-API origins below, or to loopback.
 * `https://api.lk888.ai` is the official model API and `https://api.lk666.ai` is the documented backup
 * (public catalog, 2026-11-16). The tenant console (`https://api.lingkeai.ai`,
 * and `https://yryo4114.lk666.ai/houduan`) is a different API and is not a
 * chat origin. */

export const LK666_CHAT_ORIGINS = Object.freeze([
  "https://api.lk888.ai",
  "https://api.lk666.ai",
]);

const OFFICIAL_CHAT_ORIGIN = LK666_CHAT_ORIGINS[0];
const PUBLIC_CHAT_ORIGINS = new Set(LK666_CHAT_ORIGINS);

export function lk666Key(env = process.env) {
  if (env?.LQT_GATEWAY_ONLY !== undefined) return "";
  if (!env || typeof env !== "object") return "";
  if (typeof env.LINGQITU_LK666_KEY === "string" && env.LINGQITU_LK666_KEY.trim()) return env.LINGQITU_LK666_KEY.trim();
  if (typeof env.LK666_API_KEY === "string") return env.LK666_API_KEY.trim();
  return "";
}

/** Replaces `secret` in strings that would be stored or returned. Secrets shorter
 * than 8 characters are not company chat keys; chat refuses those before a call. */
export function redactLk666Secret(value, secret) {
  if (typeof secret !== "string" || secret.length < 8) return value;
  const replace = (text) => text.split(secret).join("[redacted]");
  if (typeof value === "string") return replace(value);
  if (typeof value === "number" || typeof value === "boolean" || value == null) return value;
  if (Array.isArray(value)) return value.map((item) => redactLk666Secret(item, secret));
  if (typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[replace(key)] = redactLk666Secret(item, secret);
    return out;
  }
  return value;
}

function pathKind(pathname) {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/" || path === "/v1") return "base";
  if (path.startsWith("/v1/") && !path.includes("..")) return "resource";
  return "other";
}

function allowedChatUrl(url) {
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return url.protocol === "http:" || url.protocol === "https:";
  return url.protocol === "https:" && PUBLIC_CHAT_ORIGINS.has(url.origin);
}

/** Origin for one chat call. A video resource path on a public model-API host
 * keeps that host. Any other resource path leaves chat on the official origin.
 * A chat-shaped URL on a host outside the list is refused. */
export function lk666ChatOrigin(env = process.env) {
  const raw = env?.LINGQITU_LK666_URL;
  if (raw === undefined || raw === "") return { origin: OFFICIAL_CHAT_ORIGIN, problem: null };
  if (typeof raw !== "string") return { origin: "", problem: "LINGQITU_LK666_URL" };
  let url;
  try { url = new URL(raw); } catch { return { origin: "", problem: "LINGQITU_LK666_URL" }; }
  if (url.username || url.password || url.search || url.hash) return { origin: "", problem: "LINGQITU_LK666_URL" };
  const kind = pathKind(url.pathname);
  const allowed = allowedChatUrl(url);
  if (allowed && (kind === "base" || kind === "resource")) return { origin: url.origin, problem: null };
  if (!allowed && kind === "base") return { origin: "", problem: "LINGQITU_LK666_URL" };
  return { origin: OFFICIAL_CHAT_ORIGIN, problem: null };
}
