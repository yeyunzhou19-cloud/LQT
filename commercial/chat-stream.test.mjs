import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readChatStream } from "./chat-stream.mjs";
import { routeLk666Chat } from "./lk666-route.mjs";

const encoder = new TextEncoder();
const event = (value) => "data: " + JSON.stringify(value) + "\r\n\r\n";
const text = (value) => event({ type: "content_block_delta", delta: { type: "text_delta", text: value } });
const stop = event({ type: "message_stop" });
function bodyOf(...chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      controller.close();
    },
  });
}

describe("incremental chat transport", () => {
  it("emits before the upstream finishes, redacts split credentials, decodes split UTF-8", async () => {
    let upstream;
    let first;
    const started = new Promise((resolve) => { first = resolve; });
    const body = new ReadableStream({ start(controller) { upstream = controller; } });
    const chunks = [];
    const pending = readChatStream(body, { protocol: "anthropic", secret: "secret-key-123", onDelta(value) { chunks.push(value); first(); } });
    const bytes = encoder.encode(text("你好 secret-"));
    for (const byte of bytes) upstream.enqueue(Uint8Array.of(byte));
    await started;
    assert.equal(chunks.join(""), "你好 ");
    upstream.enqueue(encoder.encode(text("key-123!") + stop));
    await pending;
    assert.equal(chunks.join(""), "你好 [redacted]!");
  });

  it("reads OpenAI text frames, not reasoning or tool arguments", async () => {
    const chunks = [];
    const raw = await readChatStream(bodyOf(event({ choices: [{ delta: { reasoning_content: "private", content: "answer" } }] }), event({ choices: [{ delta: { tool_calls: [{ function: { arguments: "internal" } }] } }] }), "data: [DONE]\n\n"), { protocol: "openai", onDelta: (value) => chunks.push(value) });
    assert.equal(chunks.join(""), "answer");
    assert.ok(raw.includes("tool_calls"));
  });

  it("rejects incomplete streams without releasing a possible credential prefix", async () => {
    const chunks = [];
    await assert.rejects(readChatStream(bodyOf(text("ok secret-")), { protocol: "anthropic", secret: "secret-key-123", onDelta: (value) => chunks.push(value) }), /before completion/);
    assert.equal(chunks.join(""), "ok ");
  });

  it("rejects upstream errors", async () => {
    await assert.rejects(readChatStream(bodyOf("event: error\ndata: {}\n\n"), { protocol: "anthropic", onDelta() {} }), /stream error/);
  });

  it("cancels a read that is waiting for upstream bytes", async () => {
    const abort = new AbortController();
    const body = new ReadableStream({});
    const pending = readChatStream(body, { protocol: "anthropic", signal: abort.signal, onDelta() {} });
    abort.abort();
    await assert.rejects(pending, /cancelled/);
  });

  it("does not switch to a backup model after publishing a partial answer", async () => {
    let calls = 0;
    const chunks = [];
    const result = await routeLk666Chat({ messages: [{ role: "user", content: "hello" }], stream: true }, { LINGQITU_LK666_KEY: "fixture-key-123", LINGQITU_LK666_URL: "http://127.0.0.1:8080" }, async () => {
      calls++;
      return new Response(bodyOf(text("partial")), { headers: { "content-type": "text/event-stream" } });
    }, undefined, (value) => chunks.push(value));
    assert.equal(result.ok, false);
    assert.equal(calls, 1);
    assert.deepEqual(chunks, ["partial"]);
  });

  it("accepts JSON fallback without fabricating streaming deltas", async () => {
    const chunks = [];
    const result = await routeLk666Chat({ messages: [{ role: "user", content: "hello" }], stream: true }, { LINGQITU_LK666_KEY: "fixture-key-123", LINGQITU_LK666_URL: "http://127.0.0.1:8080" }, async () => new Response(JSON.stringify({ content: [{ type: "text", text: "final" }] }), { headers: { "content-type": "application/json" } }), undefined, (value) => chunks.push(value));
    assert.equal(result.ok, true);
    assert.equal(result.text, "final");
    assert.deepEqual(chunks, []);
  });
});

it("rejects malformed Anthropic tool arguments even after message_stop", async () => {
  const start = event({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "inspect", input: {} } });
  const invalid = event({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"name":' } });
  const close = event({ type: "content_block_stop", index: 1 });
  await assert.rejects(readChatStream(bodyOf(start + invalid + close + stop), { protocol: "anthropic", onDelta() {} }));
});

it("rejects a tool block that never closed", async () => {
  const start = event({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "inspect", input: {} } });
  await assert.rejects(readChatStream(bodyOf(start + stop), { protocol: "anthropic", onDelta() {} }), /incomplete tool call/);
});
