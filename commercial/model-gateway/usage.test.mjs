import { dailyUsage, compareSupplierCosts } from "./report.mjs";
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

test("an upstream model mismatch cannot be relabelled as the selected model", async () => {
  const ledger = new Map();
  const wrong = { model: "private-key", choices: [{ message: { content: "wrong" }, delta: { content: "wrong" } }] };
  const env = setup("openai");
  assert.equal((await call(ledger, env, async () => Response.json(wrong))).ok, false);
  const shown = [];
  const result = await routeLk666Chat({ messages, stream: true }, env, async () => frames(wrong, "[DONE]"), undefined, part => shown.push(part));
  assert.equal(result.ok, false);
  assert.deepEqual(shown, []);
  assert.doesNotMatch(JSON.stringify([...ledger.values()]), /private-key/);
});

test("UTC report counts a shared task once, separates currencies and preserves unknown costs", () => {
  const row = { userId: "a", startedAt: 0, billingTaskId: "t", botId: "writer", model: "fixture", status: "completed" };
  const tasks = [["t", { userId: "a", charged: 1, hold: 0 }]];
  const modelUsage = [["1", { ...row, estimate: { currency: "USD", micros: 11 } }],
    ["2", { ...row, estimate: { currency: "CNY", micros: 17 } }], ["3", { ...row, status: "cancelled" }],
    ["4", { ...row, userId: "b" }]];
  const [a, b] = dailyUsage({ tasks, modelUsage });
  assert.equal(a.chargedUnits, 1);
  assert.equal(b.chargedUnits, 0);
  assert.equal(a.groups[0].unknownCost, 1);
  assert.equal(a.groups[0].incomplete, 1);
  assert.deepEqual(a.groups[0].estimatedMicros, { USD: 11, CNY: 17 });
});

test("supplier statements separate identical request IDs by provider and account for failed calls", async () => {
  const ledger = new Map();
  const requestId = "vendor-private-123";
  await call(ledger, setup("openai"), async () => {
    const response = await json();
    response.headers.set("x-request-id", requestId);
    return response;
  });
  await call(ledger, setup("anthropic"), async () => new Response(null, { status: 503, headers: { "request-id": requestId } }));
  const snapshot = { modelUsage: [...ledger], tasks: [] };
  const previous = structuredClone(snapshot);
  const lines = [
    { provider: "openai", model: "gpt-fixture", requestId, micros: 20, currency: "USD" },
    { provider: "anthropic", model: "claude-fixture", requestId, micros: 3, currency: "USD" },
  ];
  const { summary, days } = compareSupplierCosts(snapshot, lines);
  assert.equal(summary.matched, 2);
  assert.equal(summary.priceDifferences, 1);
  assert.equal(summary.billedWithoutCompletion, 1);
  assert.equal(days[0].chargedUnits, 0);
  assert.equal(days[0].groups[0].estimatedMicros.USD, 14);
  assert.equal(days[0].groups[0].statementMicros.USD, 20);
  assert.equal(days[0].groups[1].statementMicros.USD, 3);
  assert.doesNotMatch(JSON.stringify({ snapshot, summary, days }), /vendor-private-123/);
  assert.deepEqual(snapshot, previous);
});

test("ambiguous, unmatched and malformed supplier rows never become attributed costs", async () => {
  const ledger = new Map();
  const line = { provider: "openai", model: "gpt-fixture", requestId: "fixture-duplicate", currency: "USD", micros: 12 };
  const send = async () => {
    const response = await json();
    response.headers.set("x-request-id", line.requestId);
    return response;
  };
  await call(ledger, setup("openai"), send);
  const snapshot = { modelUsage: [...ledger] };
  for (const lines of [[line, line], [{ ...line, model: "different" }], [{ ...line, requestId: "other" }], []]) {
    const result = compareSupplierCosts(snapshot, lines);
    assert.equal(result.summary.matched, 0);
    assert.equal(result.summary.unmatchedLines, lines.length);
    assert.deepEqual(result.days[0].groups[0].statementMicros, {});
  }
  assert.throws(() => compareSupplierCosts(snapshot, [{ ...line, micros: -1 }]));
  await call(ledger, setup("openai"), send, "other-user");
  await call(ledger, setup("openai"), json);
  const result = compareSupplierCosts({ modelUsage: [...ledger] }, [line]);
  assert.equal(result.summary.missingRef, 1);
  assert.equal(result.summary.duplicateRef, 2);
  assert.equal(result.summary.matched, 0);
});
