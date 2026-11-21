/** One company lk666 chat call for a model the caller names.
 *
 * Shapes below are the minimum bodies from the public API docs
 * (https://yryo4114.lk666.ai/apidoc, catalog snapshot 2026-11-16):
 * - anthropic: POST /v1/messages, `x-api-key` and `anthropic-version: 2023-06-01`.
 *   Catalog id `op-5-5`, display name OP-5.5, is this protocol.
 * - openai: POST /v1/chat/completions, bearer.
 * - openai_responses: POST /v1/responses, body `{ model, input }`.
 * - gemini: POST /v1beta/models/{model}:generateContent, `x-goog-api-key`.
 *
 * The site also accepts `Authorization: Bearer` on every protocol, and uses
 * that header when more than one auth header is present. One call goes to the
 * origin `lk666ChatOrigin` selects. `lk666PublicChatOrigins` is the list a
 * later router can walk. */

import { LK666_CHAT_ORIGINS, lk666ChatOrigin, lk666Key, redactLk666Secret } from "./lk666.mjs";

export const LK666_DEFAULT_CHAT_MODEL = "op-5-5";
export const LK666_CHAT_UNAVAILABLE = "云端对话暂不可用";

/** Official model API, then the documented backup. A later router may walk this. */
export function lk666PublicChatOrigins() {
  return [...LK666_CHAT_ORIGINS];
}

/** 2026-11-16 public catalog: these ids use anthropic POST /v1/messages. */
const ANTHROPIC_MODELS = new Set([
  "fb-5", "fb-5-1", "fb-5-2",
  "hk-4.5", "hk-5-5",
  "op-4-5", "op-4-6", "op-4-7", "op-4-8", "op-5", "op-5-5",
  "sn-4-6", "sn-5", "sn-5-5",
]);

const PROTOCOLS = new Set(["anthropic", "openai", "openai_responses", "gemini"]);
const ROLES = new Set(["system", "user", "assistant"]);
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const MAX_MESSAGES = 200;
const MAX_CHARS = 200_000;
const DEFAULT_MAX_TOKENS = 1024;

const problem = (name) => ({ problem: name });

function chatKey(env) {
  const key = lk666Key(env);
  if (key.length < 8 || key.length > 2000 || /\s/u.test(key)) return "";
  return key;
}

export function lk666ImpliedProtocol(model) {
  if (model === undefined || model === "") return "anthropic";
  if (typeof model !== "string" || !MODEL_ID.test(model.trim())) return "";
  return ANTHROPIC_MODELS.has(model.trim()) ? "anthropic" : "";
}

function modelOf(value) {
  if (value === undefined || value === "") return LK666_DEFAULT_CHAT_MODEL;
  if (typeof value !== "string") return "";
  const model = value.trim();
  return MODEL_ID.test(model) ? model : "";
}

function protocolOf(model, requested) {
  if (requested === undefined || requested === "") return lk666ImpliedProtocol(model);
  return PROTOCOLS.has(requested) ? requested : "";
}

function messagesOf(input) {
  const rows = input?.messages;
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_MESSAGES) return null;
  const messages = [];
  let chars = 0;
  for (const row of rows) {
    if (!row || typeof row.role !== "string" || !ROLES.has(row.role) || typeof row.content !== "string") return null;
    if (!row.content.trim()) return null;
    chars += row.content.length;
    if (chars > MAX_CHARS) return null;
    messages.push({ role: row.role, content: row.content });
  }
  return messages.some((row) => row.role === "user") ? messages : null;
}

function anthropicBody(model, messages, maxTokens) {
  const dialogue = messages.filter((row) => row.role !== "system");
  if (!dialogue.length || dialogue[0].role !== "user") return null;
  for (let i = 1; i < dialogue.length; i += 1) if (dialogue[i].role === dialogue[i - 1].role) return null;
  const system = messages.filter((row) => row.role === "system").map((row) => row.content).join("\n\n");
  return {
    model,
    max_tokens: maxTokens,
    ...(system ? { system } : {}),
    messages: dialogue,
  };
}

function responsesBody(model, input, messages) {
  if (typeof input === "string") {
    if (!input.trim() || input.length > MAX_CHARS) return null;
    return { model, input };
  }
  if (!messages) return null;
  return { model, input: messages };
}

function geminiBody(messages) {
  const system = messages.filter((row) => row.role === "system").map((row) => row.content).join("\n\n");
  const contents = messages.filter((row) => row.role !== "system").map((row) => ({
    role: row.role === "assistant" ? "model" : "user",
    parts: [{ text: row.content }],
  }));
  if (!contents.length) return null;
  return {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents,
  };
}

function maxTokensOf(value) {
  if (value === undefined) return DEFAULT_MAX_TOKENS;
  if (!Number.isInteger(value) || value < 1 || value > 128_000) return 0;
  return value;
}

function chatEndpoint(origin, pathname) {
  const url = new URL(origin);
  url.pathname = pathname;
  url.search = "";
  url.hash = "";
  return url.href;
}

