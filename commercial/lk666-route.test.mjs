import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { LK666_CHAT_UNAVAILABLE } from "./lk666-chat.mjs";
import { routeLk666Chat } from "./lk666-route.mjs";

const KEY = "fixture-lk666-key";
const OTHER = "caller-supplied-key";
const HELLO = [{ role: "user", content: "你好" }];
const PUBLIC = new Set(["api.lk888.ai", "api.lk666.ai", "127.0.0.1", "localhost"]);

const envWith = (extra = {}) => ({ LINGQITU_LK666_KEY: KEY, ...extra });

function jsonReply(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

function anthropic(text) {
  return jsonReply({ content: [{ type: "text", text }] });
}

async function capture(input, env, respond) {
  const seen = [];
  const result = await routeLk666Chat(input, env, async (url, init) => {
    const href = String(url);
    seen.push({
      url: href,
      body: JSON.parse(init.body),
      authorization: init.headers.authorization,
      apiKey: init.headers["x-api-key"],
    });
    return respond(seen.length, href);
  });
  for (const call of seen) {
    const host = new URL(call.url).hostname;
    assert.equal(PUBLIC.has(host), true, call.url);
    assert.equal(host === "api.openai.com" || host === "us.vgyryo.com", false);
  }
  return { seen, result };
}

test("auto-route starts at op-5-5 and the result has no model name", async () => {
  const { seen, result } = await capture({ messages: HELLO, key: OTHER, apiKey: OTHER }, envWith(), async () => anthropic("好"));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "https://api.lk888.ai/v1/messages");
  assert.equal(seen[0].body.model, "op-5-5");
  assert.equal(seen[0].authorization, `Bearer ${KEY}`);
  assert.equal(seen[0].apiKey, KEY);
  assert.equal(JSON.stringify(seen[0]).includes(OTHER), false);
  assert.deepEqual(result, { ok: true, text: "好", protocol: "anthropic" });
  assert.equal("model" in result, false);
  assert.equal(JSON.stringify(result).includes("op-5-5"), false);
  const source = readFileSync(new URL("./lk666-route.mjs", import.meta.url), "utf8");
  assert.equal(/opus|claude|api\.openai\.com|us\.vgyryo\.com/i.test(source), false);
  assert.equal(source.includes("console."), false);
  assert.equal(source.includes("PAYMENTS_OPEN"), false);
});

test("a failed op-5-5 call tries sn-5-5, then the later backups, and a later success is the turn", async () => {
  const { seen, result } = await capture({ messages: HELLO }, envWith(), async (n) => {
    if (n < 3) return { ok: false, status: 502, text: async () => `down ${KEY}` };
    return anthropic("好");
  });
  assert.deepEqual(seen.map((call) => call.body.model), ["op-5-5", "sn-5-5", "fb-5-2"]);
  assert.equal(seen.every((call) => call.url === "https://api.lk888.ai/v1/messages"), true);
  assert.equal(result.ok, true);
  assert.equal(result.text, "好");
  assert.equal("model" in result, false);
  assert.equal(JSON.stringify(result).includes("sn-5-5"), false);
  assert.equal(JSON.stringify(result).includes("fb-5-2"), false);
  assert.equal(JSON.stringify(result).includes(KEY), false);
});

test("an empty reply is a failure, and the backup origin is used only after this origin's models fail", async () => {
  const { seen, result } = await capture({ messages: HELLO }, envWith(), async (n) => {
    if (n <= 4) return jsonReply({ content: [] });
    return anthropic("备用");
  });
  assert.deepEqual(seen.map((call) => `${new URL(call.url).hostname} ${call.body.model}`), [
    "api.lk888.ai op-5-5",
    "api.lk888.ai sn-5-5",
    "api.lk888.ai fb-5-2",
    "api.lk888.ai hk-5-5",
    "api.lk666.ai op-5-5",
  ]);
  assert.deepEqual(result, { ok: true, text: "备用", protocol: "anthropic" });
  assert.equal(JSON.stringify(result).includes("hk-5-5"), false);
});

test("a network failure retries the same model on the next lk666 origin and never leaves those hosts", async () => {
  const { seen, result } = await capture({
    messages: HELLO,
    url: "https://api.openai.com/v1",
    origin: "https://us.vgyryo.com",
  }, envWith({ LINGQITU_LK666_URL: "https://api.openai.com/v1" }), async (n) => {
    if (n === 1) throw new Error(`connect ${KEY} https://api.openai.com`);
    return anthropic("好");
  });
  assert.deepEqual(seen.map((call) => call.url), [
    "https://api.lk888.ai/v1/messages",
    "https://api.lk666.ai/v1/messages",
  ]);
  assert.deepEqual(seen.map((call) => call.body.model), ["op-5-5", "op-5-5"]);
  assert.equal(result.ok, true);
  assert.equal("model" in result, false);
  assert.equal(JSON.stringify(result).includes(KEY), false);
  assert.equal(JSON.stringify(result).includes("openai"), false);
});

