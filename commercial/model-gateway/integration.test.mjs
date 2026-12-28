import { checkGateway } from "./check.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keySettings } from "../keys.mjs";
import { generateCorePlan } from "../core-planner.mjs";
import { routeLk666Chat } from "../lk666-route.mjs";
import { domesticComputerAction, domesticHarnessCall } from "../lk666-desktop.mjs";
import { lk666Key } from "../lk666.mjs";
import { companyConverse } from "../hosted-converse.mjs";
import { credit, handleDomesticChat, loadPayState, savePayState, handlePay, handlePayRequest, startPayServer } from "../pay/server.mjs";
import { continueDomesticThread } from "../../site/public/app/client.js";

const models = [
  { id: "gpt-fixture", provider: "openai", keys: ["LQT_OPENAI_API_KEY_A", "LQT_OPENAI_API_KEY_B"],
    capabilities: { streaming: true, tools: true, images: true } },
  { id: "claude-fixture", provider: "anthropic",
    capabilities: { streaming: true, tools: true, images: true } },
  { id: "deepseek-flash", provider: "deepseek",
    capabilities: { streaming: true, tools: true, images: false } },
].map(row => ({ ...row, enabled: true, approved: true, selectable: row.provider !== "deepseek" }));
function settings(overrides = {}) {
  return {
    LQT_OPENAI_API_KEY_A: "fake-primary", LQT_OPENAI_API_KEY_B: "fake-secondary",
    LQT_ANTHROPIC_API_KEY: "fake-anthropic", LQT_DEEPSEEK_API_KEY: "fake-deepseek",
    LQT_GATEWAY_ONLY: "1",
    LQT_MODEL_REGISTRY: JSON.stringify({
      version: 1, defaultModel: models[0].id, models, bots: { writer: models[0].id },
      routes: { planner: models[1].id, hosted: models[2].id }, ...overrides,
    }),
  };
}
const messages = [{ role: "user", content: "hi" }];
const sse = (data) => new Response(data, { headers: { "content-type": "text/event-stream" } });
const frame = row => "data: " + JSON.stringify(row) + "\n\n";
const end = "data: [DONE]\n\n";

test("one process routes planning, hosted work and a named Bot without a legacy key", async () => {
  const env = settings();
  const seen = [];
  const send = async (url, init) => {
    seen.push([new URL(url).host, init.headers.authorization ?? init.headers["x-api-key"]]);
    if (url.includes("anthropic")) return Response.json({ content: [{ type: "text", text: JSON.stringify({
      kind: "clarification", questions: [{ key: "market", question: "目标市场是哪里？" }],
    }) }] });
    return Response.json({ choices: [{ message: { content: "done" } }] });
  };
  for (let i = 0; i < 2; i++) assert.ok((await routeLk666Chat({ messages }, env, send)).ok);
  assert.notEqual(seen[0][1], seen[1][1]);
  assert.equal((await generateCorePlan({ sourceText: "准备上线", env, fetchImpl: send })).kind, "clarification");
  assert.deepEqual(await companyConverse(env, send)({ brief: "research" }), { text: "done" });
  assert.ok((await domesticHarnessCall({ messages }, env, send, undefined, undefined, "writer")).ok);
  assert.deepEqual(seen.map(row => row[0]), ["api.openai.com", "api.openai.com", "api.anthropic.com", "api.deepseek.com", "api.openai.com"]);
  assert.equal(seen[2][1], env.LQT_ANTHROPIC_API_KEY);
  env.LQT_ANTHROPIC_API_KEY = "rotated-secret";
  await routeLk666Chat({ model: "claude-fixture", messages }, env, send);
  assert.equal(seen.at(-1)[1], env.LQT_ANTHROPIC_API_KEY);
});

test("locked routes never fall back on invalid configuration, revocation or upstream failure", async () => {
  let count = 0;
  const send = async () => { count++; return new Response("fixture", { status: 503 }); };
  for (const env of [
    { LQT_GATEWAY_ONLY: "1" }, { LQT_MODEL_REGISTRY: "" },
    ...[{ approved: false }, { enabled: false }, { keys: ["LQT_ANTHROPIC_API_KEY"] }]
      .map(change => settings({ models: [{ ...models[0], ...change }] })),
  ]) {
    assert.equal((await routeLk666Chat({ messages }, { ...env, LK666_API_KEY: "legacy-fixture" }, send)).ok, false);
  }
  assert.equal(count, 0);
  const failed = await routeLk666Chat({ model: "claude-fixture", messages }, settings(), send);
  assert.equal(failed.status, 503);
  assert.equal(count, 1);
});

