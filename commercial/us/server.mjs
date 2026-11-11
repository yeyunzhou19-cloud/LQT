/** US runtime. The OpenAI key and the model name live only in this process.
 * Every model call needs a Shenzhen pass, and one pass buys one call. The Shenzhen session token is never accepted here.
 * POST /v1/chat/completions is the OpenAI-compatible route the desktop harness drives, tools and all; the pass is
 * its bearer. POST /api/chat is the plain web chat, which may also call lk666.
 * A caller-supplied model is refused. lk666 is called only for a job the model cannot do itself.
 * Only the signed usage report goes back to Shenzhen; an undelivered report is kept and retried.
 *
 * Required settings:
 * - OPENAI_API_KEY, OPENAI_MODEL.
 * - LINGQITU_US_STATE: path of the state file; spent passes and undelivered reports survive a restart.
 * - LINGQITU_PASS_VERIFY_KEY: Shenzhen's Ed25519 public key that passes must verify against.
 * - LINGQITU_USAGE_SIGNING_KEY: this runtime's Ed25519 private key (`node commercial/keys.mjs`) that signs usage reports.
 * - LINGQITU_PAY_ORIGIN: the Shenzhen origin that receives usage reports; https, or http on loopback. */

import { createServer } from "node:http";
import { privateKey, publicKey, readPass, signUsage } from "../pass.mjs";
import { missingSettings, readState, writeState } from "../state.mjs";

const REPORT_RETRY_MS = 30 * 1000;
const MAX_BODY_BYTES = 16 * 1024 * 1024;
/** What every reply names as its model, so the upstream model name never leaves this process. */
export const HOSTED_MODEL = "lingqitu-us";
const CHAT_FIELDS = new Set([
  "messages", "tools", "tool_choice", "parallel_tool_calls", "stream", "max_tokens", "max_completion_tokens",
  "temperature", "top_p", "response_format", "reasoning_effort", "stop", "seed",
]);
const CHAT_ROLES = new Set(["system", "developer", "user", "assistant", "tool"]);
const MAX_CHAT_MESSAGES = 1000;
/** Upstream refusals the harness reacts to (context too long, too many requests); the rest become a plain 502. */
const RELAYED_ERRORS = new Set([400, 413, 422, 429]);

const ROLES = new Set(["system", "user", "assistant"]);
const LK666_TOOL = {
  type: "function",
  function: {
    name: "lk666",
    description: "Make a video or do another job the model cannot do itself.",
    parameters: {
      type: "object",
      properties: { job: { type: "string" } },
      required: ["job"],
      additionalProperties: false,
    },
  },
};

function messagesOf(body) {
  if (!Array.isArray(body.messages)) return [];
  return body.messages.flatMap((row) => {
    if (!row || typeof row.content !== "string" || !ROLES.has(row.role)) return [];
    return [{ role: row.role, content: row.content }];
  });
}

function refusal(status) {
  return { status, body: { error: { message: "网络错误，稍后重试" } } };
}

export function runtimeBody(messages, env) {
  return {
    model: env.OPENAI_MODEL,
    messages,
    ...(env.LINGQITU_LK666_URL ? { tools: [LK666_TOOL] } : {}),
  };
}

async function callLk666(job, env, fetchImpl) {
  if (!env.LINGQITU_LK666_URL) return "unavailable";
  const response = await fetchImpl(env.LINGQITU_LK666_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(env.LINGQITU_LK666_KEY ? { authorization: `Bearer ${env.LINGQITU_LK666_KEY}` } : {}),
    },
    body: JSON.stringify({ job }),
  });
  if (!response.ok) return "unavailable";
  const row = await response.json();
  return typeof row?.result === "string" ? row.result : "unavailable";
}

const spent = new Map();
const outbox = [];

export function loadUsState(file) {
  const saved = readState(file);
  spent.clear();
  for (const [tid, exp] of saved?.spent ?? []) spent.set(tid, exp);
  outbox.splice(0, outbox.length, ...(saved?.outbox ?? []));
}

export function saveUsState(file) {
  writeState(file, { spent: [...spent], outbox });
}

export function pendingReports() {
  return outbox.length;
}

function spend(pass, now) {
  for (const [key, exp] of spent) if (exp <= now) spent.delete(key);
  const key = `${pass.tid}:${pass.n}`;
  if (spent.has(key)) return false;
  spent.set(key, pass.exp);
  return true;
}

