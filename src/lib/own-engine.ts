/** A compatible endpoint kept in the browser store on this device. A commercial account is not allowed to connect one.
 * Account-service calls carry no key. Loopback addresses are accepted only when `allowLoopback` is set. */

const STORAGE_KEY = "lingqitu.ownEngine";
const PROTOCOLS = new Set(["openai", "anthropic", "gemini", "openai_responses"]);
const ROLES = new Set(["system", "user", "assistant"]);
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const SESSION = /^[a-f0-9]{64}$/i;
const VENDOR = /openai|anthropic|claude|gpt-|deepseek|aliyun|grok|qwen/i;
const MAX_MESSAGES = 200;
const MAX_CHARS = 200_000;
const MISSED = "这次没有连上你的接口，额度已退回。";

export interface OwnEngineInput {
  name?: unknown;
  model?: unknown;
  baseUrl?: unknown;
  protocol?: unknown;
  key?: unknown;
}

export interface OwnEngine {
  name: string;
  model: string;
  baseUrl: string;
  protocol: string;
  key: string;
}

export interface PublicOwnEngine {
  name: string;
  model: string;
  baseUrl: string;
  protocol: string;
}

type Store = { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void; removeItem: (key: string) => void };

function payOriginOf(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { return ""; }
  const local = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") && url.port === "8787";
  const live = url.protocol === "https:" && url.hostname === "vgyryo.com" && url.port === "";
  if ((!local && !live) || url.username || url.password || url.pathname !== "/") return "";
  return url.origin;
}

function sessionToken(value: string): string {
  return SESSION.test(value) ? value.toLowerCase() : "";
}

function loopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function ipv4Blocked(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const parts = match.slice(1).map((part) => Number(part));
  if (parts.some((part) => part > 255)) return true;
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  if (a === 10 || a === 0 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && ((b >= 64 && b <= 127) || b === 100)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  return false;
}

export function ownEngineBaseUrl(raw: unknown, allowLoopback = false): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return ""; }
  if (url.username || url.password || url.search || url.hash || url.pathname.includes("..")) return "";
  const host = url.hostname.toLowerCase();
  if (!host || /^\d+$/.test(host) || host === "metadata.google.internal") return "";
  if (loopbackHost(host)) {
    if (!allowLoopback || (url.protocol !== "http:" && url.protocol !== "https:")) return "";
  } else if (url.protocol !== "https:" || host.includes(":") || ipv4Blocked(host)) return "";
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function scrub(text: unknown, key: string): string {
  const clean = typeof text === "string" ? text : "";
  const hidden = key.length >= 8 ? clean.split(key).join("[redacted]") : clean;
  return VENDOR.test(hidden) ? "网络错误，稍后重试" : hidden;
}

