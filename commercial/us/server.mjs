/** US runtime. The OpenAI key and the model name live only in this process.
 * Every run needs a Shenzhen pass, and one pass buys one run. The Shenzhen session token is never accepted here.
 * A caller-supplied model is refused. lk666 is called only for a job the model cannot do itself.
 * Only the signed usage report goes back to Shenzhen. */

import { createServer } from "node:http";
import { passSecret, readPass, signUsage } from "../pass.mjs";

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

function spend(pass, now) {
  for (const [tid, exp] of spent) if (exp <= now) spent.delete(tid);
  if (spent.has(pass.tid)) return false;
  spent.set(pass.tid, pass.exp);
  return true;
}

export async function handleUs(method, path, body, { complete, report, now = Date.now() }) {
  if (method !== "POST" || (path !== "/api/chat" && path !== "/api/cloud/run")) return refusal(404);
  if (body.model !== undefined) return refusal(400);
  const pass = readPass(passSecret(), body.pass, now);
  if (!pass || pass.tid !== body.taskId) return refusal(401);
  const messages = messagesOf(body);
  if (!messages.length) return refusal(400);
  if (!spend(pass, now)) return refusal(409);
  if (path === "/api/cloud/run") return { status: 200, body: { ok: true, taskId: pass.tid } };
  let result;
  try { result = await complete(messages); } catch { result = refusal(502); }
  await report({ uid: pass.uid, tid: pass.tid, ok: result.status === 200, usage: result.usage });
  return { status: result.status, body: result.body };
}

export async function reportUsage(row, env = process.env, fetchImpl = fetch) {
  const report = signUsage(passSecret(env), row);
  if (!env.LINGQITU_PAY_ORIGIN || !report) return false;
  try {
    const response = await fetchImpl(new URL("/api/cloud/usage", env.LINGQITU_PAY_ORIGIN), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ report }),
    });
    return response.ok;
  } catch {
    return false;
  }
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
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { body = {}; }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const result = await handleUs(request.method ?? "GET", url.pathname, body, {
      complete: (messages) => completeWithOpenAI(messages, env),
      report: (row) => reportUsage(row, env),
    });
    response.writeHead(result.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify(result.body));
  });
  server.listen(port, "127.0.0.1");
  return server;
}

if (process.argv[1] && process.argv[1].endsWith("server.mjs")) startUsServer();