function originAllowed(text) {
  try {
    const url = new URL(text);
    return url.protocol === "https:" || (url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost"));
  } catch {
    return false;
  }
}

export function usKeys(env = process.env) {
  return { pass: publicKey(env.LINGQITU_PASS_VERIFY_KEY), usage: privateKey(env.LINGQITU_USAGE_SIGNING_KEY) };
}

export function usConfigProblems(env = process.env) {
  const keys = usKeys(env);
  return missingSettings({
    OPENAI_API_KEY: Boolean(env.OPENAI_API_KEY),
    OPENAI_MODEL: Boolean(env.OPENAI_MODEL),
    LINGQITU_US_STATE: Boolean(env.LINGQITU_US_STATE),
    LINGQITU_PASS_VERIFY_KEY: Boolean(keys.pass),
    LINGQITU_USAGE_SIGNING_KEY: Boolean(keys.usage),
    LINGQITU_PAY_ORIGIN: originAllowed(env.LINGQITU_PAY_ORIGIN),
  });
}

export async function handleUs(method, path, body, { passKey, complete, report, saved = () => {}, now = Date.now() }) {
  if (method === "GET" && path === "/api/health") return { status: 200, body: { ok: true } };
  if (method !== "POST" || (path !== "/api/chat" && path !== "/api/cloud/run")) return refusal(404);
  if (body.model !== undefined) return refusal(400);
  const pass = readPass(passKey, body.pass, now);
  if (!pass || pass.tid !== body.taskId) return refusal(401);
  const messages = messagesOf(body);
  if (!messages.length) return refusal(400);
  if (!spend(pass, now)) return refusal(409);
  saved();
  if (path === "/api/cloud/run") return { status: 200, body: { ok: true, taskId: pass.tid } };
  let result;
  try { result = await complete(messages); } catch { result = refusal(502); }
  await report({ uid: pass.uid, tid: pass.tid, n: pass.n, ok: result.status === 200, usage: result.usage });
  return { status: result.status, body: result.body };
}

/** The harness's request with the fixed model put in and anything else dropped; null when it is not a chat request. */
export function hostedChatBody(body, env) {
  if (!body || typeof body !== "object" || Array.isArray(body) || "model" in body) return null;
  const { messages } = body;
  if (!Array.isArray(messages) || !messages.length || messages.length > MAX_CHAT_MESSAGES) return null;
  if (!messages.every((row) => row && typeof row === "object" && CHAT_ROLES.has(row.role))) return null;
  const payload = { model: env.OPENAI_MODEL };
  for (const [field, value] of Object.entries(body)) if (CHAT_FIELDS.has(field)) payload[field] = value;
  if (payload.stream === true) payload.stream_options = { include_usage: true };
  else delete payload.stream;
  return payload;
}

function tokens(usage) {
  return { prompt_tokens: Number(usage?.prompt_tokens) || 0, completion_tokens: Number(usage?.completion_tokens) || 0 };
}

async function upstreamRefusal(response) {
  if (!RELAYED_ERRORS.has(response.status)) return refusal(502);
  const row = await response.json().catch(() => null);
  const error = row?.error;
  if (!error || typeof error.message !== "string") return refusal(response.status);
  return { status: response.status, body: { error: {
    message: error.message,
    ...(typeof error.type === "string" ? { type: error.type } : {}),
    ...(typeof error.code === "string" ? { code: error.code } : {}),
  } } };
}

function relayLine(line, usage) {
  const data = /^data: (.*?)(\r?\n)?$/.exec(line);
  if (!data || data[1] === "[DONE]") return line;
  let row;
  try { row = JSON.parse(data[1]); } catch { return line; }
  if (row?.usage) Object.assign(usage, tokens(row.usage));
  if (row && "model" in row) row.model = HOSTED_MODEL;
  return `data: ${JSON.stringify(row)}${data[2] ?? ""}`;
}

async function* relayStream(body, usage) {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of body) {
    pending += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = pending.indexOf("\n")) >= 0) {
      yield relayLine(pending.slice(0, end + 1), usage);
      pending = pending.slice(end + 1);
    }
  }
  pending += decoder.decode();
  if (pending) yield relayLine(pending, usage);
}

/** One harness model call. Returns `{ status, body }`, or `{ status: 200, stream }` whose usage is reported when it ends. */
export async function handleChatCompletions(authorization, body, { passKey, env, upstream, report, saved = () => {}, now = Date.now() }) {
  const pass = readPass(passKey, String(authorization ?? "").replace(/^Bearer /, ""), now);
  if (!pass) return refusal(401);
  const payload = hostedChatBody(body, env);
  if (!payload) return refusal(400);
  if (!spend(pass, now)) return refusal(409);
  saved();
  const row = { uid: pass.uid, tid: pass.tid, n: pass.n };
  let response;
  try { response = await upstream(payload); } catch { response = null; }
  if (!response?.ok) {
    await report({ ...row, ok: false });
    return response ? upstreamRefusal(response) : refusal(502);
  }
  if (!payload.stream) {
    const reply = await response.json().catch(() => null);
    if (!reply || typeof reply !== "object") {
      await report({ ...row, ok: false });
      return refusal(502);
    }
    await report({ ...row, ok: true, usage: tokens(reply.usage) });
    return { status: 200, body: { ...reply, model: HOSTED_MODEL } };
  }
  const usage = tokens(null);
  const stream = (async function* () {
    let finished = false;
    try {
      yield* relayStream(response.body, usage);
      finished = true;
    } finally {
      await report({ ...row, ok: finished || usage.prompt_tokens + usage.completion_tokens > 0, usage });
    }
  })();
  return { status: 200, stream };
}