export function ownEngineRecord(input: OwnEngineInput | null | undefined, allowLoopback = false): OwnEngine | { error: string } {
  const source = input && typeof input === "object" ? input : {};
  const baseUrl = ownEngineBaseUrl(source.baseUrl, allowLoopback);
  if (!baseUrl) return { error: "请填写不带账号密码的 https 接口地址。" };
  if (typeof source.protocol !== "string" || !PROTOCOLS.has(source.protocol)) return { error: "请选择接口协议。" };
  const model = typeof source.model === "string" ? source.model.trim() : "";
  if (!MODEL_ID.test(model)) return { error: "请填写模型标识。" };
  const key = typeof source.key === "string" ? source.key.trim() : "";
  if (key.length < 8 || key.length > 2000 || /\s/u.test(key) || /^https?:\/\//i.test(key)) return { error: "请填写密钥，不要填网址。" };
  const name = typeof source.name === "string" ? source.name.trim().slice(0, 80) : "";
  return { name, model, baseUrl, protocol: source.protocol, key };
}

export function publicOwnEngine(engine: OwnEngine | { error: string } | null): PublicOwnEngine | null {
  if (!engine || !("key" in engine) || typeof engine.key !== "string") return null;
  return { name: engine.name || engine.model, model: engine.model, baseUrl: engine.baseUrl, protocol: engine.protocol };
}

export function readOwnEngine(storage: Store, allowLoopback = false): OwnEngine | null {
  let parsed: OwnEngineInput | null = null;
  try { parsed = JSON.parse(storage.getItem(STORAGE_KEY) || "null") as OwnEngineInput | null; } catch { parsed = null; }
  const engine = ownEngineRecord(parsed, allowLoopback);
  return "error" in engine ? null : engine;
}

export function clearOwnEngine(storage: Store): void {
  try { storage.removeItem(STORAGE_KEY); } catch { /* a private window may refuse the store */ }
}

function messagesOf(rows: readonly { role?: unknown; content?: unknown }[]): { role: string; content: string }[] | null {
  if (!rows.length || rows.length > MAX_MESSAGES) return null;
  const messages: { role: string; content: string }[] = [];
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

function anthropicBody(model: string, messages: { role: string; content: string }[]) {
  const dialogue = messages.filter((row) => row.role !== "system");
  if (!dialogue.length || dialogue[0]?.role !== "user") return null;
  for (let i = 1; i < dialogue.length; i += 1) if (dialogue[i]?.role === dialogue[i - 1]?.role) return null;
  const system = messages.filter((row) => row.role === "system").map((row) => row.content).join("\n\n");
  return { model, max_tokens: 1024, ...(system ? { system } : {}), messages: dialogue };
}

function geminiBody(messages: { role: string; content: string }[]) {
  const system = messages.filter((row) => row.role === "system").map((row) => row.content).join("\n\n");
  const contents = messages.filter((row) => row.role !== "system").map((row) => ({
    role: row.role === "assistant" ? "model" : "user",
    parts: [{ text: row.content }],
  }));
  if (!contents.length) return null;
  return { ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents };
}

function requestFor(engine: OwnEngine, messages: { role: string; content: string }[]): { url: string; body: unknown } | null {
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

function headersFor(protocol: string, key: string): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json", authorization: `Bearer ${key}` };
  if (protocol === "anthropic") {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else if (protocol === "gemini") headers["x-goog-api-key"] = key;
  return headers;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => {
    if (!part || typeof part !== "object") return "";
    const text = (part as { text?: unknown }).text;
    return typeof text === "string" ? text : "";
  }).join("");
}

function replyOf(protocol: string, row: unknown): string {
  if (!row || typeof row !== "object" || Array.isArray(row)) return "";
  const record = row as {
    content?: unknown;
    choices?: { message?: { content?: unknown } }[];
    output_text?: unknown;
    output?: { content?: unknown }[];
    candidates?: { content?: { parts?: unknown } }[];
  };
  if (protocol === "anthropic") {
    if (!Array.isArray(record.content)) return textOf(record.content);
    return record.content.filter((part) => part && typeof part === "object" && (part as { type?: unknown }).type === "text").map((part) => (part as { text?: unknown }).text).filter((text): text is string => typeof text === "string").join("");
  }
  if (protocol === "openai") return textOf(record.choices?.[0]?.message?.content);
  if (protocol === "openai_responses") {
    if (typeof record.output_text === "string" && record.output_text) return record.output_text;
    return (record.output ?? []).map((item) => textOf(item?.content)).filter(Boolean).join("");
  }
  if (protocol === "gemini") return textOf(record.candidates?.[0]?.content?.parts);
  return "";
}

async function postAccount(fetchImpl: typeof fetch, origin: string, token: string, path: string, body: unknown): Promise<Record<string, unknown> | null> {
  const response = await fetchImpl(`${origin}${path}`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  try { return await response.json() as Record<string, unknown>; } catch { return null; }
}

export async function sendOwnEngine(engine: OwnEngine, messages: { role: string; content: string }[], fetchImpl: typeof fetch): Promise<{ ok: true; reached: true; text: string } | { ok: false; reached: false; message: string }> {
  const request = requestFor(engine, messages);
  if (!request) return { ok: false, reached: false, message: "这句话发不出去。" };
  let response: Response;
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
  if (!response?.ok) return { ok: false, reached: false, message: MISSED };
  let raw = "";
  try { raw = await response.text(); } catch { return { ok: false, reached: false, message: MISSED }; }
  let parsed: unknown = null;
  try { parsed = JSON.parse(raw); } catch { parsed = null; }
  const shown = replyOf(engine.protocol, parsed).split(engine.key).join("").trim();
  if (!shown) return { ok: false, reached: false, message: MISSED };
  return { ok: true, reached: true, text: shown };
}

export async function connectOwnEngine(deps: {
  fetchImpl: typeof fetch;
  payOrigin: string;
  token: string;
  engine: OwnEngineInput;
  store: Store;
  allowLoopback?: boolean;
}): Promise<{ ok: true; engine: PublicOwnEngine } | { ok: false; message: string }> {
  const origin = payOriginOf(deps.payOrigin);
  const session = sessionToken(deps.token);
  const allowLoopback = deps.allowLoopback === true;
  const record = ownEngineRecord(deps.engine, allowLoopback);
  if (!origin || !session) return { ok: false, message: "请先登录。" };
  if ("error" in record) return { ok: false, message: record.error };
  let payload: Record<string, unknown> | null = null;
  try { payload = await postAccount(deps.fetchImpl, origin, session, "/api/cloud/engines", {}); } catch { payload = null; }
  if (!payload) return { ok: false, message: "网络错误，稍后重试" };
  if (payload.allowed !== true) return { ok: false, message: scrub(payload.message, record.key) || "灵启途使用公司提供的模型，不能接入自己的引擎。" };
  try { deps.store.setItem(STORAGE_KEY, JSON.stringify(record)); } catch { return { ok: false, message: "这台设备保存不了密钥。" }; }
  const view = publicOwnEngine(record);
  return view ? { ok: true, engine: view } : { ok: false, message: "网络错误，稍后重试" };
}

export async function runOwnEngineTurn(deps: {
  fetchImpl: typeof fetch;
  payOrigin: string;
  token: string;
  engine: OwnEngineInput;
  messages: readonly { role?: unknown; content?: unknown }[];
  allowLoopback?: boolean;
}): Promise<{ ok: true; text: string; name: string } | { ok: false; message: string }> {
  const origin = payOriginOf(deps.payOrigin);
  const session = sessionToken(deps.token);
  const allowLoopback = deps.allowLoopback === true;
  const record = ownEngineRecord(deps.engine, allowLoopback);
  const dialogue = messagesOf(deps.messages);
  if (!origin || !session) return { ok: false, message: "请先登录。" };
  if ("error" in record) return { ok: false, message: record.error };
  if (!dialogue || !requestFor(record, dialogue)) return { ok: false, message: "这句话发不出去。" };
  let opened: Record<string, unknown> | null = null;
  try { opened = await postAccount(deps.fetchImpl, origin, session, "/api/cloud/engines/turns", {}); } catch { opened = null; }
  if (!opened) return { ok: false, message: "网络错误，稍后重试" };
  if (opened.ok !== true || typeof opened.turnId !== "string") {
    return { ok: false, message: scrub(opened.message, record.key) || "还没有购买套餐，这次没有开始对话。" };
  }
  const spoken = await sendOwnEngine(record, dialogue, deps.fetchImpl);
  try {
    await postAccount(deps.fetchImpl, origin, session, `/api/cloud/engines/turns/${encodeURIComponent(opened.turnId)}/settle`, { reached: spoken.reached === true });
  } catch { /* a missed settle stays held until the account service releases it */ }
  if (spoken.ok) return { ok: true, text: spoken.text, name: record.name || record.model };
  return { ok: false, message: spoken.message || MISSED };
}
