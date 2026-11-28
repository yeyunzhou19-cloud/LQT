// Shenzhen (127.0.0.1:8787) and the US runtime (127.0.0.1:8788) in one foreground process.
// The US process stays up as backup and is not the desktop model path. A loopback stand-in
// answers POST /v1/messages for the desktop harness. One account holds TURNS turns. No real
// key, account, or payment is used, and no lk666 host is contacted.
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { newKeyPair } from "../../commercial/pass.mjs";

const OPENAI_RESPONSES = "https://api.openai.com/v1/responses";
const turns = Number(process.env.TURNS || 3);
const dir = mkdtempSync(join(tmpdir(), "lingqitu-local-runtime-"));
const pass = newKeyPair();
const usage = newKeyPair();
const session = randomBytes(32).toString("hex");
const userId = "local-account";
const seen = [];

writeFileSync(join(dir, "pay.json"), JSON.stringify({
  users: [["local@example.test", { password: "", userId }]],
  usersById: [[userId, { id: userId, email: "local@example.test", phone: "", createdAt: new Date().toISOString(), turns, total: turns }]],
  sessions: [[createHash("sha256").update(session).digest("hex"), userId]],
  tasks: [], accounts: [], orders: [],
}));
Object.assign(process.env, {
  LINGQITU_PAY_STATE: join(dir, "pay.json"),
  LINGQITU_PASS_SIGNING_KEY: pass.privateKey,
  LINGQITU_USAGE_VERIFY_KEY: usage.publicKey,
  LINGQITU_US_STATE: join(dir, "us.json"),
  LINGQITU_PASS_VERIFY_KEY: pass.publicKey,
  LINGQITU_USAGE_SIGNING_KEY: usage.privateKey,
  LINGQITU_PAY_ORIGIN: "http://127.0.0.1:8787",
  OPENAI_API_KEY: "sk-local-fixture",
  OPENAI_MODEL: "fixture-model",
  LINGQITU_LK666_KEY: "fixture-lk666-key",
});

function toolResultsOf(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const anthropic = messages.some((row) => Array.isArray(row?.content) && row.content.some((part) => part?.type === "tool_result"));
  const openai = messages.some((row) => row?.role === "tool");
  const input = Array.isArray(body.input) ? body.input : [];
  return anthropic || openai || input.some((item) => item?.type === "function_call_output");
}

/** First call of a turn with function tools asks for one unknown tool, so the turn needs a second model call. */
const upstream = createServer(async (req, res) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  const body = JSON.parse(text);
  const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  const tools = body.tools ?? [];
  const functions = tools.filter((tool) => tool.type === "function" || tool.name).length;
  const toolResults = toolResultsOf(body);
  seen.push({
    path, authorization: req.headers.authorization, model: body.model, stream: body.stream === true, store: body.store,
    tools: functions, hostedTools: tools.filter((tool) => tool.type && tool.type !== "function").map((tool) => tool.type), toolResults,
  });
  const askTool = functions && !toolResults;
  if (path === "/v1/messages") {
    const content = askTool
      ? [{ type: "tool_use", id: "call_1", name: "fixture_missing_tool", input: {} }]
      : [{ type: "text", text: body.stream ? "你好，我是灵启途。" : "本地标题" }];
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ content, stop_reason: askTool ? "tool_use" : "end_turn" }));
    return;
  }
  const usage = { input_tokens: 20, output_tokens: 5 };
  const output = askTool
    ? [{ type: "function_call", id: "fc_1", call_id: "call_1", name: "fixture_missing_tool", arguments: "{}", status: "completed" }]
    : [{ type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: body.stream ? "你好，我是灵启途。" : "本地标题" }] }];
  const response = { id: "resp_local", model: body.model, status: "completed", output, usage };
  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(response));
    return;
  }
  const events = [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    ...output.map((item, index) => ({ type: "response.output_item.done", output_index: index, item })),
    { type: "response.completed", response },
  ];
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
});
await new Promise((ready) => upstream.listen(0, "127.0.0.1", ready));
const domesticOrigin = `http://127.0.0.1:${upstream.address().port}`;
const upstreamUrl = `${domesticOrigin}/v1/responses`;
process.env.LINGQITU_LK666_URL = domesticOrigin;
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = String(input);
  if (url === OPENAI_RESPONSES) return realFetch(upstreamUrl, init);
  let host = "";
  try { host = new URL(url).hostname; } catch { host = ""; }
  if (host === "api.lk888.ai" || host === "api.lk666.ai") {
    return Promise.resolve(new Response(JSON.stringify({ content: [{ type: "text", text: "本地回复" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
  }
  return realFetch(input, init);
};

const { startPayServer } = await import("../../commercial/pay/server.mjs");
const { startUsServer } = await import("../../commercial/us/server.mjs");
const servers = [upstream, await startPayServer(8787), await startUsServer(8788)];

const accountServer = createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ upstream: seen }, null, 2));
});
await new Promise((ready) => accountServer.listen(0, "127.0.0.1", ready));
servers.push(accountServer);
process.stdout.write(`${JSON.stringify({ ok: true, session, dir, domesticOrigin, upstreamCalls: `http://127.0.0.1:${accountServer.address().port}/` }, null, 2)}\n`);

const stop = () => {
  for (const server of servers) server.close();
  rmSync(dir, { recursive: true, force: true });
  process.exit(0);
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
