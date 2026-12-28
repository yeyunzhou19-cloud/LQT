import assert from "node:assert/strict";
import test from "node:test";
import { routeLk666Chat } from "../lk666-route.mjs";
import { lk666Key } from "../lk666.mjs";
import { withUsage } from "./usage.mjs";

const rates = { currency: "USD", source: "https://example.invalid/test", version: "fixture",
  input: 1000000, output: 2000000, cacheRead: 500000, cacheWrite: 3000000 };
const messages = [{ role: "user", content: "private-prompt" }];
function setup(provider, price = rates) {
  const id = provider === "openai" ? "gpt-fixture" : provider === "deepseek" ? "deepseek-fixture" : "claude-fixture";
  return { ["LQT_" + provider.toUpperCase() + "_API_KEY"]: "private-key",
    LQT_MODEL_REGISTRY: JSON.stringify({ version: 1, defaultModel: id,
      models: [{ id, provider, enabled: true, approved: true, rates: price }] }) };
}
function call(ledger, env, send, userId = "a", stream = false, signal) {
  return withUsage(ledger, { userId, requestId: "request", botId: "bot" },
    () => routeLk666Chat({ messages, stream }, env, send, signal, stream ? () => {} : undefined));
}
const json = async () => Response.json({ choices: [{ message: { content: "private-answer" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 4 }, completion_tokens: 3 } });
const frames = (...items) => new Response(items.map(x => "data: " + (typeof x === "string" ? x : JSON.stringify(x)) + "\n\n").join(""),
  { headers: { "content-type": "text/event-stream" } });

test("Pay usage keeps cache hits separate, internal pricing version and no content", async () => {
  const ledger = new Map();
  assert.ok((await call(ledger, setup("openai"), json)).ok);
  const [row] = ledger.values();
  assert.deepEqual(row.tokens, { input: 6, output: 3, cacheRead: 4, cacheWrite: 0 });
  assert.equal(row.estimate.micros, 14);
  assert.equal(row.estimate.version, "fixture");
  assert.equal(row.actualCost, null);
  assert.doesNotMatch(JSON.stringify(row), /private-/);
  await call(ledger, setup("openai", { ...rates, version: "" }), json);
  assert.equal([...ledger.values()][1].estimate, null);
});

test("Claude start and delta counters merge without adding cumulative output twice", async () => {
  const ledger = new Map();
  const send = async () => frames(
    { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 4, cache_creation_input_tokens: 2 } } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "reply" } },
    { type: "message_delta", usage: { output_tokens: 3 }, delta: { stop_reason: "end_turn" } },
    { type: "message_stop" });
  assert.ok((await call(ledger, setup("anthropic"), send, "a", true)).ok);
  const [row] = ledger.values();
  assert.equal(row.finishReason, "end_turn");
  assert.equal(row.estimate.micros, 24);
});

test("DeepSeek usage-only final frame counts cache hits, malformed tool JSON fails closed", async () => {
  const ledger = new Map();
  const send = async () => frames({ choices: [{ delta: { content: "a" } }] },
    { choices: [], usage: { prompt_tokens: 10, prompt_cache_hit_tokens: 4, completion_tokens: 3 } }, "[DONE]");
  assert.ok((await call(ledger, setup("deepseek"), send, "a", true)).ok);
  assert.equal([...ledger.values()][0].estimate.micros, 14);
  const broken = async () => frames({ choices: [{ delta: { tool_calls: [{ index: 0, id: "t", function: { name: "read", arguments: "{" } }] } }] }, "[DONE]");
  assert.equal((await call(ledger, setup("openai"), broken, "a", true)).problem, "tool_arguments");
});

test("limits isolate users, free capacity on cancellation and block legacy keys", async () => {
  const env = { ...setup("openai"), LQT_USER_CONCURRENCY: "1", LQT_MODEL_CONCURRENCY: "2" };
  const ledger = new Map();
  const stop = new AbortController();
  const waiting = Promise.withResolvers();
  const first = call(ledger, env, () => waiting.promise, "a", false, stop.signal);
  assert.equal((await call(ledger, env, json)).status, 429);
  assert.ok((await call(ledger, env, json, "b")).ok);
  stop.abort();
  waiting.resolve(await json());
  assert.equal((await first).ok, false);
  assert.equal([...ledger.values()][0].status, "cancelled");
  assert.ok((await call(ledger, env, json)).ok);
  assert.equal((await call(ledger, { ...env, LQT_MODEL_DAILY: "2" }, json)).status, 429);
  assert.equal(ledger.size, 3);
  assert.equal(lk666Key({ LQT_GATEWAY_ONLY: "1", LK666_API_KEY: "fixture-value" }), "");
});

test("failed durable reservation blocks supplier access", async () => {
  const ledger = new Map();
  let sent = false;
  const result = await withUsage(ledger, { userId: "storage" }, () => routeLk666Chat({ messages }, setup("openai"), () => {
    sent = true;
    return json();
  }), () => { throw new Error("storage unavailable"); });
  assert.equal(result.status, 503);
  assert.equal(sent, false);
  assert.equal([...ledger.values()][0].status, "storage_unavailable");
});