export function openAIChat(env, fetchImpl = fetch) {
  return (payload, signal) => fetchImpl("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${env.OPENAI_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
}

export function queueUsage(row, usageKey) {
  const report = signUsage(usageKey, row);
  if (report) outbox.push(report);
}

/** Delivers queued reports in order. 404 and 409 mean Shenzhen will never accept that report, so it is dropped. */
export async function flushReports(payOrigin, fetchImpl = fetch) {
  while (outbox.length) {
    let status = 0;
    try {
      const response = await fetchImpl(new URL("/api/cloud/usage", payOrigin), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ report: outbox[0] }),
        signal: AbortSignal.timeout(10_000),
      });
      status = response.status;
    } catch {
      status = 0;
    }
    if (!(status >= 200 && status < 300) && status !== 404 && status !== 409) return false;
    outbox.shift();
  }
  return true;
}

export async function completeWithOpenAI(messages, env = process.env, fetchImpl = fetch) {
  if (!env.OPENAI_API_KEY || !env.OPENAI_MODEL) return refusal(503);
  const thread = messages.map((message) => ({ ...message }));
  const usage = { prompt_tokens: 0, completion_tokens: 0 };
  for (let round = 0; round < 4; round += 1) {
    const response = await fetchImpl("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${env.OPENAI_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify(runtimeBody(thread, env)),
    });
    if (!response.ok) return { ...refusal(response.status || 502), usage };
    const row = await response.json();
    usage.prompt_tokens += Number(row.usage?.prompt_tokens) || 0;
    usage.completion_tokens += Number(row.usage?.completion_tokens) || 0;
    const message = row.choices?.[0]?.message ?? {};
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls.filter((call) => call?.function?.name === "lk666") : [];
    if (!calls.length) {
      return { status: 200, body: { choices: [{ message: { content: typeof message.content === "string" ? message.content : "" } }], usage }, usage };
    }
    thread.push({ role: "assistant", content: typeof message.content === "string" ? message.content : "", tool_calls: calls });
    for (const call of calls) {
      let job = "";
      try { job = JSON.parse(call.function.arguments).job ?? ""; } catch { job = ""; }
      const result = await callLk666(String(job), env, fetchImpl);
      thread.push({ role: "tool", tool_call_id: call.id, content: result });
    }
  }
  return { ...refusal(502), usage };
}

export function startUsServer(port = Number(process.env.LINGQITU_US_PORT || 8788), env = process.env) {
  const problems = usConfigProblems(env);
  if (problems.length) throw new Error(`US runtime is missing or has unusable settings: ${problems.join(", ")}`);
  const file = env.LINGQITU_US_STATE;
  const keys = usKeys(env);
  loadUsState(file);
  let flushing = null;
  const flush = () => {
    flushing ??= flushReports(env.LINGQITU_PAY_ORIGIN).finally(() => {
      flushing = null;
      saveUsState(file);
    });
    return flushing;
  };
  const retry = setInterval(() => void flush(), REPORT_RETRY_MS);
  retry.unref();
  void flush();
  const report = async (row) => {
    queueUsage(row, keys.usage);
    saveUsState(file);
    await flush();
  };
  const server = createServer(async (request, response) => {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        response.writeHead(413, { "content-type": "application/json; charset=utf-8" });
        response.end(JSON.stringify(refusal(413).body));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    }
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { body = {}; }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method === "POST" && url.pathname === "/v1/chat/completions") {
      const abort = new AbortController();
      response.on("close", () => abort.abort());
      const result = await handleChatCompletions(request.headers.authorization, body, {
        passKey: keys.pass,
        env,
        upstream: (payload) => openAIChat(env)(payload, abort.signal),
        report,
        saved: () => saveUsState(file),
      });
      if (!result.stream) {
        response.writeHead(result.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        response.end(JSON.stringify(result.body));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" });
      try {
        for await (const text of result.stream) response.write(text);
      } catch {
        abort.abort();
      }
      response.end();
      return;
    }
    const result = await handleUs(request.method ?? "GET", url.pathname, body, {
      passKey: keys.pass,
      complete: (messages) => completeWithOpenAI(messages, env),
      report,
      saved: () => saveUsState(file),
    });
    response.writeHead(result.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify(result.body));
  });
  server.on("close", () => clearInterval(retry));
  server.listen(port, "127.0.0.1");
  return server;
}

if (process.argv[1] && process.argv[1].endsWith("server.mjs")) startUsServer();
