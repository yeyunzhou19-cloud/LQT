/** US runtime. The OpenAI key and model live only in this process.
 * A request is accepted only with a Shenzhen pass. The login session is ignored.
 * Nothing here is forwarded to Shenzhen. */

import { createServer } from "node:http";
import { passSecret, readPass } from "../pass.mjs";

const ROLES = new Set(["system", "user", "assistant"]);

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

export async function handleUs(method, path, body, complete) {
  if (method !== "POST" || (path !== "/api/chat" && path !== "/api/cloud/run")) return { status: 404, body: { error: { message: "网络错误，稍后重试" } } };
  if (body.model !== undefined) return refusal(400);
  const pass = typeof body.pass === "string" ? readPass(passSecret(), body.pass) : null;
  if (typeof body.pass === "string" && (!pass || pass.tid !== body.taskId)) return refusal(401);
  if (!pass && (typeof body.token !== "string" || typeof body.taskId !== "string")) return refusal(401);
  const messages = messagesOf(body);
  if (!messages.length) return refusal(400);
  if (path === "/api/cloud/run") return { status: 200, body: { ok: true, taskId: pass.tid } };
  return complete(messages);
}

export async function completeWithOpenAI(messages, env = process.env, fetchImpl = fetch) {
  const key = env.OPENAI_API_KEY;
  const model = env.OPENAI_MODEL;
  if (!key || !model) return refusal(503);
  const response = await fetchImpl("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ model, messages, stream: true }),
  });
  if (!response.ok || !response.body) return refusal(response.status || 502);
  return { status: 200, body: response.body, type: "stream" };
}

export function startUsServer(port = Number(process.env.LINGQITU_US_PORT || 8788), env = process.env) {
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { body = {}; }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const result = await handleUs(request.method ?? "GET", url.pathname, body, (messages) => completeWithOpenAI(messages, env));
    if (result.type === "stream") {
      response.writeHead(result.status, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" });
      for await (const chunk of result.body) response.write(chunk);
      response.end();
      return;
    }
    response.writeHead(result.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify(result.body));
  });
  server.listen(port, "127.0.0.1");
  return server;
}

if (process.argv[1] && process.argv[1].endsWith("server.mjs")) startUsServer();