function headersFor(protocol, key) {
  const headers = { "content-type": "application/json", authorization: `Bearer ${key}` };
  if (protocol === "anthropic") {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else if (protocol === "gemini") {
    headers["x-goog-api-key"] = key;
  }
  return headers;
}

function bodyFor(protocol, model, input, messages) {
  if (protocol === "anthropic") {
    const maxTokens = maxTokensOf(input?.maxTokens);
    if (!maxTokens || !messages) return null;
    return { path: "/v1/messages", body: anthropicBody(model, messages, maxTokens) };
  }
  if (protocol === "openai") {
    if (!messages) return null;
    return { path: "/v1/chat/completions", body: { model, messages } };
  }
  if (protocol === "openai_responses") {
    const body = responsesBody(model, input?.input, messages);
    return body ? { path: "/v1/responses", body } : null;
  }
  if (protocol === "gemini") {
    if (!messages) return null;
    const body = geminiBody(messages);
    return body ? { path: `/v1beta/models/${encodeURIComponent(model)}:generateContent`, body } : null;
  }
  return null;
}

/** The request that would be sent. `problem` is set instead of calling. */
export function lk666ChatRequest(input, env = process.env) {
  const model = modelOf(input?.model);
  if (!model) return problem("model");
  const protocol = protocolOf(model, input?.protocol);
  if (!protocol) return problem("protocol");
  const key = chatKey(env);
  if (!key) return problem("LINGQITU_LK666_KEY");
  const origin = lk666ChatOrigin(env);
  if (origin.problem) return problem(origin.problem);
  const messages = messagesOf(input);
  if (!messages && !(protocol === "openai_responses" && typeof input?.input === "string")) return problem("messages");
  const built = bodyFor(protocol, model, input, messages);
  if (!built?.body) return problem(protocol === "anthropic" && maxTokensOf(input?.maxTokens) === 0 ? "maxTokens" : "messages");
  return {
    url: chatEndpoint(origin.origin, built.path),
    method: "POST",
    headers: headersFor(protocol, key),
    body: built.body,
    protocol,
    model,
  };
}

/** A copy safe to put in a fixture or a log. Auth headers are redacted. */
export function lk666SafeReplay(request, env = process.env) {
  if (!request || request.problem) return { problem: request?.problem ?? "request" };
  const headers = { ...request.headers };
  if ("authorization" in headers) headers.authorization = "Bearer [redacted]";
  if ("x-api-key" in headers) headers["x-api-key"] = "[redacted]";
  if ("x-goog-api-key" in headers) headers["x-goog-api-key"] = "[redacted]";
  return redactLk666Secret({
    url: request.url,
    method: request.method,
    headers,
    body: request.body,
    protocol: request.protocol,
    model: request.model,
  }, chatKey(env));
}

function unavailable(name, status) {
  return {
    ok: false,
    problem: name,
    ...(Number.isInteger(status) ? { status } : {}),
    message: LK666_CHAT_UNAVAILABLE,
  };
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => typeof part?.text === "string" ? part.text : "").join("");
}

function replyOf(protocol, row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return "";
  if (protocol === "anthropic") {
    if (!Array.isArray(row.content)) return textOf(row.content);
    return row.content.filter((part) => part?.type === "text").map((part) => part.text).filter((text) => typeof text === "string").join("");
  }
  if (protocol === "openai") return textOf(row.choices?.[0]?.message?.content);
  if (protocol === "openai_responses") {
    if (typeof row.output_text === "string" && row.output_text) return row.output_text;
    const output = Array.isArray(row.output) ? row.output : [];
    return output.map((item) => textOf(item?.content)).filter(Boolean).join("");
  }
  if (protocol === "gemini") {
    const parts = row.candidates?.[0]?.content?.parts;
    return Array.isArray(parts) ? parts.map((part) => typeof part?.text === "string" ? part.text : "").join("") : "";
  }
  return "";
}

/** Posts one chat call. `fetchImpl` is the network; tests pass a stand-in.
 * A redirect is an error so the company key is not repeated at another host. */
export async function sendLk666Chat(input, env = process.env, fetchImpl = fetch) {
  const request = lk666ChatRequest(input, env);
  if (request.problem) return unavailable(request.problem);
  let response;
  try {
    response = await fetchImpl(request.url, {
      method: request.method,
      headers: request.headers,
      body: JSON.stringify(request.body),
      redirect: "error",
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    return unavailable("network");
  }
  if (!response || response.ok !== true) return unavailable("upstream", response?.status);
  let raw;
  try { raw = typeof response.text === "function" ? await response.text() : ""; } catch { return unavailable("upstream", response.status); }
  if (typeof raw !== "string" || raw.length > 2_000_000) return unavailable("upstream", response.status);
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return unavailable("upstream", response.status); }
  const text = redactLk666Secret(replyOf(request.protocol, parsed), chatKey(env));
  if (typeof text !== "string" || !text.trim()) return unavailable("reply", response.status);
  return { ok: true, text, protocol: request.protocol };
}