for (const model of models) {
  test(model.provider + " embedded SSE emits before completion and rejects interruption", { timeout: 5000 }, async () => {
    const env = settings({ defaultModel: model.id });
    const claude = model.provider === "anthropic";
    const part = (text) => frame(claude ? { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }
      : { choices: [{ delta: { content: text } }] });
    let pipe;
    const source = new ReadableStream({ start(controller) { pipe = controller; } });
    const chunks = [];
    const first = Promise.withResolvers();
    const pending = routeLk666Chat({ messages, stream: true }, env, async () => sse(source), undefined,
      text => { chunks.push(text); first.resolve(); });
    const encoder = new TextEncoder();
    pipe.enqueue(encoder.encode(part("你好")));
    await first.promise;
    assert.deepEqual(chunks, ["你好"]);
    pipe.enqueue(encoder.encode(part("世界") + (claude ? frame({ type: "message_stop" }) : end)));
    assert.equal((await pending).text, chunks.join(""));
    const broken = await routeLk666Chat({ messages, stream: true }, env, async () => sse(part("incomplete")), undefined, () => {});
    assert.equal(broken.ok, false);
  });
}

test("web client consumes Pay HTTP deltas, final archive and original-session receipt", { timeout: 10000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lqt-stream-"));
  const file = join(dir, "state.json");
  const env = { ...settings(), ...keySettings().shenzhen, LINGQITU_PAY_STATE: file };
  const server = await startPayServer(0, env);
  const local = "http://127.0.0.1:" + server.address().port;
  const network = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = network;
    server.close();
    await server.writerClosed;
    rmSync(dir, { recursive: true, force: true });
  });
  const email = "stream@example.invalid";
  const mail = handlePay("POST", "/api/auth/email-code", { email, purpose: "register" }, "", Date.now(), { mail: true });
  const code = mail.mail.text.match(/验证码：(\d{6})/)[1];
  const { user, token } = handlePay("POST", "/api/auth/register", { email, code, agreed: true, password: "fixture-only" }, "").body;
  const blocked = await handlePayRequest("POST", "/api/core-agent/plans/generate", { sourceText: "hi" }, "Bearer " + token, Date.now(), { env });
  assert.equal(blocked.status, 403);
  credit(user.id, 1);
  const board = await network(local + "/api/board", { headers: { authorization: "Bearer " + token } }).then(r => r.json());
  assert.deepEqual(board.models.map(row => row.id), ["gpt-fixture", "claude-fixture"]);
  assert.doesNotMatch(JSON.stringify(board), /API_KEY|fake-primary|fake-secondary|deepseek-fixture/);
  let pipe, calls = 0;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "https://api.openai.com/v1/chat/completions");
    assert.equal(JSON.parse(init.body).stream, true);
    assert.equal(JSON.parse(init.body).model, "gpt-fixture");
    calls++;
    return sse(new ReadableStream({ start(controller) {
      pipe = controller;
      pipe.enqueue(new TextEncoder().encode(frame({ choices: [{ delta: { content: "  第一段" } }] })));
    } }));
  };
  const parts = [];
  const options = {
    token, models: board.models, model: "gpt-fixture", payOrigin: "http://127.0.0.1:8787", requestId: "test-http", message: "hello",
    fetchImpl: async (url, init) => {
      const response = await network(local + new URL(url).pathname, init);
      return new Response(response.body, { status: response.status, headers: response.headers });
    },
    onDelta(part) {
      parts.push(part);
      if (parts.length === 1) pipe.enqueue(new TextEncoder().encode(frame({ choices: [{ delta: { content: "\n```js\n1\n```\n" } }] }) + end));
    },
  };
  assert.equal((await continueDomesticThread({ ...options, model: "claude-removed" })).ok, false);
  const denied = await network(local + "/api/chat", { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ model: "deepseek-flash", message: "hi" }) });
  assert.equal(denied.status, 400);
  assert.equal(calls, 0);
  const reply = await continueDomesticThread(options);
  assert.equal(reply.model, "gpt-fixture");
  assert.ok(reply.ok);
  assert.equal(parts.length, 2);
  assert.equal(reply.text, parts.join(""));
  assert.equal((await continueDomesticThread(options)).text, reply.text);
  assert.equal(calls, 1);
  const state = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(state.conversations[0][1].messages.at(-1).content, reply.text);
  assert.equal(state.modelUsage.length, 1);
  const usage = state.modelUsage[0][1];
  assert.equal(usage.requestId, options.requestId);
  assert.equal(usage.userId, user.id);
  assert.equal(usage.status, "completed");
  assert.equal(usage.billingTaskId, state.tasks[0][0]);
  assert.equal(usage.estimate, null);
  assert.equal(state.usersById[0][1].turns, 0);
  assert.doesNotMatch(JSON.stringify(state), /fake-primary|fake-secondary/);

  assert.ok(credit(user.id, 1));
  const cancel = new AbortController();
  const upstreamStopped = Promise.withResolvers();
  globalThis.fetch = async (_url, init) => {
    calls++;
    init.signal.addEventListener("abort", () => upstreamStopped.resolve(), { once: true });
    return sse(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(frame({ choices: [{ delta: { content: "partial" } }] })));
    } }));
  };
  const cancelled = await continueDomesticThread({ ...options, requestId: "cancelled", signal: cancel.signal,
    onDelta: () => cancel.abort() });
  assert.equal(cancelled.ok, false);
  await upstreamStopped.promise;
  const restored = await network(local + "/api/board", { headers: { authorization: "Bearer " + token } }).then(r => r.json());
  assert.equal(restored.turns, 1);
  assert.equal((await continueDomesticThread({ ...options, requestId: "cancelled" })).ok, false);
  assert.equal(calls, 2);
  const snapshot = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(snapshot.modelUsage.at(-1)[1].status, "cancelled");
  assert.equal(snapshot.conversations.length, 1);
  assert.equal(snapshot.conversations[0][1].messages.length, 2);
});

