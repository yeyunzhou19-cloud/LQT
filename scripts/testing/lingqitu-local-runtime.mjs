// Shenzhen (127.0.0.1:8787) and the US runtime (127.0.0.1:8788) in one foreground process, with a loopback stand-in
// for OpenAI, one account holding TURNS turns and a printed session token. No real key, account or payment is used.
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { newKeyPair } from "../../commercial/pass.mjs";

const OPENAI_COMPLETIONS = "https://api.openai.com/v1/chat/completions";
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
});

/** First call of a turn with tools asks for one unknown tool, so the turn needs a second model call. */
const upstream = createServer(async (req, res) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  const body = JSON.parse(text);
  const toolResults = body.messages.filter((message) => message.role === "tool").length;
  seen.push({ authorization: req.headers.authorization, model: body.model, stream: body.stream === true, tools: body.tools?.length ?? 0, toolResults });
  const usageChunk = { choices: [], usage: { prompt_tokens: 20, completion_tokens: 5 } };
  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ model: body.model, choices: [{ message: { role: "assistant", content: "本地标题" }, finish_reason: "stop" }], usage: usageChunk.usage }));
    return;
  }
  const chunks = body.tools?.length && toolResults === 0
    ? [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "fixture_missing_tool", arguments: "{}" } }] }, finish_reason: "tool_calls" }] }]
    : [{ model: body.model, choices: [{ delta: { content: "你好，我是灵启途。" }, finish_reason: "stop" }] }];
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end([...chunks, usageChunk].map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n");
});
await new Promise((ready) => upstream.listen(0, "127.0.0.1", ready));
const upstreamUrl = `http://127.0.0.1:${upstream.address().port}/v1/chat/completions`;
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => realFetch(String(input) === OPENAI_COMPLETIONS ? upstreamUrl : input, init);

const { startPayServer } = await import("../../commercial/pay/server.mjs");
const { startUsServer } = await import("../../commercial/us/server.mjs");
const servers = [upstream, startPayServer(8787), startUsServer(8788)];

const accountServer = createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ upstream: seen }, null, 2));
});
await new Promise((ready) => accountServer.listen(0, "127.0.0.1", ready));
servers.push(accountServer);
process.stdout.write(`${JSON.stringify({ ok: true, session, dir, upstreamCalls: `http://127.0.0.1:${accountServer.address().port}/` }, null, 2)}\n`);

const stop = () => {
  for (const server of servers) server.close();
  rmSync(dir, { recursive: true, force: true });
  process.exit(0);
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
