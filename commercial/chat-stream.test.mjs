import { describe, expect, it } from "vitest";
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
    expect(chunks.join("")).toBe("你好 ");
    upstream.enqueue(encoder.encode(text("key-123!") + stop));
    await pending;
    expect(chunks.join("")).toBe("你好 [redacted]!");
  });

  it("reads OpenAI text frames, not reasoning or tool arguments", async () => {
    const chunks = [];
    const raw = await readChatStream(bodyOf(event({ choices: [{ delta: { reasoning_content: "private", content: "answer" } }] }), event({ choices: [{ delta: { tool_calls: [{ function: { arguments: "internal" } }] } }] }), "data: [DONE]\n\n"), { protocol: "openai", onDelta: (value) => chunks.push(value) });
    expect(chunks.join("")).toBe("answer");
    expect(raw).toContain("tool_calls");
  });

  it("rejects incomplete streams without releasing a possible credential prefix", async () => {
    const chunks = [];
    await expect(readChatStream(bodyOf(text("ok secret-")), { protocol: "anthropic", secret: "secret-key-123", onDelta: (value) => chunks.push(value) })).rejects.toThrow(/before completion/);
    expect(chunks.join("")).toBe("ok ");
  });

  it("rejects upstream errors", async () => {
    await expect(readChatStream(bodyOf("event: error\ndata: {}\n\n"), { protocol: "anthropic", onDelta() {} })).rejects.toThrow(/stream error/);
  });

  it("cancels a read that is waiting for upstream bytes", async () => {
    const abort = new AbortController();
    const body = new ReadableStream({});
    const pending = readChatStream(body, { protocol: "anthropic", signal: abort.signal, onDelta() {} });
    abort.abort();
    await expect(pending).rejects.toThrow(/cancelled/);
  });

  it("does not switch to a backup model after publishing a partial answer", async () => {
    let calls = 0;
    const chunks = [];
    const result = await routeLk666Chat({ messages: [{ role: "user", content: "hello" }], stream: true }, { LINGQITU_LK666_KEY: "fixture-key-123", LINGQITU_LK666_URL: "http://127.0.0.1:8080" }, async () => {
      calls++;
      return new Response(bodyOf(text("partial")), { headers: { "content-type": "text/event-stream" } });
    }, undefined, (value) => chunks.push(value));
    expect(result.ok).toBe(false);
    expect(calls).toBe(1);
    expect(chunks).toEqual(["partial"]);
  });

  it("accepts JSON fallback without fabricating streaming deltas", async () => {
    const chunks = [];
    const result = await routeLk666Chat({ messages: [{ role: "user", content: "hello" }], stream: true }, { LINGQITU_LK666_KEY: "fixture-key-123", LINGQITU_LK666_URL: "http://127.0.0.1:8080" }, async () => new Response(JSON.stringify({ content: [{ type: "text", text: "final" }] }), { headers: { "content-type": "application/json" } }), undefined, (value) => chunks.push(value));
    expect(result.ok).toBe(true);
    expect(result.text).toBe("final");
    expect(chunks).toEqual([]);
  });
});