test("a caller-supplied key is ignored and secrets in replies or errors are redacted", async () => {
  const missing = await routeLk666Chat({ messages: HELLO, key: OTHER, apiKey: OTHER, authorization: `Bearer ${OTHER}` }, {}, async () => {
    throw new Error("should not be called");
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.problem, "LINGQITU_LK666_KEY");
  assert.equal(missing.message, LK666_CHAT_UNAVAILABLE);
  assert.equal(JSON.stringify(missing).includes(OTHER), false);

  const echoed = await routeLk666Chat({ messages: HELLO, key: OTHER }, envWith(), async () => anthropic(`echo ${KEY}`));
  assert.equal(echoed.text, "echo [redacted]");
  assert.equal(JSON.stringify(echoed).includes(KEY), false);

  const thrown = await routeLk666Chat({ messages: HELLO }, envWith(), async () => {
    throw new Error(`boom ${KEY}`);
  });
  assert.equal(thrown.ok, false);
  assert.equal(thrown.message, "云端对话暂不可用");
  assert.equal(JSON.stringify(thrown).includes(KEY), false);
});

test("every attempt failing reuses the public failure line and does not name a model", async () => {
  const { seen, result } = await capture({ messages: HELLO }, envWith(), async () => ({ ok: false, status: 503, text: async () => KEY }));
  assert.equal(seen.length, 8);
  assert.deepEqual(seen.map((call) => new URL(call.url).hostname), [
    "api.lk888.ai", "api.lk888.ai", "api.lk888.ai", "api.lk888.ai",
    "api.lk666.ai", "api.lk666.ai", "api.lk666.ai", "api.lk666.ai",
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.message, "云端对话暂不可用");
  assert.equal(result.status, 503);
  assert.equal("model" in result, false);
  assert.equal(/op-5-5|sn-5-5|fb-5-2|hk-5-5/.test(JSON.stringify(result)), false);
  assert.equal(JSON.stringify(result).includes(KEY), false);
});

test("a named model is returned only on that path, and failover stays on its protocol", async () => {
  const manual = await capture({ model: "sn-5-5", messages: HELLO }, envWith(), async (n) => n === 1 ? { ok: false, status: 500, text: async () => "" } : anthropic("好"));
  assert.deepEqual(manual.seen.map((call) => call.body.model), ["sn-5-5", "fb-5-2"]);
  assert.equal(manual.seen.every((call) => call.url.endsWith("/v1/messages")), true);
  assert.equal(manual.result.model, "sn-5-5");
  assert.equal(manual.result.text, "好");
  assert.equal(JSON.stringify(manual.result).includes("fb-5-2"), false);

  const other = await capture({
    model: "tt-6.1-sol",
    protocol: "openai",
    messages: HELLO,
    key: OTHER,
  }, envWith(), async () => ({ ok: false, status: 502, text: async () => "{}" }));
  assert.deepEqual(other.seen.map((call) => call.url), [
    "https://api.lk888.ai/v1/chat/completions",
    "https://api.lk666.ai/v1/chat/completions",
  ]);
  assert.equal(other.seen.some((call) => call.url.includes("/v1/messages")), false);
  assert.equal(other.result.ok, false);
  assert.equal("model" in other.result, false);
  assert.equal(JSON.stringify(other.result).includes("tt-6.1-sol"), false);
  assert.equal(JSON.stringify(other.result).includes(OTHER), false);
});

test("an explicit other protocol is not failed over onto Anthropic messages", async () => {
  const { seen, result } = await capture({ model: "op-5-5", protocol: "openai", messages: HELLO }, envWith(), async () => ({
    ok: false, status: 404, text: async () => "",
  }));
  assert.deepEqual(seen.map((call) => call.url), [
    "https://api.lk888.ai/v1/chat/completions",
    "https://api.lk666.ai/v1/chat/completions",
  ]);
  assert.equal(seen.every((call) => call.body.model === "op-5-5"), true);
  assert.equal(result.ok, false);
  assert.equal("model" in result, false);
  assert.equal(JSON.stringify(result).includes("sn-5-5"), false);
});

test("loopback stays on loopback, and a US host in the environment is never called", async () => {
  const loop = await capture({ messages: HELLO }, envWith({ LINGQITU_LK666_URL: "http://127.0.0.1:9/v1" }), async (n) => {
    if (n === 1) return { ok: false, status: 502, text: async () => "" };
    return anthropic("好");
  });
  assert.deepEqual(loop.seen.map((call) => call.url), [
    "http://127.0.0.1:9/v1/messages",
    "http://127.0.0.1:9/v1/messages",
  ]);
  assert.deepEqual(loop.seen.map((call) => call.body.model), ["op-5-5", "sn-5-5"]);
  assert.equal(loop.result.ok, true);
  assert.equal("model" in loop.result, false);

  const pinned = await capture({ messages: HELLO }, envWith({ LINGQITU_LK666_URL: "https://us.vgyryo.com/api/chat" }), async () => anthropic("好"));
  assert.equal(pinned.seen[0].url, "https://api.lk888.ai/v1/messages");
  assert.equal(pinned.seen.some((call) => call.url.includes("vgyryo") || call.url.includes("openai")), false);
});

test("tools are forwarded, a tool-only reply succeeds, and a 402 stays on the two domestic hosts", async () => {
  const tool = { type: "function", function: { name: "get_weather", parameters: { type: "object", properties: {} } } };
  const urls = [];
  let n = 0;
  const result = await routeLk666Chat({
    messages: HELLO,
    tools: [tool],
    stream: true,
  }, envWith(), async (url, init) => {
    urls.push(String(url));
    const body = JSON.parse(init.body);
    assert.equal(body.tools[0].name, "get_weather");
    assert.equal(body.stream, true);
    n += 1;
    if (n === 1) return { ok: false, status: 402, text: async () => JSON.stringify({ error: { message: "Insufficient balance" } }) };
    return jsonReply({ content: [{ type: "tool_use", id: "tooluse_1", name: "get_weather", input: { city: "上海" } }] });
  });
  assert.equal(result.ok, true);
  assert.equal("model" in result, false);
  assert.equal(result.toolCalls[0].name, "get_weather");
  assert.deepEqual(urls, [
    "https://api.lk888.ai/v1/messages",
    "https://api.lk888.ai/v1/messages",
  ]);
  assert.equal(urls.some((url) => url.includes("openai") || url.includes("vgyryo") || url.includes("responses") || url.includes("computer-use")), false);
});