test("restoring a pre-response snapshot releases the hold and never resends an uncertain chat", async t => {
  const dir = mkdtempSync(join(tmpdir(), "lqt-recovery-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "pay.json");
  const now = Date.now();
  const email = "interrupted@example.invalid";
  const mail = handlePay("POST", "/api/auth/email-code", { email, purpose: "register" }, "", now, { mail: true });
  const code = mail.mail.text.match(/验证码：(\d{6})/)[1];
  const { user, token } = handlePay("POST", "/api/auth/register", { email, code, agreed: true, password: "fixture-only" }, "", now).body;
  credit(user.id, 1);
  const auth = "Bearer " + token;
  let calls = 0;
  const chat = () => handleDomesticChat("POST", "/api/chat", { message: "hi", requestId: "restore" }, auth, now, {
    env: settings(), persist: () => savePayState(file),
    fetchImpl: async () => {
      calls++;
      return Response.json({ choices: [{ message: { content: "lost" } }] });
    },
  });
  assert.equal((await chat()).status, 200);
  loadPayState(file);
  assert.equal(handlePay("GET", "/api/board", {}, auth).body.turns, 1);
  assert.equal((await chat()).body.reason, "interrupted");
  assert.equal(calls, 1);
  savePayState(file);
  const state = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(state.modelUsage.find(([, row]) => row.userId === user.id)[1].status, "interrupted");
});

test("offline preflight rejects missing lock, invalid route or revoked key without printing secrets", () => {
  assert.deepEqual(checkGateway(settings()), { ok: true, issues: [], selectable: 2 });
  for (const env of [settings({ bots: { writer: "private-unknown" } }), { ...settings(), LQT_GATEWAY_ONLY: undefined },
    { ...settings(), LQT_MODEL_DAILY: "0" }, { ...settings(), LQT_ANTHROPIC_API_KEY: "" },
    { ...settings(), LQT_MODEL_REGISTRY: "{" }]) {
    const check = checkGateway(env);
    assert.equal(check.ok, false);
    assert.doesNotMatch(JSON.stringify(check), /fake-|private-|API_KEY/);
  }
  assert.ok(checkGateway({ ...settings(), LQT_MODEL_REGISTRY: "{" }).issues.includes("invalid_json"));
});

test("preflight rejects a screen or desktop assignment whose model cannot see images or call tools", async () => {
  const incapable = models.map(row => row.id === "gpt-fixture"
    ? { ...row, capabilities: { streaming: true, tools: false, images: false } } : row);
  const env = settings({ models: incapable, routes: { planner: models[1].id, hosted: models[2].id, screen: "gpt-fixture", desktop: "gpt-fixture" } });
  const check = checkGateway(env);
  assert.equal(check.ok, false);
  assert.ok(check.issues.includes("unsupported_capability"));
  let calls = 0;
  const send = async () => { calls++; return Response.json({ choices: [{ message: { content: "no" } }] }); };
  const runtime = await domesticComputerAction({ instruction: "look", image: "aaa", width: 8, height: 8 }, env, send);
  assert.equal(runtime, null);
  assert.equal(calls, 0);
  const deepseekScreen = settings({ routes: { planner: models[1].id, hosted: models[2].id, screen: models[2].id } });
  assert.ok(checkGateway(deepseekScreen).issues.includes("unsupported_capability"));
});

test("an interrupted chat stays interrupted and a later requestId can use remaining quota", async t => {
  const dir = mkdtempSync(join(tmpdir(), "lqt-recovery-next-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "pay.json");
  const now = Date.now();
  const email = "recover-next@example.invalid";
  const mail = handlePay("POST", "/api/auth/email-code", { email, purpose: "register" }, "", now, { mail: true });
  const code = mail.mail.text.match(/验证码：(\d{6})/)[1];
  const { user, token } = handlePay("POST", "/api/auth/register", { email, code, agreed: true, password: "fixture-only" }, "", now).body;
  credit(user.id, 2);
  const auth = "Bearer " + token;
  let calls = 0;
  const chat = (requestId) => handleDomesticChat("POST", "/api/chat", { message: "hi", requestId }, auth, now, {
    env: settings(), persist: () => savePayState(file),
    fetchImpl: async () => {
      calls++;
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    },
  });
  assert.equal((await chat("first")).status, 200);
  loadPayState(file);
  assert.equal((await chat("first")).body.reason, "interrupted");
  assert.equal(calls, 1);
  assert.equal((await chat("second")).status, 200);
  assert.equal(calls, 2);
});

test("the gateway lock keeps chat off the legacy key and leaves video on the old channel", async () => {
  const locked = { ...settings(), LK666_API_KEY: "legacy-fixture", LINGQITU_LK666_KEY: "legacy-fixture" };
  assert.equal(lk666Key(locked), "");
  assert.equal(lk666Key({ LK666_API_KEY: "legacy-fixture" }), "legacy-fixture");
  const video = readFileSync(new URL("../domestic-video.mjs", import.meta.url), "utf8");
  assert.match(video, /lk666Key/);
  assert.doesNotMatch(video, /lqtDirectKey|LQT_MODEL_REGISTRY|api\.openai\.com\/v1\/chat/);
  let chats = 0;
  const send = async (url) => {
    chats++;
    assert.equal(new URL(url).host, "api.openai.com");
    return Response.json({ choices: [{ message: { content: "locked" } }] });
  };
  assert.equal((await routeLk666Chat({ messages }, locked, send)).ok, true);
  assert.equal(chats, 1);
});

for (const model of models) {
  test(model.provider + " desktop tool fragments return to the same model and call ID", async () => {
    const env = settings({ defaultModel: model.id });
    const claude = model.provider === "anthropic";
    const tools = [{ type: "function", function: { name: "lookup", parameters: { type: "object", properties: { n: { type: "integer" } } } } }];
    const choice = { type: "function", function: { name: "lookup" } };
    const seen = [];
    const send = async (url, init) => {
      seen.push(JSON.parse(init.body));
      if (seen.length > 1) return Response.json(claude ? { content: [{ type: "text", text: "done" }] }
        : { choices: [{ message: { content: "done" } }] });
      if (claude) return sse([
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "id-1", name: "lookup", input: {} } },
        ...['{"n":', "7}"].map(partial_json => ({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json } })),
        { type: "content_block_stop", index: 0 }, { type: "message_stop" },
      ].map(frame).join(""));
      const delta = fragment => frame({ choices: [{ delta: { tool_calls: [{ index: 0, ...fragment }] } }] });
      return sse(delta({ id: "id-1", function: { name: "lookup", arguments: '{"n":' } }) +
        delta({ function: { arguments: "7}" } }) + end);
    };
    const output = [];
    const first = await domesticHarnessCall({ messages, tools, tool_choice: choice, stream: true }, env, send, undefined, value => output.push(value));
    assert.ok(first.ok);
    assert.deepEqual(output, []);
    assert.deepEqual(seen[0].tool_choice, claude ? { type: "tool", name: "lookup" } : choice);
    const calls = JSON.parse(first.body.split("\n")[0].slice(6)).choices[0].delta.tool_calls;
    assert.deepEqual(JSON.parse(calls[0].function.arguments), { n: 7 });
    const next = [...messages, { role: "assistant", content: null, tool_calls: calls },
      { role: "tool", tool_call_id: calls[0].id, content: "fixture-result" }];
    const second = await domesticHarnessCall({ messages: next, tools }, env, send);
    assert.equal(JSON.parse(second.body).choices[0].message.content, "done");
    assert.deepEqual(seen.map(row => row.model), [model.id, model.id]);
    const last = seen[1].messages.at(-1);
    if (claude) assert.deepEqual(last.content[0], { type: "tool_result", tool_use_id: "id-1", content: "fixture-result" });
    else assert.deepEqual(last, next.at(-1));
    calls[0].function.arguments = "{";
    assert.equal((await domesticHarnessCall({ messages: next, tools }, env, send)).ok, false);
    assert.equal(seen.length, 2);
  });
}
