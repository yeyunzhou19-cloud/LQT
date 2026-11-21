/** A paid account's own compatible endpoint, kept on this device.
 * The account service is asked only whether connect is allowed and whether a turn may be held.
 * The key is written to the local store passed in, and is never put on an account-service request. */

const STORAGE_KEY = "lingqitu.ownEngine";
const PROTOCOLS = new Set(["openai", "anthropic", "gemini", "openai_responses"]);
const ROLES = new Set(["system", "user", "assistant"]);
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const SESSION = /^[a-f0-9]{64}$/i;
const VENDOR = /openai|anthropic|claude|gpt-|deepseek|aliyun|grok|qwen/i;
const MAX_MESSAGES = 200;
const MAX_CHARS = 200_000;

const PROTOCOL_LABEL = {
  openai: "OpenAI 兼容",
  anthropic: "Anthropic 兼容",
  gemini: "Gemini 兼容",
  openai_responses: "Responses 兼容",
};

function payOriginOf(value) {
  let url;
  try { url = new URL(value); } catch { return ""; }
  const local = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") && url.port === "8787";
  const live = url.protocol === "https:" && url.hostname === "vgyryo.com" && url.port === "";
  if ((!local && !live) || url.username || url.password || url.pathname !== "/") return "";
  return url.origin;
}

function sessionToken(value) {
  return typeof value === "string" && SESSION.test(value) ? value.toLowerCase() : "";
}

function loopbackHost(host) {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function ipv4Blocked(host) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const parts = match.slice(1).map((part) => Number(part));
  if (parts.some((part) => part > 255)) return true;
  const [a, b] = parts;
  if (a === 10 || a === 0 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && ((b >= 64 && b <= 127) || b === 100)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  return false;
}

/** https address with no userinfo, query, or fragment. Loopback is accepted only when `allowLoopback` is set. */
export function ownEngineBaseUrl(raw, allowLoopback = false) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  let url;
  try { url = new URL(raw.trim()); } catch { return ""; }
  if (url.username || url.password || url.search || url.hash || url.pathname.includes("..")) return "";
  const host = url.hostname.toLowerCase();
  if (!host || /^\d+$/.test(host) || host === "metadata.google.internal") return "";
  const loopback = loopbackHost(host);
  if (loopback) {
    if (!allowLoopback || (url.protocol !== "http:" && url.protocol !== "https:")) return "";
  } else if (url.protocol !== "https:" || host.includes(":") || ipv4Blocked(host)) return "";
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${path}`;
}

export function protocolLabel(protocol) {
  return PROTOCOL_LABEL[protocol] ?? "";
}

function scrub(text, key) {
  const clean = typeof text === "string" ? text : "";
  const hidden = typeof key === "string" && key.length >= 8 ? clean.split(key).join("[redacted]") : clean;
  return VENDOR.test(hidden) ? "网络错误，稍后重试" : hidden;
}

/** The record this device may keep. `error` is set instead of a record. */
export function ownEngineRecord(input, allowLoopback = false) {
  const source = input && typeof input === "object" ? input : {};
  const baseUrl = ownEngineBaseUrl(source.baseUrl, allowLoopback);
  if (!baseUrl) return { error: "请填写不带账号密码的 https 接口地址。" };
  const protocol = source.protocol;
  if (!PROTOCOLS.has(protocol)) return { error: "请选择接口协议。" };
  const model = typeof source.model === "string" ? source.model.trim() : "";
  if (!MODEL_ID.test(model)) return { error: "请填写模型标识。" };
  const key = typeof source.key === "string" ? source.key.trim() : "";
  if (key.length < 8 || key.length > 2000 || /\s/u.test(key) || /^https?:\/\//i.test(key)) return { error: "请填写密钥，不要填网址。" };
  const name = typeof source.name === "string" ? source.name.trim().slice(0, 80) : "";
  return { name, model, baseUrl, protocol, key };
}

export function publicOwnEngine(engine) {
  if (!engine || engine.error || typeof engine.key !== "string") return null;
  return { name: engine.name || engine.model, model: engine.model, baseUrl: engine.baseUrl, protocol: engine.protocol };
}

export function readOwnEngine(storage, allowLoopback = false) {
  let parsed = null;
  try { parsed = JSON.parse(storage.getItem(STORAGE_KEY) || "null"); } catch { parsed = null; }
  const engine = ownEngineRecord(parsed, allowLoopback);
  return engine.error ? null : engine;
}

export function clearOwnEngine(storage) {
  try { storage.removeItem(STORAGE_KEY); } catch { /* a private window may refuse the store */ }
}

function messagesOf(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_MESSAGES) return null;
  const messages = [];
  let chars = 0;
  for (const row of rows) {
    if (!row || typeof row.role !== "string" || !ROLES.has(row.role) || typeof row.content !== "string") return null;
    const content = row.content.trim();
    if (!content) continue;
    chars += content.length;
    if (chars > MAX_CHARS) return null;
    messages.push({ role: row.role, content });
  }
  return messages.some((row) => row.role === "user") ? messages : null;
}

function anthropicBody(model, messages) {
  const dialogue = messages.filter((row) => row.role !== "system");
  if (!dialogue.length || dialogue[0].role !== "user") return null;
  for (let i = 1; i < dialogue.length; i += 1) if (dialogue[i].role === dialogue[i - 1].role) return null;
  const system = messages.filter((row) => row.role === "system").map((row) => row.content).join("\n\n");
  return { model, max_tokens: 1024, ...(system ? { system } : {}), messages: dialogue };
}

function geminiBody(messages) {
  const system = messages.filter((row) => row.role === "system").map((row) => row.content).join("\n\n");
  const contents = messages.filter((row) => row.role !== "system").map((row) => ({
    role: row.role === "assistant" ? "model" : "user",
    parts: [{ text: row.content }],
  }));
  if (!contents.length) return null;
  return { ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents };
}

function requestFor(engine, messages) {
  if (engine.protocol === "anthropic") {
    const body = anthropicBody(engine.model, messages);
    return body ? { url: `${engine.baseUrl}/messages`, body } : null;
  }
  if (engine.protocol === "openai") return { url: `${engine.baseUrl}/chat/completions`, body: { model: engine.model, messages } };
  if (engine.protocol === "openai_responses") return { url: `${engine.baseUrl}/responses`, body: { model: engine.model, input: messages } };
  if (engine.protocol === "gemini") {
    const body = geminiBody(messages);
    return body ? { url: `${engine.baseUrl}/models/${encodeURIComponent(engine.model)}:generateContent`, body } : null;
  }
  return null;
}

function headersFor(protocol, key) {
  const headers = { "content-type": "application/json", authorization: `Bearer ${key}` };
  if (protocol === "anthropic") {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else if (protocol === "gemini") headers["x-goog-api-key"] = key;
  return headers;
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

async function postAccount(fetchImpl, origin, token, path, body) {
  const response = await fetchImpl(`${origin}${path}`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  try { return await response.json(); } catch { return null; }
}

const MISSED = "这次没有连上你的接口，额度已退回。";

/** One call to the user's endpoint. `reached` is true only when the reply has model text. */
export async function sendOwnEngine(engine, messages, fetchImpl) {
  const request = requestFor(engine, messages);
  if (!request) return { ok: false, reached: false, message: "这句话发不出去。" };
  let response;
  try {
    response = await fetchImpl(request.url, {
      method: "POST",
      headers: headersFor(engine.protocol, engine.key),
      body: JSON.stringify(request.body),
      redirect: "error",
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    return { ok: false, reached: false, message: MISSED };
  }
  if (!response || response.ok !== true) return { ok: false, reached: false, message: MISSED };
  let raw = "";
  try { raw = typeof response.text === "function" ? await response.text() : ""; } catch { return { ok: false, reached: false, message: MISSED }; }
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch { parsed = null; }
  const reply = replyOf(engine.protocol, parsed);
  const shown = (typeof reply === "string" ? reply : "").split(engine.key).join("").trim();
  if (!shown) return { ok: false, reached: false, message: MISSED };
  return { ok: true, reached: true, text: shown };
}

export async function connectOwnEngine({ fetchImpl, payOrigin, token, engine, store, allowLoopback = false }) {
  const origin = payOriginOf(payOrigin);
  const session = sessionToken(token);
  const record = ownEngineRecord(engine, allowLoopback);
  if (!origin || !session) return { ok: false, message: "请先登录。" };
  if (record.error) return { ok: false, message: record.error };
  let payload = null;
  try { payload = await postAccount(fetchImpl, origin, session, "/api/cloud/engines", {}); } catch { payload = null; }
  if (!payload) return { ok: false, message: "网络错误，稍后重试" };
  if (payload.allowed !== true) return { ok: false, message: scrub(payload.message, record.key) || "购买后才能接入自己的引擎。" };
  try { store.setItem(STORAGE_KEY, JSON.stringify(record)); } catch { return { ok: false, message: "这台设备保存不了密钥。" }; }
  return { ok: true, engine: publicOwnEngine(record) };
}

export async function runOwnEngineTurn({ fetchImpl, payOrigin, token, engine, messages, allowLoopback = false }) {
  const origin = payOriginOf(payOrigin);
  const session = sessionToken(token);
  const record = ownEngineRecord(engine, allowLoopback);
  const dialogue = messagesOf(messages);
  if (!origin || !session) return { ok: false, message: "请先登录。" };
  if (record.error) return { ok: false, message: record.error };
  if (!dialogue || !requestFor(record, dialogue)) return { ok: false, message: "这句话发不出去。" };
  let opened = null;
  try { opened = await postAccount(fetchImpl, origin, session, "/api/cloud/engines/turns", {}); } catch { opened = null; }
  if (!opened) return { ok: false, message: "网络错误，稍后重试" };
  if (opened.ok !== true || typeof opened.turnId !== "string") {
    return { ok: false, message: scrub(opened.message, record.key) || "还没有购买套餐，这次没有开始对话。" };
  }
  const spoken = await sendOwnEngine(record, dialogue, fetchImpl);
  try {
    await postAccount(fetchImpl, origin, session, `/api/cloud/engines/turns/${encodeURIComponent(opened.turnId)}/settle`, { reached: spoken.reached === true });
  } catch { /* a missed settle stays held until the account service releases it */ }
  if (spoken.ok) return { ok: true, text: spoken.text, name: record.name || record.model };
  return { ok: false, message: spoken.message || MISSED };
}
